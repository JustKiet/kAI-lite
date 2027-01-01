import asyncio
import hmac
import json
import logging
import secrets
import time
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal
from urllib.parse import quote

import httpx
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_http_request
from fastmcp.server.providers import Provider
from fastmcp.server.providers.proxy import ProxyProvider
from fastmcp.tools import Tool, ToolResult
from mcp.types import Tool as MCPTool
from pydantic import BaseModel, Field, PrivateAttr, ValidationError
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from identity import HEADER, Identity
from outbound import OutboundPolicy

log = logging.getLogger(__name__)
GATEWAY = "svc-mcp-gateway"
AGENT_MANAGEMENT = "svc-agent-mgmt"
WORKER = "wkr-agent"
AGENT_HEADER = "X-Kai-Agent-ID"


@dataclass(frozen=True)
class Caller:
    agent: str
    user: str


def acting_user() -> str:
    return get_http_request().scope["kai_mcp_caller"].user


def catalog_tool(tool: MCPTool) -> dict:
    return {"name": tool.name, "title": tool.title, "description": tool.description, "input_schema": tool.inputSchema}


@dataclass(frozen=True)
class HostedConnector:
    name: str
    description: str
    tools: tuple[Tool, ...]

    def schemas(self) -> list[dict]:
        return [catalog_tool(tool.to_mcp_tool()) for tool in self.tools]


class MarketSchema(BaseModel):
    name: str
    description: str = ""
    input_schema: dict


class Connection(BaseModel):
    schemas: list[MarketSchema] = Field(default_factory=list)

    @property
    def marketplace(self) -> bool:
        return self.auth == "builtin" and (self.builtin_key or "").startswith("composio:")

    connector_id: str
    slug: str
    url: str
    transport: Literal["streamable_http", "streamable-http", "sse"]
    auth: Literal["builtin", "none", "header", "oauth2"]
    builtin_key: str | None = None
    enabled_tools: list[str] | None = None

    def allows(self, name: str) -> bool:
        if self.marketplace:
            return name in (self.enabled_tools or []) and any(t.name == name for t in self.schemas)
        if self.builtin_key == "sheets":
            return (self.auth == "builtin" and self.slug == "sheets" and name == "read_range"
                    and self.enabled_tools == ["read_range"])
        return self.enabled_tools is None or name in self.enabled_tools or f"{self.slug}_{name}" in self.enabled_tools


class Toolset(BaseModel):
    connections: list[Connection]


class Credential(BaseModel):
    header_name: str
    header_value: str = Field(repr=False)


class InspectRequest(BaseModel):
    url: str = ""
    transport: Literal["streamable_http", "streamable-http", "sse"] = "streamable_http"
    builtin_key: str | None = None
    credential: Credential | None = None


class AgentManagement:
    def __init__(self, base_url: str, identity: Identity) -> None:
        self.base_url = base_url.rstrip("/")
        self.identity = identity

    async def request(self, method: str, caller: Caller, path: str, **kwargs) -> httpx.Response:
        url = f"{self.base_url}/internal/mcp-gateway/agents/{quote(caller.agent, safe='')}{path}"
        async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
            return await client.request(method, url, headers={HEADER: self.identity.mint(GATEWAY, caller.user)}, **kwargs)

    async def toolset(self, caller: Caller) -> Toolset:
        response = await self.request("GET", caller, "/toolset")
        response.raise_for_status()
        return Toolset.model_validate(response.json())

    async def ready(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=2, trust_env=False) as client:
                response = await client.get(self.base_url + "/health")
                return response.is_success
        except httpx.HTTPError:
            return False

    async def credential(self, caller: Caller, connection: Connection, *, refresh: bool = False) -> Credential:
        connector = quote(connection.connector_id, safe="")
        response = await self.request("POST", caller, f"/connectors/{connector}/credential",
                                      json={"url": connection.url, "refresh": refresh})
        if response.status_code in (404, 409):
            raise ToolError("This connector is unavailable. Check or reconnect it in Agent settings.")
        response.raise_for_status()
        try:
            return Credential.model_validate(response.json())
        except ValueError:
            raise ToolError("Agent Management returned an invalid connector credential") from None


class ConnectorAuth(httpx.Auth):
    def __init__(self, management: AgentManagement, caller: Caller, connection: Connection) -> None:
        self.management, self.caller, self.connection = management, caller, connection
        self.credential = None
        self.lock = asyncio.Lock()

    async def async_auth_flow(self, request: httpx.Request):
        async with self.lock:
            first = self.credential is None
            if first:
                self.credential = await self.management.credential(self.caller, self.connection)
            credential = self.credential
        request.headers[credential.header_name] = credential.header_value
        response = yield request
        # Only retry the initial handshake. A failed tool call may already have written upstream.
        if first and response.status_code == 401 and self.connection.auth == "oauth2":
            async with self.lock:
                self.credential = await self.management.credential(self.caller, self.connection, refresh=True)
                credential = self.credential
            request.headers[credential.header_name] = credential.header_value
            yield request


