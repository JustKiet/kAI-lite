"""Auto-surface `write_file` / `edit_file` outputs as artifacts.

The agent rarely calls `display_media` on plain-text outputs (markdown, CSV,
JSON, code). This middleware closes the gap: when a `write_file`/`edit_file`
targeting the configured outputs prefix succeeds, it fetches the bytes and
surfaces them exactly like `display_media` would. `execute` is deliberately
excluded — it can touch many files at once, so the agent must surface those
explicitly.

Ported from `agensus_v2/agents/context/middlewares/write_surfacing_middleware.py`,
adapted to the deepagents backend + HTTP upload.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain.messages import ToolMessage
from langchain.tools.tool_node import ToolCallRequest
from langgraph.types import Command

from agent_worker.artifacts import ArtifactUploader, surface_sandbox_file

logger = logging.getLogger(__name__)

_WRITE_TOOLS = frozenset({"write_file", "edit_file"})


class WriteAutoSurfaceMiddleware(AgentMiddleware):
    """Surface successful write_file / edit_file calls under the outputs prefix."""

    def __init__(
        self,
        backend: Any,
        uploader: ArtifactUploader,
        user_id: str,
        max_bytes: int,
        workspace_prefix: str,
        outputs_prefix: str,
        content_cache: dict[str, dict[str, Any]],
    ) -> None:
        self._backend = backend
        self._uploader = uploader
        self._user_id = user_id
        self._max_bytes = max_bytes
        self._workspace_prefix = workspace_prefix
        self._outputs_prefix = outputs_prefix
        self._content_cache = content_cache

    def _extract_target(self, request: ToolCallRequest) -> str | None:
        tool_call = request.tool_call
        try:
            name = tool_call["name"]
            args = tool_call.get("args") or {}
        except (KeyError, TypeError, AttributeError):
            return None
        if name not in _WRITE_TOOLS or not isinstance(args, dict):
            return None
        file_path = args.get("file_path")
        if not isinstance(file_path, str) or not file_path.startswith(
            self._outputs_prefix
        ):
            return None
        return file_path

    async def _surface(self, result: ToolMessage, file_path: str) -> None:
        outcome = await surface_sandbox_file(
            backend=self._backend,
            uploader=self._uploader,
            user_id=self._user_id,
            path=file_path,
            max_bytes=self._max_bytes,
            workspace_prefix=self._workspace_prefix,
            content_cache=self._content_cache,
        )
        if isinstance(outcome, str):
            logger.info("WriteAutoSurface: skipped %s (%s)", file_path, outcome)
            return
        existing = result.additional_kwargs.setdefault("artifacts", [])
        seen = {a.get("blob_id") for a in existing if isinstance(a, dict)}
        if outcome["blob_id"] not in seen:
            existing.append(outcome)

    def wrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], ToolMessage | Command[Any]],
    ) -> ToolMessage | Command[Any]:
        # Sync path: no upload (surfacing is async). Async path is canonical.
        return handler(request)

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        result = await handler(request)
        if not isinstance(result, ToolMessage):
            return result
        target = self._extract_target(request)
        if target is None:
            return result
        try:
            await self._surface(result, target)
        except Exception:  # noqa: BLE001
            logger.exception("WriteAutoSurface: unexpected error surfacing %s", target)
        return result
