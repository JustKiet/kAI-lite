"""Artifact byte production: read sandbox files and surface them as artifacts.

The worker owns no object store. It asks the conversation service to *reserve* a
blob, PUTs the bytes to the presigned URL it gets back, then *confirms* — so the
conversation service still owns blob identity and metadata, but never handles the
bytes. The worker stays thin (httpx).

Ported in spirit from `agensus_v2/agents/tools/display_media.py::surface_sandbox_file`,
adapted to the deepagents backend API (`adownload_files`) and an HTTP upload.
"""

from __future__ import annotations

import hashlib
import logging
import mimetypes
import os
from typing import Any

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for

logger = logging.getLogger(__name__)


class ArtifactUploader:
    """Uploads artifact bytes straight to the object store.

    Three steps: reserve a blob (conversation-service), PUT the bytes to the
    presigned URL (object store), confirm (conversation-service). The bytes never
    transit conversation-service, which previously buffered a whole artifact —
    up to 200 MiB — in the *shared* API process, where one large file could OOM
    reads for every user.
    """

    def __init__(self, base_url: str | None = None, timeout: float = 30.0) -> None:
        self._base_url = (base_url or st.CONVERSATION_SERVICE_URL).rstrip("/")
        self._timeout = timeout

    async def upload(
        self,
        data: bytes,
        user_id: str,
        filename: str,
        content_type: str | None = None,
    ) -> dict[str, Any]:
        """Reserve → PUT → confirm; return the ArtifactRef dict.

        Returns {blob_id, name, mime, size, kind, url}. `url` is a short-lived
        read URL so the streamed ARTIFACT event renders immediately; it is
        stripped before persistence. Raises on transport/HTTP error.
        """
        mime = content_type or "application/octet-stream"
        api = get_client("conversation", timeout=self._timeout)

        # The blob is reserved for, and confirmed as, the run's user.
        reserve = await api.post(
            f"{self._base_url}/blobs/upload-url",
            json={"filename": filename, "content_type": mime},
            auth=acting_for(user_id),
        )
        reserve.raise_for_status()
        reserved = reserve.json()
        blob_id = reserved["blob_id"]

        # Straight to the object store. Separate client: the upload timeout
        # scales with artifact size and shouldn't constrain API calls.
        store = get_client("blobstore", timeout=self._upload_timeout(len(data)))
        put = await store.put(
            reserved["upload_url"],
            content=data,
            headers={"Content-Type": mime},
        )
        put.raise_for_status()

        confirm = await api.post(
            f"{self._base_url}/blobs/{blob_id}/confirm", auth=acting_for(user_id)
        )
        confirm.raise_for_status()
        return confirm.json()

    @staticmethod
    def _upload_timeout(size_bytes: int) -> float:
        """Allow ~1 MiB/s plus a floor, so large artifacts aren't cut off."""
        return max(30.0, size_bytes / (1024 * 1024))


async def _fetch_backend_bytes(backend: Any, path: str) -> bytes | str:
    """Read a file from the deepagents sandbox backend.

    Returns bytes on success or a user-readable error string on failure.
    """
    try:
        downloads = await backend.adownload_files([path])
    except Exception as exc:  # noqa: BLE001
        logger.exception("adownload_files failed for %s", path)
        return f"Error: could not read {path} ({exc.__class__.__name__})."
    if not downloads:
        return f"Error: no response reading {path}."
    download = downloads[0]
    err = getattr(download, "error", None)
    raw = getattr(download, "content", None)
    if err:
        return f"Error: file not readable at {path} ({err})."
    if not isinstance(raw, (bytes, bytearray)):
        return f"Error: empty content at {path}."
    return bytes(raw)


async def surface_sandbox_file(
    *,
    backend: Any,
    uploader: ArtifactUploader,
    user_id: str,
    path: str,
    max_bytes: int,
    workspace_prefix: str,
    content_cache: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | str:
    """Fetch a sandbox file, upload its bytes, return an artifact ref dict.

    Shared by `display_media` (explicit) and the write-surfacing middleware
    (automatic). Returns the ref dict on success or a user-readable error
    string on failure. `content_cache` is an optional sha256→ref dedup map so a
    file surfaced by both paths uploads once.
    """
    if not isinstance(path, str) or not path.startswith(workspace_prefix):
        return (
            f"Error: `path` must be an absolute path under "
            f"{workspace_prefix!r} — got {path!r}."
        )

    raw = await _fetch_backend_bytes(backend, path)
    if isinstance(raw, str):
        return raw

    if len(raw) > max_bytes:
        return (
            f"Error: file at {path} is {len(raw)} bytes, exceeds the "
            f"{max_bytes}-byte artifact cap."
        )

    name = os.path.basename(path) or "artifact"
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"

    content_hash = hashlib.sha256(raw).hexdigest()
    if content_cache is not None and content_hash in content_cache:
        return content_cache[content_hash]

    try:
        ref = await uploader.upload(raw, user_id, name, mime)
    except Exception:  # noqa: BLE001
        logger.exception("artifact upload failed for %s (%d bytes)", name, len(raw))
        return (
            "Error: failed to upload artifact to blob storage. The file exists "
            "in the sandbox but couldn't be surfaced."
        )

    if content_cache is not None:
        content_cache[content_hash] = ref
    return ref
