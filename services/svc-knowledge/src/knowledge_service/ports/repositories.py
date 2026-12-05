"""Persistence ports. Visibility is applied in the repository (one SQL
predicate), so no caller can list or search past it by forgetting a check."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Sequence
from typing import Optional

from knowledge_service.services.visibility import Viewer
from knowledge_service.types import (
    Chunk,
    Document,
    DocumentPage,
    IngestionJob,
    JobStatus,
    ScopeType,
    ScoredChunk,
)


class DocumentRepositoryPort(ABC):
    @abstractmethod
    async def create(self, document: Document) -> Document: ...

    @abstractmethod
    async def get(self, document_id: str) -> Optional[Document]:
        """Unfiltered — for the pipeline and for 404-vs-403 decisions."""

    @abstractmethod
    async def get_visible(self, document_id: str, viewer: Viewer) -> Optional[Document]: ...

    @abstractmethod
    async def list_visible(
        self,
        viewer: Viewer,
        *,
        scope_type: Optional[ScopeType] = None,
        scope_id: Optional[str] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> list[Document]: ...

    @abstractmethod
    async def search_titles(self, viewer: Viewer, query: str, limit: int) -> list[Document]: ...

    @abstractmethod
    async def find_by_title(self, viewer: Viewer, title: str) -> Optional[Document]:
        """Exact (case-insensitive) title match, newest first — for @name mentions."""

    @abstractmethod
    async def total_bytes(self, owner_user_id: str, scope_type: ScopeType, scope_id: str) -> int: ...

    @abstractmethod
    async def set_extraction(self, document_id: str, *, total_pages: int, document_type: Optional[str]) -> None: ...

    @abstractmethod
    async def set_summary(self, document_id: str, summary: Optional[str]) -> None: ...

    @abstractmethod
    async def delete(self, document_id: str) -> None: ...

    @abstractmethod
    async def delete_in_scope(self, owner_user_id: str, scope_type: ScopeType, scope_id: str) -> list[Document]:
        """Delete the owner's documents in a scope; returns what was deleted."""

    # pages
    @abstractmethod
    async def replace_pages(self, document_id: str, pages: Sequence[str]) -> None: ...

    @abstractmethod
    async def get_pages(self, document_id: str, start: int, end: int) -> list[DocumentPage]: ...

    # chunks
    @abstractmethod
    async def replace_chunks(
        self, document_id: str, chunks: Sequence[tuple[str, dict]], vectors: Sequence[Sequence[float]]
    ) -> int: ...

    @abstractmethod
    async def list_chunks(self, document_id: str) -> list[Chunk]: ...

    @abstractmethod
    async def get_chunk(self, document_id: str, chunk_id: str) -> Optional[Chunk]: ...

    @abstractmethod
    async def update_chunk(self, chunk_id: str, text: str, vector: Sequence[float]) -> None: ...

    @abstractmethod
    async def search_chunks(
        self, viewer: Viewer, vector: Sequence[float], limit: int, document_ids: Optional[Sequence[str]] = None
    ) -> list[ScoredChunk]:
        """Nearest chunks among completed documents the viewer can see."""

    @abstractmethod
    async def commit(self) -> None: ...


class IngestionJobRepositoryPort(ABC):
    @abstractmethod
    async def create(self, job: IngestionJob) -> IngestionJob: ...

    @abstractmethod
    async def get(self, job_id: str) -> Optional[IngestionJob]: ...

    @abstractmethod
    async def list_for_owner(self, owner_user_id: str, ids: Sequence[str]) -> list[IngestionJob]: ...

    @abstractmethod
    async def latest_for_documents(self, document_ids: Sequence[str]) -> dict[str, IngestionJob]: ...

    @abstractmethod
    async def update(
        self,
        job_id: str,
        *,
        status: JobStatus,
        error: Optional[str] = None,
        document_id: Optional[str] = None,
        chunk_count: Optional[int] = None,
        vector_count: Optional[int] = None,
    ) -> None: ...

    @abstractmethod
    async def stale_pending(self, older_than_hours: int) -> list[IngestionJob]: ...

    @abstractmethod
    async def delete(self, job_id: str) -> None: ...

    @abstractmethod
    async def commit(self) -> None: ...
