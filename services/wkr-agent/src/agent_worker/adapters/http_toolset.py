"""agent-service's runtime contract: toolset shapes + per-request credentials."""

import logging

import httpx

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.ports.toolset import ToolsetPort
from agent_worker.types import Toolset

logger = logging.getLogger(__name__)


class HttpToolset(ToolsetPort):
    def __init__(self, base_url: str | None = None, timeout: float = 5.0) -> None:
        self._base_url = (base_url or st.AGENT_SERVICE_URL).rstrip("/")
        self._timeout = timeout

    def _client(self) -> httpx.AsyncClient:
        return get_client("agent", timeout=self._timeout)

    async def fetch(self, agent_id: str, user_id: str) -> Toolset:
        url = f"{self._base_url}/internal/agents/{agent_id}/toolset"
        try:
            resp = await self._client().get(url, auth=acting_for(user_id))
            resp.raise_for_status()
            return Toolset.model_validate(resp.json())
        except (httpx.HTTPError, ValueError):
            logger.exception("Could not resolve the MCP toolset for agent %s", agent_id)
            return Toolset()

    async def credential(self, connector_id: str, user_id: str, *, refresh: bool = False) -> tuple[str, str] | None:
        url = f"{self._base_url}/internal/connectors/{connector_id}/credential"
        resp = await self._client().post(
            url, params={"refresh": "true"} if refresh else None, auth=acting_for(user_id)
        )
        if resp.status_code in (404, 409):
            return None
        resp.raise_for_status()
        body = resp.json()
        return body["header_name"], body["header_value"]
