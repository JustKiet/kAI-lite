"""conversation-service's service-only sandbox binding (`/internal/conversations/{id}/sandbox`)."""

import httpx

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.ports.conversation_sandbox import ConversationSandboxPort


class HttpConversationSandbox(ConversationSandboxPort):
    def __init__(self, base_url: str | None = None, timeout: float = 5.0) -> None:
        self._base_url = (base_url or st.CONVERSATION_SERVICE_URL).rstrip("/")
        self._timeout = timeout

    def _url(self, conversation_id: str) -> str:
        return f"{self._base_url}/internal/conversations/{conversation_id}/sandbox"

    def _client(self) -> httpx.AsyncClient:
        return get_client("conversation", timeout=self._timeout)

    async def get(self, conversation_id: str, user_id: str) -> str | None:
        resp = await self._client().get(self._url(conversation_id), auth=acting_for(user_id))
        resp.raise_for_status()
        return resp.json().get("sandbox_id")

    async def set(self, conversation_id: str, user_id: str, sandbox_id: str | None) -> None:
        resp = await self._client().put(
            self._url(conversation_id), json={"sandbox_id": sandbox_id}, auth=acting_for(user_id)
        )
        resp.raise_for_status()
