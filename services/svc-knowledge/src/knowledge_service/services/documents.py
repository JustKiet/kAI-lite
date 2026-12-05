"""Document reads and management (agensus `features/documents/service.py`).

Every read goes through the visibility predicate; a document the caller
cannot see is reported as not found, so its existence is not disclosed.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Optional

from knowledge_service.exceptions import ForbiddenError, InvalidRequestError, NotFoundError, UpstreamError
from knowledge_service.ports.models import EmbedderPort
from knowledge_service.ports.repositories import DocumentRepositoryPort, IngestionJobRepositoryPort
from knowledge_service.ports.storage import ObjectStoragePort
from knowledge_service.services.visibility import Viewer, can_manage
from knowledge_service.types import Chunk, Document, DocumentPage, IngestionJob, ScopeType, ScoredChunk

logger = logging.getLogger(__name__)

MAX_PAGE_RANGE = 200


class DocumentService:
    def __init__(
        self,
        documents: DocumentRepositoryPort,
        jobs: IngestionJobRepositoryPort,
        storage: ObjectStoragePort,
        embedder: EmbedderPort,
    ) -> None:
        self._docs = documents
        self._jobs = jobs
        self._storage = storage
        self._embedder = embedder

    async def require_visible(self, document_id: str, viewer: Viewer) -> Document:
        doc = await self._docs.get_visible(document_id, viewer)
        if doc is None:
            raise NotFoundError("Document not found")
        return doc

    async def _require_manageable(self, document_id: str, viewer: Viewer) -> Document:
        doc = await self.require_visible(document_id, viewer)
        if not can_manage(doc, viewer):
            raise ForbiddenError("Only the uploader or an admin of this scope can change this document")
        return doc

    # ── reads ────────────────────────────────────────────────────────────

    async def list_documents(
        self,
        viewer: Viewer,
        *,
        scope_type: Optional[ScopeType] = None,
        scope_id: Optional[str] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> list[tuple[Document, Optional[IngestionJob]]]:
        docs = await self._docs.list_visible(viewer, scope_type=scope_type, scope_id=scope_id, ids=ids)
        jobs = await self._jobs.latest_for_documents([d.id for d in docs])
        return [(d, jobs.get(d.id)) for d in docs]

    async def search_titles(self, viewer: Viewer, query: str, limit: int) -> list[tuple[Document, Optional[IngestionJob]]]:
        docs = await self._docs.search_titles(viewer, query, limit)
        jobs = await self._jobs.latest_for_documents([d.id for d in docs])
        return [(d, jobs.get(d.id)) for d in docs]

    async def detail(self, document_id: str, viewer: Viewer) -> tuple[Document, Optional[IngestionJob]]:
        doc = await self.require_visible(document_id, viewer)
        jobs = await self._jobs.latest_for_documents([doc.id])
        return doc, jobs.get(doc.id)

    async def find_by_title(self, viewer: Viewer, title: str) -> Optional[Document]:
        return await self._docs.find_by_title(viewer, title)

    async def pages(self, document_id: str, viewer: Viewer, start: int, end: int) -> list[DocumentPage]:
        await self.require_visible(document_id, viewer)
        if start < 1 or end < start:
            raise InvalidRequestError("Page range must be 1 ≤ start ≤ end")
        if end - start + 1 > MAX_PAGE_RANGE:
            raise InvalidRequestError(f"At most {MAX_PAGE_RANGE} pages per request")
        return await self._docs.get_pages(document_id, start, end)

    async def chunks(self, document_id: str, viewer: Viewer) -> list[Chunk]:
        await self.require_visible(document_id, viewer)
        return await self._docs.list_chunks(document_id)

    async def download_url(
        self, document_id: str, viewer: Viewer, *, for_service: bool = False
    ) -> tuple[Document, str]:
        doc = await self.require_visible(document_id, viewer)
        return doc, self._storage.presigned_get(doc.blob_key, doc.original_filename, for_service=for_service)

    async def search(
        self, viewer: Viewer, query: str, limit: int, document_ids: Optional[Sequence[str]] = None
    ) -> list[ScoredChunk]:
        if not query.strip():
            return []
        try:
            [vector] = await self._embedder.embed([query], input_type="query")
        except Exception as e:  # noqa: BLE001
            raise UpstreamError("Could not embed the query") from e
        return await self._docs.search_chunks(viewer, vector, limit, document_ids)

    # ── writes ───────────────────────────────────────────────────────────

    async def update_chunk(self, document_id: str, chunk_id: str, text: str, viewer: Viewer) -> Chunk:
        await self._require_manageable(document_id, viewer)
        chunk = await self._docs.get_chunk(document_id, chunk_id)
        if chunk is None:
            raise NotFoundError("Chunk not found")
        if not text.strip():
            raise InvalidRequestError("A chunk cannot be empty")
        try:
            [vector] = await self._embedder.embed([text])
        except Exception as e:  # noqa: BLE001
            raise UpstreamError("Could not re-embed the chunk; nothing was changed") from e
        await self._docs.update_chunk(chunk_id, text, vector)
        await self._docs.commit()
        return chunk.model_copy(update={"text": text})

    async def delete(self, document_id: str, viewer: Viewer) -> None:
        doc = await self._require_manageable(document_id, viewer)
        await self._docs.delete(doc.id)  # pages, chunks and jobs cascade
        await self._docs.commit()
        await self._storage.delete(doc.blob_key)

    async def delete_scope(self, viewer: Viewer, scope_type: ScopeType, scope_id: str) -> int:
        """A deleted conversation or project takes its uploads with it."""
        if scope_type not in (ScopeType.CONVERSATION, ScopeType.PROJECT):
            raise InvalidRequestError("Only conversation and project scopes are deleted this way")
        deleted = await self._docs.delete_in_scope(viewer.user_id, scope_type, scope_id)
        await self._docs.commit()
        for doc in deleted:
            await self._storage.delete(doc.blob_key)
        return len(deleted)
