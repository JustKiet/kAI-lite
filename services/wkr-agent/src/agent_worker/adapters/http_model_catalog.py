"""agent-service's model catalog (GET /models), cached in-process.

The catalog is refreshed from LiteLLM and changes rarely, so one fetch serves
every run for `ttl_seconds`. An unreachable catalog is not fatal: the run
proceeds with no spec, which `build_chat_model` treats conservatively.
"""

from __future__ import annotations

import asyncio
import logging
import time

import httpx

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.ports.model_catalog import ModelCatalogPort
from agent_worker.types import ModelSpec

logger = logging.getLogger(__name__)


class HttpModelCatalog(ModelCatalogPort):
    def __init__(self, base_url: str | None = None, ttl_seconds: float = 300.0, timeout: float = 5.0) -> None:
        self._base_url = (base_url or st.AGENT_SERVICE_URL).rstrip("/")
        self._ttl = ttl_seconds
        self._timeout = timeout
        self._models: dict[str, ModelSpec] = {}
        self._fetched_at = 0.0
        self._lock = asyncio.Lock()

    async def _refresh(self, user_id: str) -> None:
        resp = await get_client("agent", timeout=self._timeout).get(
            f"{self._base_url}/models", auth=acting_for(user_id)
        )
        resp.raise_for_status()
        models = resp.json().get("models") or []
        self._models = {m["id"]: ModelSpec.model_validate(m) for m in models if isinstance(m, dict) and "id" in m}
        self._fetched_at = time.monotonic()

    async def get(self, model_id: str, user_id: str) -> ModelSpec | None:
        if time.monotonic() - self._fetched_at > self._ttl:
            async with self._lock:
                if time.monotonic() - self._fetched_at > self._ttl:
                    try:
                        await self._refresh(user_id)
                    except (httpx.HTTPError, ValueError, KeyError):
                        # Keep serving the last good catalog; retry next run.
                        logger.warning("Model catalog unavailable; using last known entries", exc_info=True)
        return self._models.get(model_id)
