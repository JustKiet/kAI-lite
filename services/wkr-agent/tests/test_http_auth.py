"""Outbound calls act for the run's user via a signed identity, never a user_id param,
and an agent the user cannot use fails the run instead of falling back."""

import httpx
import pytest

from agent_worker.adapters import http_agent_config, http_history, http_user_context
from agent_worker.adapters.http_agent_config import HttpAgentConfig
from agent_worker.adapters.http_history import HttpConversationHistory
from agent_worker.adapters.http_user_context import HttpUserContext
from agent_worker.identity import IDENTITY_HEADER
from agent_worker.ports.agent_config import AgentConfigFetchError, AgentUnavailableError

AGENT = {"id": "a1", "user_id": "u1", "name": "n", "model_name": "m", "mcp_configs": []}


def _client(handler):
    return lambda *_a, **_kw: httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def test_agent_fetch_signs_as_the_user(monkeypatch, identity_claims):
    seen = {}

    def handler(request):
        seen["user"] = identity_claims(request.headers[IDENTITY_HEADER])["sub"]
        seen["query"] = dict(request.url.params)
        return httpx.Response(200, json=AGENT)

    monkeypatch.setattr(http_agent_config, "get_client", _client(handler))
    cfg = await HttpAgentConfig(base_url="http://agent").fetch("a1", "u1")
    assert cfg.id == "a1"
    assert seen == {"user": "u1", "query": {}}


@pytest.mark.parametrize("status", [403, 404])
async def test_agent_the_user_cannot_use_raises(monkeypatch, status):
    monkeypatch.setattr(http_agent_config, "get_client", _client(lambda r: httpx.Response(status)))
    with pytest.raises(AgentUnavailableError):
        await HttpAgentConfig(base_url="http://agent").fetch("a1", "u1")


async def test_agent_service_failure_raises_instead_of_falling_back(monkeypatch):
    monkeypatch.setattr(http_agent_config, "get_client", _client(lambda r: httpx.Response(500)))
    with pytest.raises(AgentConfigFetchError):
        await HttpAgentConfig(base_url="http://agent").fetch("a1", "u1")


async def test_history_and_settlement_checks_act_for_the_user(monkeypatch, identity_claims):
    calls = []

    def handler(request):
        user_id = identity_claims(request.headers[IDENTITY_HEADER])["sub"]
        calls.append((request.url.path, user_id, "user_id" in request.url.params))
        if request.url.path.endswith("/turns/settled"):
            return httpx.Response(200, json={"settled": True, "pending_turns": []})
        return httpx.Response(200, json=[{"role": "user", "content": "hi"}])

    monkeypatch.setattr(http_history, "get_client", _client(handler))
    history = HttpConversationHistory(base_url="http://conv")
    assert await history.wait_for_prior_turns("c1", "u1", turn_seq=2, timeout=1.0)
    msgs = await history.fetch("c1", "u1", limit=10)
    assert msgs[0].content == "hi"
    assert calls == [
        ("/conversations/c1/turns/settled", "u1", False),
        ("/conversations/c1/messages", "u1", False),
    ]


async def test_worker_context_uses_application_user_and_identity_response(monkeypatch, identity_claims):
    def handler(request):
        assert request.url.path == "/internal/users/u1/context"
        assert identity_claims(request.headers[IDENTITY_HEADER])["sub"] == "u1"
        assert "Authorization" not in request.headers
        return httpx.Response(200, json={"user_id": "u1", "timezone": "UTC", "group_ids": ["g1"]})

    monkeypatch.setattr(http_user_context, "get_client", _client(handler))
    context = await HttpUserContext(base_url="http://identity").fetch("u1")
    assert (context.user_id, context.timezone, context.city, context.group_ids) == ("u1", "UTC", None, ["g1"])
