import asyncio
import json
import socket
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import pytest
import uvicorn
from fastmcp import Client, FastMCP
from fastmcp.client.transports import StreamableHttpTransport
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from calendar_tools import CalendarClient, calendar_tools
from exa import exa_tools
from gateway import AGENT_HEADER, AgentManagement, HostedConnector, acting_user, create_app
from identity import HEADER, Identity
from knowledge import knowledge_tools
from knowledge_client import KnowledgeClient
from outbound import ConnectorTransport, OutboundPolicy


@asynccontextmanager
async def serve(app):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    host, port = listener.getsockname()
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", timeout_graceful_shutdown=2))
    task = asyncio.create_task(server.serve(sockets=[listener]))
    try:
        async with asyncio.timeout(5):
            while not server.started:
                if task.done():
                    await task
                    raise RuntimeError("Test HTTP server failed to start")
                await asyncio.sleep(0.01)
        yield f"http://{host}:{port}"
    finally:
        server.should_exit = True
        await task
        listener.close()


def connection(connector_id, slug, url, auth="builtin", tools=None):
    return {"connector_id": connector_id, "slug": slug, "url": url, "auth": auth,
            "enabled_tools": tools, "transport": "streamable_http", "builtin_key": slug if auth == "builtin" else None}


async def test_worker_mcp_routes_tools_and_refreshes_oauth():
    platform = Identity("p" * 32)
    gateway = Identity("g" * 32)
    events = {"alice": [], "bob": []}
    state = {"allow_write": True, "connected": True, "token": "stale"}
    grants = []
    third_party_headers = []
    oauth = FastMCP("OAuth Connector")

    def calendar_user(request) -> str:
        user = gateway.verify(request.headers[HEADER], "svc-mcp-gateway")
        assert user in events
        return user

    async def list_events(request):
        assert request.query_params["calendar_id"] == "legacy-calendar"
        return JSONResponse({"events": events[calendar_user(request)]})

    async def create_event(request):
        body = await request.json()
        assert body["start_time"].endswith("+07:00")
        event = {"title": body["title"]}
        events[calendar_user(request)].append(event)
        return JSONResponse(event)

    calendar = Starlette(routes=[Route("/internal/calendar/events", list_events),
                                 Route("/internal/calendar/events/with-defaults", create_event, methods=["POST"])])

    @oauth.tool
    def search(query: str) -> str:
        return query

    oauth_mcp = oauth.http_app(path="/mcp", stateless_http=True, json_response=True)

    async def oauth_app(scope, receive, send):
        if scope["type"] == "http":
            request = Request(scope)
            third_party_headers.append(request.headers)
            if request.headers.get("authorization") != "Bearer fresh":
                return await JSONResponse({}, status_code=401, headers={
                    "WWW-Authenticate": 'Bearer resource_metadata="https://example.test/metadata", scope="read"',
                })(scope, receive, send)
        await oauth_mcp(scope, receive, send)

    async def offline(_request):
        return JSONResponse({}, status_code=503)

    async with (serve(calendar) as calendar_url,
                serve(oauth_app) as oauth_url, serve(Starlette(routes=[Route("/mcp", offline, methods=["POST"])])) as offline_url):

        async def toolset(request):
            user = gateway.verify(request.headers[HEADER], "svc-mcp-gateway")
            assert user in events and request.path_params["agent"] == "agent-1"
            tools = ["list_events", "create_event"] if user == "alice" and state["allow_write"] else ["list_events"]
            return JSONResponse({"connections": [
                connection("c-offline", "offline", offline_url + "/mcp", "none"),
                connection("c-dup-1", "ambiguous", offline_url + "/mcp", "none"),
                connection("c-dup-2", "ambiguous", oauth_url + "/mcp", "none"),
                connection("c-calendar", "calendar", "", tools=tools),
                *([connection("c-oauth", "searcher", oauth_url + "/mcp", "oauth2")] if state["connected"] else []),
            ]})

        async def credential(request):
            user = gateway.verify(request.headers[HEADER], "svc-mcp-gateway")
            assert user in events and request.path_params["agent"] == "agent-1"
            assert request.path_params["connector"] == "c-oauth"
            body = await request.json()
            assert body["url"] == oauth_url + "/mcp"
            grants.append((user, body["refresh"]))
            if body["refresh"]:
                state["token"] = "fresh"
            return JSONResponse({"header_name": "Authorization", "header_value": f"Bearer {state['token']}"})

        management_app = Starlette(routes=[
            Route("/internal/mcp-gateway/agents/{agent}/toolset", toolset),
            Route("/internal/mcp-gateway/agents/{agent}/connectors/{connector}/credential", credential, methods=["POST"]),
            Route("/health", lambda _: JSONResponse({"status": "ok"})),
        ])
        async with serve(management_app) as management_url:
            hosted = {"calendar": HostedConnector("Calendar", "Calendar events", calendar_tools(
                CalendarClient(calendar_url, gateway), acting_user,
            ))}
            app = create_app(AgentManagement(management_url, gateway), platform, gateway, OutboundPolicy("127.0.0.1"), hosted)
            async with serve(app) as address:
                def worker(user):
                    return Client(StreamableHttpTransport(address + "/mcp", headers={
                        HEADER: platform.mint("wkr-agent", user), AGENT_HEADER: "agent-1",
                        "Authorization": "Bearer incoming", "X-Worker-Only": "private",
                    }))

                async with worker("alice") as alice, worker("bob") as bob:
                    alice_tools = {tool.name: tool for tool in await alice.list_tools()}
                    assert set(alice_tools) == {"calendar_list_events", "calendar_create_event", "searcher_search"}
                    assert alice_tools["calendar_create_event"].inputSchema["properties"]["title"]["type"] == "string"
                    assert "calendar_create_event" not in {tool.name for tool in await bob.list_tools()}
                    event = {"title": "Private event", "start_time": "2026-12-08T09:00:00+07:00",
                             "end_time": "2026-12-08T10:00:00+07:00"}
                    assert (await alice.call_tool("calendar_create_event", event)).data["title"] == "Private event"
                    calendar_id = {"calendar_id": "legacy-calendar"}
                    assert (await alice.call_tool("calendar_list_events", calendar_id)).data == [{"title": "Private event"}]
                    assert (await bob.call_tool("calendar_list_events", calendar_id)).data == []
                    assert (await bob.call_tool_mcp("calendar_create_event", event)).isError
                    assert (await alice.call_tool("searcher_search", {"query": "query"})).data == "query"
                    assert ("alice", True) in grants
                    assert all(HEADER not in headers and "X-Worker-Only" not in headers for headers in third_party_headers)
                    assert all(headers.get("Authorization") in {"Bearer stale", "Bearer fresh"} for headers in third_party_headers)

                    state.update(allow_write=False, connected=False)
                    assert (await alice.call_tool_mcp("calendar_create_event", event)).isError
                    assert (await alice.call_tool_mcp("searcher_search", {"query": "Revoked"})).isError
                    assert events == {"alice": [{"title": "Private event"}], "bob": []}

                async with httpx.AsyncClient() as http:
                    assert (await http.get(address + "/ready")).status_code == 200
                    assert (await http.post(address + "/mcp")).status_code == 401
                    body = {"url": oauth_url + "/mcp", "transport": "streamable_http"}
                    worker_headers = {HEADER: platform.mint("wkr-agent", "alice")}
                    assert (await http.post(address + "/internal/inspect", headers=worker_headers, json=body)).status_code == 401
                    admin_headers = {HEADER: gateway.mint("svc-agent-mgmt", "alice")}
                    catalog = await http.get(address + "/internal/builtins", headers=admin_headers)
                    builtins = catalog.json()["builtins"]
                    assert len(builtins) == 1 and builtins[0]["key"] == "calendar"
                    assert len(builtins[0]["tools"]) == 13 and builtins[0]["tools"][0]["input_schema"]["type"] == "object"
                    probe = await http.post(address + "/internal/inspect", headers=admin_headers, json=body)
                    assert probe.json()["status_code"] == 401 and "resource_metadata" in probe.json()["challenge"]
                    body["credential"] = {"header_name": "Authorization", "header_value": "Bearer fresh"}
                    probe = await http.post(address + "/internal/inspect", headers=admin_headers, json=body)
                    assert probe.json()["ok"] and probe.json()["tools"][0]["name"] == "search"


