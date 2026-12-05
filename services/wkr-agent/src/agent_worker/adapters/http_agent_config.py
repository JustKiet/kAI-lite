"""Loads AgentConfig + skill bundle from the agent-service over HTTP.

Mirrors `adapters/http_history.py` — the runtime plane calls the management
plane to resolve the agent to run, acting for the run's user, so agent-service
applies that user's visibility rules.
"""

import logging
from typing import Any

import httpx

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.ports.agent_config import (
    AgentConfigFetchError,
    AgentConfigPort,
    AgentUnavailableError,
)
from agent_worker.types import AgentConfig

logger = logging.getLogger(__name__)


class HttpAgentConfig(AgentConfigPort):
    def __init__(self, base_url: str | None = None, timeout: float = 5.0) -> None:
        self._base_url = (base_url or st.AGENT_SERVICE_URL).rstrip("/")
        self._timeout = timeout

    def _client(self) -> httpx.AsyncClient:
        return get_client("agent", timeout=self._timeout)

    async def fetch(self, agent_id: str, user_id: str) -> AgentConfig:
        url = f"{self._base_url}/agents/{agent_id}"
        try:
            resp = await self._client().get(url, auth=acting_for(user_id))
        except httpx.HTTPError as e:
            raise AgentConfigFetchError(f"agent-service unreachable: {e}") from e
        if resp.status_code in (403, 404):
            raise AgentUnavailableError(agent_id)
        if resp.status_code != 200:
            raise AgentConfigFetchError(f"agent-service returned {resp.status_code}")
        return AgentConfig.model_validate(resp.json())

    async def fetch_skill_bundle(self, agent_id: str, user_id: str) -> list[dict[str, Any]]:
        url = f"{self._base_url}/agents/{agent_id}/skills/bundle"
        try:
            resp = await self._client().get(url, auth=acting_for(user_id))
            resp.raise_for_status()
            return resp.json()
        except httpx.HTTPError:
            logger.exception("Failed to fetch skill bundle for agent %s", agent_id)
            return []
