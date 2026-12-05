"""Signed acting-user access to svc-knowledge's document retrieval API."""

from typing import Any

import httpx
from fastmcp.exceptions import ToolError

from identity import HEADER, Identity
from knowledge import DocumentHit, DocumentMatch, DocumentPages, MissingDocument


class KnowledgeClient:
    def __init__(self, url: str, identity: Identity) -> None:
        self._url = url.rstrip("/") + "/internal/documents/retrieval"
        self._identity = identity

    async def _request(self, user_id: str, operation: str, body: dict[str, Any]) -> Any:
        headers = {HEADER: self._identity.mint("svc-mcp-gateway", user_id)}
        try:
            async with httpx.AsyncClient(timeout=125, trust_env=False) as client:
                response = await client.post(f"{self._url}/{operation}", headers=headers, json=body)
        except httpx.RequestError:
            raise ToolError("Could not reach Knowledge") from None
        if response.status_code != 200:
            if response.status_code == 400:
                raise ToolError("Knowledge rejected the document query or page range")
            raise ToolError("Knowledge request failed")
        try:
            return response.json()
        except ValueError:
            raise ToolError("Knowledge returned an invalid response") from None

    async def retrieve_relevant_documents(self, user_id: str, query: str) -> list[DocumentHit]:
        return await self._request(user_id, "semantic", {"query": query})

    async def get_document_summary(self, user_id: str, document_id_or_name: str) -> str | None:
        return await self._request(user_id, "summary", {"document_id_or_name": document_id_or_name})

    async def get_document_pages(
        self, user_id: str, document_id_or_name: str, *, page_number: int | None,
        start_page: int | None, end_page: int | None,
    ) -> DocumentPages | MissingDocument:
        return await self._request(user_id, "pages", {
            "document_id_or_name": document_id_or_name,
            "page_number": page_number,
            "start_page": start_page,
            "end_page": end_page,
        })

    async def search_documents_by_title(self, user_id: str, query: str) -> list[DocumentMatch]:
        return await self._request(user_id, "titles", {"query": query})
