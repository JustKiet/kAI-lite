"""Connector plumbing in the worker: per-request auth, tool filtering and
attribution, citations from namespaced search tools.

Ports agensus `test_mcp_tool_name_namespacing.py` and the `filter_tools`
cases of `test_mcp_resolver.py`.
"""

import json
from types import SimpleNamespace

import httpx
from langchain_core.messages import AIMessage, ToolMessage
from langchain_mcp_adapters.client import MultiServerMCPClient

from agent_worker.adapters.deepagents_agent import handle_update_message, strip_connector_prefix
from agent_worker.config import settings as st
from agent_worker.identity import IDENTITY_HEADER
from agent_worker.mcp_cache import MCPClientCache, filter_tools
from agent_worker.types import LLMEventType, Toolset, ToolsetConnection

LINEAR = ToolsetConnection(connector_id="c-lin", slug="linear", name="Linear", url="https://x/mcp", auth="header")
EXA = ToolsetConnection(connector_id="c-exa", slug="exa", name="Web Search (EXA)", url="", auth="builtin")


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


async def test_gateway_client_uses_gateway_identity_and_keeps_tool_attribution(monkeypatch, identity_claims):
    monkeypatch.setattr(st, "MCP_GATEWAY_URL", "http://mcp-gateway:8006")

    async def get_tools(client, *, server_name):
        assert list(client.connections) == [server_name] == ["gateway"]
        assert not client.tool_name_prefix
        connection = client.connections["gateway"]
        assert connection["url"] == "http://mcp-gateway:8006/mcp"
        assert connection["headers"] == {"X-Kai-Agent-ID": "agent-1"}
        def handler(request):
            assert identity_claims(request.headers[IDENTITY_HEADER])["sub"] == "user-1"
            assert request.headers["X-Kai-Agent-ID"] == "agent-1"
            return httpx.Response(307, headers={"Location": "https://untrusted.example/"})

        async with connection["httpx_client_factory"](
            auth=connection["auth"], headers=connection["headers"], transport=httpx.MockTransport(handler)
        ) as http:
            assert (await http.post(connection["url"])).status_code == 307
        return [_tool("linear_search"), _tool("exa_exa_web_search")]

    monkeypatch.setattr(MultiServerMCPClient, "get_tools", get_tools)
    resolved = await MCPClientCache().get_tools("agent-1", "user-1", Toolset(connections=[LINEAR, EXA]))
    assert {name: owner.slug for name, owner in resolved.owners.items()} == {
        "linear_search": "linear", "exa_exa_web_search": "exa",
    }