async def test_connector_transport_pins_dns_and_rejects_origin_changes(monkeypatch):
    target = httpx.URL("https://example.test/mcp")
    transport = ConnectorTransport(target, False)
    await transport.base.aclose()
    sent = []

    async def send(request):
        sent.append(request)
        return httpx.Response(200, content=b"ok")

    transport.base = httpx.MockTransport(send)

    async def resolve(*_args, **_kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 0, "", ("8.8.8.8", 443))]

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)
    async with httpx.AsyncClient(transport=transport) as client:
        assert (await client.post(target)).content == b"ok"
        assert sent[0].url.host == "8.8.8.8"
        assert sent[0].headers["host"] == "example.test"
        assert sent[0].extensions["sni_hostname"] == "example.test"
        with pytest.raises(httpx.ConnectError, match="change origin"):
            await client.get("https://other.test/mcp")

        async def mixed(*args, **kwargs):
            return [*(await resolve(*args, **kwargs)), (socket.AF_INET, socket.SOCK_STREAM, 0, "", ("127.0.0.1", 443))]

        monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", mixed)
        with pytest.raises(httpx.ConnectError, match="non-public"):
            await client.post(target)
    assert len(sent) == 1


async def test_legacy_sse_uses_the_configured_transport():
    upstream = FastMCP("SSE upstream")

    @upstream.tool
    def echo(text: str) -> str:
        return text

    async with serve(upstream.http_app(transport="sse", path="/sse")) as address:
        policy = OutboundPolicy("127.0.0.1")
        async with policy.client(address + "/sse", "sse") as client:
            assert [tool.name for tool in await client.list_tools()] == ["echo"]
            assert (await client.call_tool("echo", {"text": "legacy"})).data == "legacy"


