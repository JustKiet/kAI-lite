"""knowledge-service (:8004) as the run's user (signed service identity)."""

from __future__ import annotations

import httpx

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.ports.knowledge import DocumentNotFound, KnowledgeDocument, KnowledgeError, KnowledgePort


class HttpKnowledge(KnowledgePort):
    def __init__(self, base_url: str | None = None, timeout: float = 15.0) -> None:
        self._base_url = (base_url or st.KNOWLEDGE_SERVICE_URL).rstrip("/")
        self._timeout = timeout

    async def _get(self, path: str, user_id: str, **params) -> dict:
        try:
            resp = await get_client("knowledge", timeout=self._timeout).get(
                f"{self._base_url}{path}", params=params or None, auth=acting_for(user_id)
            )
        except httpx.HTTPError as e:
            raise KnowledgeError(str(e)) from e
        if resp.status_code == 404:
            raise DocumentNotFound(path)
        if resp.is_error:
            raise KnowledgeError(f"knowledge-service answered {resp.status_code}")
        return resp.json()

    async def summary(self, document_id: str, user_id: str) -> tuple[str, str | None]:
        doc = await self._get(f"/documents/{document_id}", user_id)
        return doc["title"], doc.get("summary")

    async def pages(self, document_id: str, start: int, end: int, user_id: str) -> list[tuple[int, str]]:
        body = await self._get(f"/documents/{document_id}/pages", user_id, start=start, end=end)
        return [(p["page_number"], p["content"]) for p in body.get("pages", [])]

    async def find_by_title(self, title: str, user_id: str) -> KnowledgeDocument | None:
        try:
            doc = await self._get("/internal/documents/by-title", user_id, title=title)
        except DocumentNotFound:
            return None
        return KnowledgeDocument(id=doc["id"], title=doc["title"], status=doc.get("status"))

    async def conversation_documents(self, conversation_id: str, user_id: str) -> list[KnowledgeDocument]:
        body = await self._get("/documents", user_id, scope_type="CONVERSATION", scope_id=conversation_id)
        return [
            KnowledgeDocument(id=d["id"], title=d["title"], status=d.get("status"), updated_at=d.get("updated_at"))
            for d in body.get("documents", [])
        ]

    async def download(self, document_id: str, user_id: str) -> bytes:
        link = await self._get(f"/documents/{document_id}/download", user_id)
        try:
            resp = await get_client("knowledge-blobs", timeout=120.0).get(link["url"])
            resp.raise_for_status()
        except httpx.HTTPError as e:
            raise KnowledgeError(f"download failed: {e}") from e
        return resp.content
