"""Upload → confirm → queued (agensus `features/media/ingestion/controller.py`).

Two agensus gaps are closed here. Scope: a PROJECT or CONVERSATION upload
is accepted only if conversation-service confirms the caller owns it (agensus
accepted any id). Size: the per-file and per-conversation caps are checked
against the bytes actually stored at confirm time, not only the size the
client declared up front.
"""

from __future__ import annotations

import re
import uuid
from typing import Optional

from knowledge_service.adapters.extractor import is_supported
from knowledge_service.config import settings as st
from knowledge_service.exceptions import (
    ConflictError,
    ForbiddenError,
    InvalidRequestError,
    NotFoundError,
    PayloadTooLargeError,
    UnsupportedMediaError,
)
from knowledge_service.ports.queue import IngestionQueuePort
from knowledge_service.ports.repositories import DocumentRepositoryPort, IngestionJobRepositoryPort
from knowledge_service.ports.scopes import ScopeAccessPort
from knowledge_service.ports.storage import ObjectStoragePort
from knowledge_service.services.visibility import Viewer, can_upload_to
from knowledge_service.types import Document, IngestionJob, JobStatus, ScopeType


def _safe_name(filename: str) -> str:
    return re.sub(r"[^\w.\-]", "_", filename)[-150:] or "file"


def _mib(n: int) -> str:
    return f"{n / (1024 * 1024):.1f} MiB"


class IngestionService:
    def __init__(
        self,
        documents: DocumentRepositoryPort,
        jobs: IngestionJobRepositoryPort,
        storage: ObjectStoragePort,
        scopes: ScopeAccessPort,
        queue: IngestionQueuePort,
    ) -> None:
        self._docs = documents
        self._jobs = jobs
        self._storage = storage
        self._scopes = scopes
        self._queue = queue

    async def _check_scope(self, scope_type: ScopeType, scope_id: Optional[str], viewer: Viewer) -> Optional[str]:
        refusal = can_upload_to(scope_type, scope_id, viewer)
        if refusal:
            raise ForbiddenError(refusal)
        if scope_type == ScopeType.ORG:
            return viewer.organization_id
        if scope_type in (ScopeType.PROJECT, ScopeType.CONVERSATION):
            assert scope_id is not None
            if not await self._scopes.can_use(scope_type.value, scope_id, viewer.user_id):
                raise ForbiddenError(f"That {scope_type.value.lower()} is not yours")
        return scope_id if scope_type != ScopeType.PERSONAL else None

    def _check_size(self, size: int) -> None:
        if size > st.INGESTION_MAX_FILE_BYTES:
            raise PayloadTooLargeError(
                "FILE_TOO_LARGE",
                f"Files can be at most {_mib(st.INGESTION_MAX_FILE_BYTES)}.",
                limit_bytes=st.INGESTION_MAX_FILE_BYTES,
            )

    async def _check_conversation_budget(self, viewer: Viewer, scope_id: str, incoming: int) -> None:
        current = await self._docs.total_bytes(viewer.user_id, ScopeType.CONVERSATION, scope_id)
        limit = st.CONVERSATION_UPLOAD_BYTES_LIMIT
        if current + incoming > limit:
            raise PayloadTooLargeError(
                "CONVERSATION_UPLOAD_LIMIT",
                f"This conversation already has {_mib(current)} of uploads; adding this file "
                f"would exceed the {_mib(limit)} per-conversation limit.",
                limit_bytes=limit,
                current_bytes=current,
                incoming_bytes=incoming,
            )

    async def request_upload(
        self,
        viewer: Viewer,
        *,
        filename: str,
        content_type: Optional[str],
        size_bytes: int,
        scope_type: ScopeType,
        scope_id: Optional[str],
    ) -> tuple[IngestionJob, str]:
        if not is_supported(filename):
            raise UnsupportedMediaError("Supported files: PDF, Word, PowerPoint, Excel, CSV, text, markdown, HTML, JSON")
        if size_bytes <= 0:
            raise InvalidRequestError("The file is empty")
        self._check_size(size_bytes)
        scope_id = await self._check_scope(scope_type, scope_id, viewer)
        if scope_type == ScopeType.CONVERSATION:
            await self._check_conversation_budget(viewer, scope_id or "", size_bytes)

        job_id = str(uuid.uuid4())
        job = await self._jobs.create(
            IngestionJob(
                id=job_id,
                owner_user_id=viewer.user_id,
                blob_key=f"documents/{viewer.user_id}/{job_id}/{_safe_name(filename)}",
                original_filename=filename[:255],
                content_type=content_type,
                size_bytes=size_bytes,
                scope_type=scope_type,
                scope_id=scope_id,
                status=JobStatus.PENDING,
            )
        )
        await self._jobs.commit()
        return job, self._storage.presigned_put(job.blob_key, content_type)

    async def confirm(self, job_id: str, viewer: Viewer) -> IngestionJob:
        job = await self._jobs.get(job_id)
        if job is None or job.owner_user_id != viewer.user_id:
            raise NotFoundError("Upload not found")
        if job.status != JobStatus.PENDING:
            raise ConflictError(f"This upload was already confirmed ({job.status.value})")
        stored = await self._storage.size(job.blob_key)
        if stored is None:
            raise ConflictError("The file has not been uploaded yet")
        try:
            self._check_size(stored)
            if job.scope_type == ScopeType.CONVERSATION:
                await self._check_conversation_budget(viewer, job.scope_id or "", stored)
        except PayloadTooLargeError:
            await self._storage.delete(job.blob_key)
            await self._jobs.update(job.id, status=JobStatus.FAILED, error="File exceeds the upload limit")
            await self._jobs.commit()
            raise

        doc = await self._docs.create(
            Document(
                id=str(uuid.uuid4()),
                title=job.original_filename,
                owner_user_id=job.owner_user_id,
                scope_type=job.scope_type,
                scope_id=job.scope_id,
                blob_key=job.blob_key,
                original_filename=job.original_filename,
                content_type=job.content_type,
                size_bytes=stored,
            )
        )
        await self._jobs.update(job.id, status=JobStatus.QUEUED, document_id=doc.id)
        await self._jobs.commit()
        try:
            await self._queue.publish(job.id)
        except Exception:
            # Committed but not queued: say so on the job instead of leaving
            # it QUEUED forever with nobody coming.
            await self._jobs.update(job.id, status=JobStatus.FAILED, error="Could not queue the document for processing")
            await self._jobs.commit()
            raise
        return job.model_copy(update={"status": JobStatus.QUEUED, "document_id": doc.id, "size_bytes": stored})

    async def jobs(self, viewer: Viewer, ids: list[str]) -> list[IngestionJob]:
        return await self._jobs.list_for_owner(viewer.user_id, ids)

    async def sweep_abandoned(self) -> int:
        """Uploads whose URL was issued but never confirmed."""
        stale = await self._jobs.stale_pending(st.PENDING_UPLOAD_TTL_HOURS)
        for job in stale:
            await self._storage.delete(job.blob_key)
            await self._jobs.delete(job.id)
        await self._jobs.commit()
        return len(stale)