async def test_knowledge_port_preserves_public_tool_names_and_acting_user():
    class Knowledge:
        async def get_document_pages(self, user_id, document_id_or_name, **page):
            assert user_id == "someone" and document_id_or_name == "Exact title"
            assert page == {"page_number": 3, "start_page": None, "end_page": None}
            return {"document_id": "old-id", "title": "Exact title", "total_pages": 5,
                    "pages": [{"page_number": 3, "content": "Visible text"}]}

    tools = {tool.name: tool for tool in knowledge_tools(Knowledge(), lambda: "someone")}
    assert set(tools) == {"retrieve_relevant_documents", "get_document_summary", "get_document_pages", "search_documents_by_title"}
    result = await tools["get_document_pages"].run({"document_id_or_name": "Exact title", "page_number": 3, "start_page": 2})
    assert result.structured_content["pages"][0]["content"] == "Visible text"


async def test_hosted_exa_preserves_search_and_source_format(monkeypatch):
    seen = []

    async def search(request):
        seen.append(json.loads(request.content))
        assert str(request.url) == "https://api.exa.ai/search"
        assert request.headers["x-api-key"] == "exa-test-key"
        assert HEADER not in request.headers
        return httpx.Response(200, json={"results": [{"title": "Result", "url": "https://example.test", "summary": "x" * 110}]})

    monkeypatch.setattr("exa.ConnectorTransport", lambda *args, **kwargs: httpx.MockTransport(search))
    tool, = exa_tools("exa-test-key")
    assert tool.name == "exa_web_search"
    empty = await tool.run({"query": " "})
    assert empty.structured_content["sources"] == [] and not seen
    result = await tool.run({"query": "Find a source"})
    assert seen == [{"query": "Find a source", "type": "auto", "contents": {"summary": True, "maxAgeHours": 2}}]
    assert "x" * 110 in result.structured_content["message"]
    assert result.structured_content["sources"] == [{"title": "Result", "url": "https://example.test", "content": "x" * 100}]


async def test_knowledge_adapter_signs_the_acting_user_on_each_request():
    platform = Identity("p" * 32)
    seen = {}
    responses = {
        "semantic": [],
        "summary": None,
        "pages": {"error": "Document not found", "pages": []},
        "titles": [],
    }

    async def retrieval(request):
        assert "Authorization" not in request.headers
        user = platform.verify(request.headers[HEADER], "svc-mcp-gateway")
        operation = request.path_params["operation"]
        seen[operation] = (user, await request.json())
        return JSONResponse(responses[operation])

    app = Starlette(routes=[Route("/internal/documents/retrieval/{operation}", retrieval, methods=["POST"])])
    async with serve(app) as address:
        knowledge = KnowledgeClient(address, platform)
        assert await asyncio.gather(
            knowledge.retrieve_relevant_documents("alice", "passage"),
            knowledge.get_document_summary("bob", "Exact title"),
            knowledge.get_document_pages("alice", "legacy-id", page_number=4, start_page=None, end_page=None),
            knowledge.search_documents_by_title("bob", "title"),
        ) == list(responses.values())

    assert seen == {
        "semantic": ("alice", {"query": "passage"}),
        "summary": ("bob", {"document_id_or_name": "Exact title"}),
        "pages": ("alice", {"document_id_or_name": "legacy-id", "page_number": 4, "start_page": None, "end_page": None}),
        "titles": ("bob", {"query": "title"}),
    }


