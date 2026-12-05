"""Ask svc-conversation whether the caller owns a project or conversation."""

from __future__ import annotations

from urllib.parse import quote

import httpx

from knowledge_service.config import settings as st
from knowledge_service.exceptions import UpstreamError
from knowledge_service.identity import ServiceIdentity
from knowledge_service.ports.scopes import ScopeAccessPort


class HttpScopeAccess(ScopeAccessPort):
    def __init__(self, identity: ServiceIdentity, base_url: str | None = None) -> None:
        self._identity = identity
        self._base_url = (base_url or st.CONVERSATION_SERVICE_URL).rstrip("/")
        self._client = httpx.AsyncClient(timeout=5.0, trust_env=False)

    async def can_use(self, scope_type: str, scope_id: str, user_id: str) -> bool:
        if scope_id in ("", ".", ".."):
            return False
        try:
            resp = await self._client.get(
                f"{self._base_url}/internal/scopes/{scope_type}/{quote(scope_id, safe='')}/access",
                headers=self._identity.headers(user_id),
            )
        except httpx.HTTPError as e:
            raise UpstreamError(f"Could not check access to that {scope_type.lower()}") from e
        if resp.status_code in (403, 404):
            return False
        if resp.status_code != 204:
            raise UpstreamError(f"svc-conversation answered {resp.status_code}")
        return True

    async def aclose(self) -> None:
        await self._client.aclose()
