"""Copy a conversation's uploads into its sandbox at /workspace/uploads.

Ported from agensus `sandbox/conversation_files_loader.py`. Uploads live in
knowledge-service (searchable via the documents tools); this keeps a working
copy on the conversation's sandbox so the agent can also open them as real
files (pandas, PyPDF, scripts). A manifest keyed by document id avoids
re-downloading unchanged files into a resumed sandbox, and files whose
document was deleted are removed.
"""

from __future__ import annotations

import json
import logging
import re
import shlex
from typing import Any

from agent_worker.config import settings as st
from agent_worker.ports.knowledge import KnowledgeDocument, KnowledgePort

logger = logging.getLogger(__name__)

_MANIFEST_PATH = "/workspace/.uploads_manifest.json"


def sandbox_filename(title: str) -> str:
    return re.sub(r"[^\w.\-]", "_", title) or "untitled"


class ConversationFilesLoader:
    def __init__(self, knowledge: KnowledgePort) -> None:
        self._knowledge = knowledge

    async def sync(self, documents: list[KnowledgeDocument], user_id: str, backend: Any) -> list[str]:
        """Bring /workspace/uploads in line with `documents`; return the filenames there."""
        previous = await self._read_manifest(backend)
        target = {d.id: {"name": sandbox_filename(d.title), "version": d.updated_at or ""} for d in documents}

        stale = [entry["name"] for doc_id, entry in previous.items() if doc_id not in target]
        if stale:
            paths = " ".join(shlex.quote(f"{st.SANDBOX_UPLOADS_DIR}{name}") for name in stale)
            try:
                await backend.aexecute(f"rm -f {paths}")
            except Exception:  # noqa: BLE001
                logger.warning("Could not remove deleted uploads from the sandbox", exc_info=True)

        files: list[tuple[str, bytes]] = []
        for doc in documents:
            if previous.get(doc.id) == target[doc.id]:
                continue
            try:
                files.append((f"{st.SANDBOX_UPLOADS_DIR}{target[doc.id]['name']}", await self._knowledge.download(doc.id, user_id)))
            except Exception:  # noqa: BLE001 — one bad file must not block the rest
                logger.exception("Could not copy upload %s into the sandbox", doc.id)
                target.pop(doc.id)
        if files:
            responses = await backend.aupload_files(files)
            failed = {r.path for r in responses if getattr(r, "error", None)}
            for doc_id in [i for i, e in target.items() if f"{st.SANDBOX_UPLOADS_DIR}{e['name']}" in failed]:
                target.pop(doc_id)
        if files or stale or previous != target:
            await backend.aupload_files([(_MANIFEST_PATH, json.dumps(target).encode())])
        return [entry["name"] for entry in target.values()]

    @staticmethod
    async def _read_manifest(backend: Any) -> dict[str, dict[str, str]]:
        try:
            [resp] = await backend.adownload_files([_MANIFEST_PATH])
            if getattr(resp, "error", None) or not resp.content:
                return {}
            data = json.loads(resp.content)
            return data if isinstance(data, dict) else {}
        except Exception:  # noqa: BLE001 — no manifest yet
            return {}