async def test_sheets_requires_explicit_attachment_and_binds_request():
    import hmac

    from sheets import sheets_connector

    platform, gateway = Identity("p" * 32), Identity("g" * 32)
    link = dict(connector_id="personal", slug="sheets", url="", transport="streamable_http",
                auth="builtin", builtin_key="sheets", enabled_tools=["read_range"])
    calls = []

    async def toolset(request):
        return JSONResponse({"connections": [link, dict(link, connector_id="other", slug="calendar", builtin_key="calendar")]})

    async def read(request):
        headers = request.headers
        assert gateway.verify(headers[HEADER], "svc-mcp-gateway") == "alice"
        prefix = "\n".join(("kai.sheets.v1", "POST", request.url.path, headers[HEADER],
                            headers["X-Sheets-Time"], headers["X-Sheets-Nonce"], "")).encode()
        assert headers["X-Sheets-Signature"] == hmac.digest(gateway.key, prefix + await request.body(), "sha256").hex()
        calls.append(await request.json())
        return JSONResponse({"values": [["synthetic"]]})

    root = "/internal/mcp-gateway/agents/test"
    app = Starlette(routes=[Route(root + "/toolset", toolset),
                            Route(root + "/connectors/personal/sheets/read-range", read, methods=["POST"])])
    async with serve(app) as base:
        management = AgentManagement(base, gateway)
        server = create_app(management, platform, gateway, OutboundPolicy(""), {"sheets": sheets_connector(management)})
        async with serve(server) as url:
            headers = {HEADER: platform.mint("wkr-agent", "alice"), AGENT_HEADER: "test"}
            async with Client(StreamableHttpTransport(url + "/mcp", headers=headers)) as client:
                args = {"sheet": "https://docs.google.com/spreadsheets/d/example/edit", "tab": "Notes", "range": "K51:M54"}
                name = "sheets_read_range"
                assert [tool.name for tool in await client.list_tools()] == [name]
                assert (await client.call_tool(name, args)).data == {"values": [["synthetic"]]}
                assert (await client.call_tool_mcp(name, dict(args, owner="bob"))).isError
                assert (await client.call_tool_mcp(name, dict(args, range="Tab!A1:J50"))).isError
                link["enabled_tools"] = None
                assert not await client.list_tools()
                assert (await client.call_tool_mcp(name, args)).isError
                assert calls == [args]


def test_gateway_image_includes_runtime_modules():
    # Dockerfile copies *.py from a deny-by-default build context.
    root = Path(__file__).resolve().parents[1]
    rules = (root / ".dockerignore").read_text().splitlines()
    missing = sorted(p.name for p in root.glob("*.py") if f"!{p.name}" not in rules)
    assert not missing, f"Missing gateway modules in Docker build context: {missing}"


async def test_marketplace_filters_and_signs_selected_tools():
    import hmac


    platform, gateway = Identity("p" * 32), Identity("g" * 32)
    link = dict(connector_id="personal", slug="cp-example", url="", transport="streamable_http",
                auth="builtin", builtin_key="composio:example", enabled_tools=["READ"],
                schemas=[dict(name=n, input_schema={"type": "object", "properties": {"id": {"type": "string"}}})
                         for n in ["READ", "WRITE"]])
    calls = []

    async def toolset(request):
        return JSONResponse({"connections": [link, dict(link, connector_id="other", slug="calendar", builtin_key="calendar")]})

    async def read(request):
        headers = request.headers
        assert gateway.verify(headers[HEADER], "svc-mcp-gateway") == "alice"
        prefix = "\n".join(("kai.sheets.v1", "POST", request.url.path, headers[HEADER],
                            headers["X-Sheets-Time"], headers["X-Sheets-Nonce"], "")).encode()
        assert headers["X-Sheets-Signature"] == hmac.digest(gateway.key, prefix + await request.body(), "sha256").hex()
        calls.append(await request.json())
        return JSONResponse({"data": {"ok": True}})

    root = "/internal/mcp-gateway/agents/test"
    app = Starlette(routes=[Route(root + "/toolset", toolset),
                            Route(root + "/connectors/personal/composio", read, methods=["POST"])])
    async with serve(app) as base:
        management = AgentManagement(base, gateway)
        server = create_app(management, platform, gateway, OutboundPolicy(""), {})
        async with serve(server) as url:
            headers = {HEADER: platform.mint("wkr-agent", "alice"), AGENT_HEADER: "test"}
            async with Client(StreamableHttpTransport(url + "/mcp", headers=headers)) as client:
                args = {"id": "42"}
                name = "cp-example_READ"
                tools = await client.list_tools()
                assert [tool.name for tool in tools] == [name]
                assert "id" in tools[0].inputSchema["properties"]
                assert (await client.call_tool_mcp("cp-example_WRITE", args)).isError
                assert not (await client.call_tool_mcp(name, args)).isError
                for grant in (None, [], ["cp-example_READ"]):
                    link["enabled_tools"] = grant
                    assert not await client.list_tools()
                    assert (await client.call_tool_mcp(name, args)).isError
                assert calls == [{"name": "READ", "arguments": args}]