class MarketplaceTool(Tool):
    _management: AgentManagement = PrivateAttr()
    _connector: str = PrivateAttr()
    _action: str = PrivateAttr()

    @classmethod
    def create(cls, management: AgentManagement, connection: Connection, schema: MarketSchema):
        tool = cls(name=schema.name, description=schema.description, parameters=schema.input_schema)
        tool._management = management
        tool._connector = connection.connector_id
        tool._action = schema.name
        return tool

    async def run(self, arguments: dict) -> ToolResult:
        caller = get_http_request().scope["kai_mcp_caller"]
        path = (f"/internal/mcp-gateway/agents/{quote(caller.agent, safe='')}"
                f"/connectors/{quote(self._connector, safe='')}/composio")
        body = json.dumps({"name": self._action, "arguments": arguments}, allow_nan=False).encode()
        identity = self._management.identity.mint(GATEWAY, caller.user)
        stamp, nonce = str(int(time.time())), secrets.token_hex(16)
        prefix = "\n".join(("kai.sheets.v1", "POST", path, identity, stamp, nonce, "")).encode()
        signature = hmac.digest(self._management.identity.key, prefix + body, "sha256").hex()
        headers = {HEADER: identity, "X-Sheets-Time": stamp, "X-Sheets-Nonce": nonce,
                   "X-Sheets-Signature": signature, "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(timeout=25, trust_env=False) as client:
                response = await client.post(self._management.base_url + path, headers=headers, content=body)
            response.raise_for_status()
            return ToolResult(content=json.dumps(response.json()["data"], ensure_ascii=False))
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            raise ToolError("Composio action failed. Check the connection and permissions before retrying.") from None


class ConnectorProvider(Provider):
    def __init__(self, management: AgentManagement, policy: OutboundPolicy, hosted: dict[str, HostedConnector]) -> None:
        super().__init__()
        self.management, self.policy, self.hosted = management, policy, hosted
        self.discovery_slots = asyncio.Semaphore(12)

    async def connections(self, caller: Caller) -> list[Connection]:
        try:
            connections = (await self.management.toolset(caller)).connections
        except (httpx.HTTPError, ValueError):
            raise ToolError("Could not resolve the agent's MCP toolset") from None
        # A duplicated slug would give two distinct connectors the same tool names.
        # Omit both ambiguous attachments and keep unrelated connectors available.
        counts = Counter(connection.slug for connection in connections)
        return [connection for connection in connections if counts[connection.slug] == 1]

    def proxy(self, caller: Caller, connection: Connection) -> ProxyProvider:
        def client():
            auth = ConnectorAuth(self.management, caller, connection) if connection.auth in ("header", "oauth2") else None
            return self.policy.client(connection.url, connection.transport, auth=auth)

        return ProxyProvider(client)

    async def list_connector(self, caller: Caller, connection: Connection) -> list[Tool]:
        try:
            if connection.marketplace:
                tools = [MarketplaceTool.create(self.management, connection, t) for t in connection.schemas]
            elif connection.auth == "builtin":
                connector = self.hosted.get(connection.builtin_key)
                tools = connector.tools if connector is not None else ()
            else:
                async with asyncio.timeout(12), self.discovery_slots:
                    tools = await self.proxy(caller, connection).list_tools()
            return [tool.model_copy(update={"name": f"{connection.slug}_{tool.name}"})
                    for tool in tools if connection.allows(tool.name)]
        except Exception as exc:
            log.warning("MCP discovery failed for connector %s (%s)", connection.connector_id, type(exc).__name__)
            return []

    async def _list_tools(self) -> Sequence[Tool]:
        caller = get_http_request().scope["kai_mcp_caller"]
        connections = await self.connections(caller)
        lists = await asyncio.gather(*(self.list_connector(caller, connection) for connection in connections))
        return [tool for tools in lists for tool in tools]

    async def _get_tool(self, name, version=None) -> Tool | None:
        caller = get_http_request().scope["kai_mcp_caller"]
        slug, separator, upstream_name = name.partition("_")
        if not separator:
            return None
        for connection in await self.connections(caller):
            if connection.slug == slug and connection.allows(upstream_name):
                if connection.marketplace:
                    schema = next(t for t in connection.schemas if t.name == upstream_name)
                    return MarketplaceTool.create(self.management, connection, schema).model_copy(update={"name": name})
                if connection.auth == "builtin":
                    hosted = self.hosted.get(connection.builtin_key)
                    if hosted is None:
                        return None
                    tool = next((tool for tool in hosted.tools if tool.name == upstream_name), None)
                    return tool.model_copy(update={"name": name}) if tool else None
                try:
                    async with asyncio.timeout(12), self.discovery_slots:
                        tool = await self.proxy(caller, connection).get_tool(upstream_name, version)
                except Exception as exc:
                    log.warning("MCP lookup failed for connector %s (%s)", connection.connector_id, type(exc).__name__)
                    raise ToolError("Could not look up the MCP tool on its connector") from None
                return tool.model_copy(update={"name": name}) if tool else None
        return None


def verified_user(headers: Headers, identity: Identity, service: str) -> str | None:
    values = headers.getlist(HEADER)
    return identity.verify(values[0], service) if len(values) == 1 else None


def create_app(management: AgentManagement, platform: Identity, gateway: Identity, policy: OutboundPolicy,
               hosted: dict[str, HostedConnector] | None = None):
    hosted = hosted or {}
    server = FastMCP(GATEWAY, providers=[ConnectorProvider(management, policy, hosted)], mask_error_details=True)

    @server.custom_route("/health", methods=["GET"])
    async def health(_request):
        return JSONResponse({"status": "ok"})

    @server.custom_route("/ready", methods=["GET"])
    async def ready(_request):
        if not await management.ready():
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return JSONResponse({"status": "ok"})

    @server.custom_route("/internal/builtins", methods=["GET"])
    async def builtins(request):
        if verified_user(request.headers, gateway, AGENT_MANAGEMENT) is None:
            return JSONResponse({"detail": "Agent Management identity is required"}, status_code=401)
        return JSONResponse({"builtins": [
            {"key": key, "name": connector.name, "description": connector.description, "tools": connector.schemas()}
            for key, connector in hosted.items()
        ]})

    @server.custom_route("/internal/inspect", methods=["POST"])
    async def inspect(request):
        user = verified_user(request.headers, gateway, AGENT_MANAGEMENT)
        if user is None:
            return JSONResponse({"detail": "Agent Management identity is required"}, status_code=401)
        try:
            body = bytearray()
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > 16 << 10:
                    return JSONResponse({"detail": "Probe request is too large"}, status_code=413)
            probe = InspectRequest.model_validate_json(body)
        except ValidationError:
            return JSONResponse({"detail": "Invalid probe request"}, status_code=422)
        if probe.builtin_key is not None:
            connector = hosted.get(probe.builtin_key)
            if connector is None:
                return JSONResponse({"detail": "Built-in connector unavailable"}, status_code=404)
            return JSONResponse({"ok": True, "initialized": True,
                                 "server_name": connector.name, "tools": connector.schemas()})
        return JSONResponse(await inspect_upstream(policy, probe))

    mcp_app = server.http_app(path="/mcp", stateless_http=True, json_response=True)

    async def app(scope, receive, send):
        if scope["type"] == "http" and scope["path"].rstrip("/") == "/mcp":
            headers = Headers(scope=scope)
            user, agents = verified_user(headers, platform, WORKER), headers.getlist(AGENT_HEADER)
            if not user:
                await JSONResponse({"detail": "Worker identity is required"}, status_code=401)(scope, receive, send)
                return
            if len(agents) != 1 or not agents[0] or len(agents[0]) > 128 or not agents[0].isascii() or any(
                not (char.isalnum() or char in "-_") for char in agents[0]
            ):
                await JSONResponse({"detail": "An agent ID is required"}, status_code=400)(scope, receive, send)
                return
            scope = {**scope, "kai_mcp_caller": Caller(agents[0], user)}
        await mcp_app(scope, receive, send)

    return app


async def inspect_upstream(policy: OutboundPolicy, probe: InspectRequest) -> dict:
    observed = {"status_code": 0, "challenge": "", "initialized": False}

    async def observe(response: httpx.Response):
        if response.status_code >= 400 and response.request.method != "DELETE":
            observed.update(status_code=response.status_code, challenge=response.headers.get("WWW-Authenticate", "")[:8192])

    headers = {probe.credential.header_name: probe.credential.header_value} if probe.credential else None
    try:
        client = policy.client(probe.url, probe.transport, headers=headers, on_response=observe)
        async with asyncio.timeout(12), client:
            observed["initialized"] = True
            tools = await client.list_tools()
            initialized = client.initialize_result
            return {**observed, "ok": True, "server_name": initialized.serverInfo.name if initialized else None,
                    "tools": [catalog_tool(tool) for tool in tools[:1024]]}
    except Exception as exc:
        log.info("MCP probe failed (%s)", type(exc).__name__)
        return {**observed, "ok": False}
