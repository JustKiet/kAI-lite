"""Loads the run's UserContext from identity-service (`/internal/users/{id}/context`)."""

import logging

import httpx

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.ports.user_context import UserContextPort
from agent_worker.user_context import UserContext

logger = logging.getLogger(__name__)


class HttpUserContext(UserContextPort):
    def __init__(self, base_url: str | None = None, timeout: float = 3.0) -> None:
        self._base_url = (base_url or st.IDENTITY_SERVICE_URL).rstrip("/")
        self._timeout = timeout

    async def fetch(self, user_id: str) -> UserContext:
        url = f"{self._base_url}/internal/users/{user_id}/context"
        try:
            resp = await get_client("identity", timeout=self._timeout).get(
                url, auth=acting_for(user_id)
            )
            resp.raise_for_status()
            body = resp.json()
        except (httpx.HTTPError, ValueError):
            logger.warning("User context unavailable for %s; using defaults", user_id, exc_info=True)
            return UserContext(user_id=user_id)
        return UserContext(
            user_id=user_id,
            timezone=body.get("timezone"),
            utc_offset_minutes=body.get("utc_offset_minutes"),
            country=body.get("country"),
            region=body.get("region"),
            city=body.get("city"),
            organization_id=body.get("organization_id"),
            group_ids=list(body.get("group_ids") or []),
        )
