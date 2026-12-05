"""Connector plumbing in the worker: per-request auth, tool filtering and
attribution, citations from namespaced search tools.

Ports agensus `test_mcp_tool_name_namespacing.py` and the `filter_tools`
cases of `test_mcp_resolver.py`.
"""

import json
from types import SimpleNamespace

import httpx
from langchain_core.messages import AIMessage, ToolMessage

from agent_worker.adapters.deepagents_agent import handle_update_message, strip_connector_prefix
from agent_worker.config import settings as st
from agent_worker.connector_auth import ConnectorAuth
from agent_worker.identity import IDENTITY_HEADER, ServiceIdentityAuth
from agent_worker.mcp_cache import build_connections, filter_tools
from agent_worker.ports.toolset import ToolsetPort
from agent_worker.types import LLMEventType, Toolset, ToolsetConnection

LINEAR = ToolsetConnection(connector_id="c-lin", slug="linear", name="Linear", url="https://x/mcp", auth="header")
EXA = ToolsetConnection(connector_id="c-exa", slug="exa", name="Web Search (EXA)", url="http://l/mcp/exa", auth="builtin")


def _tool(name):
    return SimpleNamespace(name=name)


# ── namespacing (agensus test_mcp_tool_name_namespacing.py) ──────────────


def test_strips_only_its_own_connector_prefix():
    assert strip_connector_prefix("linear_search", "linear") == "search"
    assert strip_connector_prefix("linear_search", "notion") == "linear_search"


def test_leaves_in_process_tools_alone():
    assert strip_connector_prefix("get_current_time", None) == "get_current_time"


def test_handles_missing_names():
    assert strip_connector_prefix(None, "x") == ""


def test_namespaced_exa_search_still_emits_citations():
    result = json.dumps({"message": "m", "sources": [{"title": "T", "url": "https://a.test", "content": "c"}]})
    events = handle_update_message(
        ToolMessage(content=result, tool_call_id="t1", name="exa_exa_web_search"), {"exa_exa_web_search": EXA}
    )
    assert [e.type for e in events] == [LLMEventType.CITATIONS, LLMEventType.TOOL_RESULT]
    assert events[0].citations[0].source == "https://a.test"


def test_a_non_search_tool_emits_no_citations():
    result = json.dumps({"sources": [{"url": "https://a.test"}]})
    events = handle_update_message(ToolMessage(content=result, tool_call_id="t1", name="linear_search"), {"linear_search": LINEAR})
    assert [e.type for e in events] == [LLMEventType.TOOL_RESULT]


def test_tool_call_and_result_carry_their_connector():
    call = handle_update_message(
        AIMessage(content="", tool_calls=[{"id": "t1", "name": "linear_search", "args": {}}]), {"linear_search": LINEAR}
    )[0]
    assert (call.tool_calls[0].connector_name, call.tool_calls[0].connector_slug) == ("Linear", "linear")
    result = handle_update_message(ToolMessage(content="ok", tool_call_id="t1", name="linear_search"), {"linear_search": LINEAR})[0]
    assert result.connector_slug == "linear"


def test_in_process_tools_carry_no_connector():
    call = handle_update_message(AIMessage(content="", tool_calls=[{"id": "t", "name": "get_current_time", "args": {}}]), {})[0]
    assert call.tool_calls[0].connector_slug is None


# ── filter_tools (agensus test_mcp_resolver.py) ──────────────────────────


def test_filter_tools_applies_the_allowlist():
    toolset = Toolset(connections=[LINEAR.model_copy(update={"enabled_tools": ["search"]})])
    kept, _ = filter_tools([_tool("linear_search"), _tool("linear_delete")], toolset)
    assert [t.name for t in kept] == ["linear_search"]


def test_filter_tools_keeps_everything_without_an_allowlist():
    kept, _ = filter_tools([_tool("linear_search"), _tool("linear_delete")], Toolset(connections=[LINEAR]))
    assert len(kept) == 2


def test_filter_tools_records_provenance_for_the_trace():
    _, owners = filter_tools([_tool("linear_search")], Toolset(connections=[LINEAR]))
    assert owners["linear_search"].name == "Linear"


def test_filter_tools_caps_the_tool_count(monkeypatch):
    monkeypatch.setattr(st, "MCP_MAX_TOOLS_PER_AGENT", 3)
    kept, _ = filter_tools([_tool(f"linear_t{i}") for i in range(10)], Toolset(connections=[LINEAR]))
    assert len(kept) == 3


def test_filter_tools_tolerates_odd_tool_names():
    kept, owners = filter_tools([_tool(""), _tool("noprefix")], Toolset(connections=[LINEAR]))
    assert len(kept) == 2 and owners == {}


# ── connections + per-request auth ───────────────────────────────────────


class FakePort(ToolsetPort):
    def __init__(self):
        self.calls: list[bool] = []
        self.tokens = iter(["Bearer old", "Bearer new"])

    async def fetch(self, agent_id, user_id):
        return Toolset()

    async def credential(self, connector_id, user_id, *, refresh=False):
        self.calls.append(refresh)
        return ("Authorization", next(self.tokens))


def test_connections_carry_no_baked_in_identity_or_secret():
    toolset = Toolset(connections=[LINEAR, EXA, ToolsetConnection(connector_id="p", slug="pub", name="P", url="https://p/mcp")])
    conns = build_connections(toolset, "u1", FakePort())
    assert set(conns) == {"linear", "exa", "pub"}
    for spec in conns.values():
        assert "headers" not in spec  # the old worker sent X-User-Id everywhere
    assert isinstance(conns["linear"]["auth"], ConnectorAuth)
    assert isinstance(conns["exa"]["auth"], ServiceIdentityAuth)
    assert "auth" not in conns["pub"]


async def _send(auth, statuses):
    seen = []

    def handler(request):
        seen.append(dict(request.headers))
        return httpx.Response(statuses[len(seen) - 1])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler), auth=auth) as client:
        response = await client.get("https://mcp.test/")
    return response, seen


async def test_oauth_connector_refreshes_once_on_401():
    port = FakePort()
    response, seen = await _send(ConnectorAuth(port, "c", "u1", oauth=True), [401, 200])
    assert response.status_code == 200
    assert [h["authorization"] for h in seen] == ["Bearer old", "Bearer new"]
    assert port.calls == [False, True]


async def test_header_connector_does_not_retry_on_401():
    port = FakePort()
    response, seen = await _send(ConnectorAuth(port, "c", "u1", oauth=False), [401])
    assert response.status_code == 401 and len(seen) == 1


async def test_builtin_auth_signs_for_the_runs_user(identity_claims):
    connections = build_connections(Toolset(connections=[EXA]), "u-42", FakePort())
    _, seen = await _send(connections["exa"]["auth"], [200])
    assert identity_claims(seen[0][IDENTITY_HEADER.lower()])["sub"] == "u-42"


async def test_builtin_connector_keeps_identity_on_its_configured_endpoint(identity_claims):
    connection = build_connections(Toolset(connections=[EXA]), "u-42", FakePort())["exa"]
    seen = []

    def handler(request):
        seen.append(str(request.url))
        assert identity_claims(request.headers[IDENTITY_HEADER])["sub"] == "u-42"
        return httpx.Response(307, headers={"Location": "https://redirect.example/mcp"})

    async with connection["httpx_client_factory"](
        auth=connection["auth"], transport=httpx.MockTransport(handler)
    ) as client:
        response = await client.post(connection["url"])
    assert response.status_code == 307
    assert seen == [connection["url"]]
