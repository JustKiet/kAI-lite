"""A sandbox backend that only exists once something uses it.

Resolving a conversation's sandbox up front (as agensus did) put a cloud VM
behind every new chat — "what's 2+2?" included — and added its 1–4 s startup
to the first token. This proxy hands deepagents a backend immediately and
creates or resumes the real sandbox on the first file or shell operation.

deepagents drives backends through their async methods on the async path the
worker uses, so resolution happens there. A synchronous call from a worker
thread resolves through the run's event loop; one made on the loop thread
itself before resolution cannot wait without blocking the loop, so it fails
fast — the tool-exception middleware turns that into a tool error — instead
of deadlocking the run.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from deepagents.backends.protocol import (
    DeleteResult,
    EditResult,
    ExecuteResponse,
    FileDownloadResponse,
    FileUploadResponse,
    GlobResult,
    GrepResult,
    LsResult,
    ReadResult,
    WriteResult,
    _method_accepts_max_count,  # type: ignore[reportPrivateUsage]
    execute_accepts_timeout,
)
from deepagents.backends.sandbox import BaseSandbox

_SYNC_RESOLVE_TIMEOUT_SECONDS = 300.0


class LazySandbox(BaseSandbox):
    def __init__(
        self,
        resolve: Callable[[], Awaitable[BaseSandbox]],
        loop: asyncio.AbstractEventLoop | None = None,
        on_resolved: Callable[[BaseSandbox], Awaitable[None]] | None = None,
    ) -> None:
        self._resolve = resolve
        self._on_resolved = on_resolved
        self._loop = loop or asyncio.get_running_loop()
        self._backend: BaseSandbox | None = None
        self._lock = asyncio.Lock()

    @property
    def is_resolved(self) -> bool:
        return self._backend is not None

    @property
    def id(self) -> str:
        return self._backend.id if self._backend is not None else "pending"

    async def resolve(self) -> BaseSandbox:
        if self._backend is None:
            async with self._lock:
                if self._backend is None:
                    backend = await self._resolve()
                    if self._on_resolved is not None:
                        await self._on_resolved(backend)
                    self._backend = backend
        return self._backend

    def _resolve_sync(self) -> BaseSandbox:
        if self._backend is not None:
            return self._backend
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is self._loop:
            raise RuntimeError("The sandbox is still starting; retry this file operation.")
        future = asyncio.run_coroutine_threadsafe(self.resolve(), self._loop)
        return future.result(timeout=_SYNC_RESOLVE_TIMEOUT_SECONDS)

    # ── shell + transfer ─────────────────────────────────────────────────

    def execute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        real = self._resolve_sync()
        if timeout is not None and execute_accepts_timeout(type(real)):
            return real.execute(command, timeout=timeout)
        return real.execute(command)

    async def aexecute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        real = await self.resolve()
        if timeout is not None and execute_accepts_timeout(type(real)):
            return await real.aexecute(command, timeout=timeout)
        return await real.aexecute(command)

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        return self._resolve_sync().upload_files(files)

    async def aupload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        return await (await self.resolve()).aupload_files(files)

    def download_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        return self._resolve_sync().download_files(paths)

    async def adownload_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        return await (await self.resolve()).adownload_files(paths)

    # ── filesystem: always the real backend's own implementation ─────────

    def ls(self, path: str) -> LsResult:
        return self._resolve_sync().ls(path)

    async def als(self, path: str) -> LsResult:
        return await (await self.resolve()).als(path)

    def read(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        return self._resolve_sync().read(file_path, offset, limit)

    async def aread(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        return await (await self.resolve()).aread(file_path, offset, limit)

    def write(self, file_path: str, content: str) -> WriteResult:
        return self._resolve_sync().write(file_path, content)

    async def awrite(self, file_path: str, content: str) -> WriteResult:
        return await (await self.resolve()).awrite(file_path, content)

    def edit(self, file_path: str, old_string: str, new_string: str, replace_all: bool = False) -> EditResult:
        return self._resolve_sync().edit(file_path, old_string, new_string, replace_all)

    async def aedit(self, file_path: str, old_string: str, new_string: str, replace_all: bool = False) -> EditResult:
        return await (await self.resolve()).aedit(file_path, old_string, new_string, replace_all)

    def glob(self, pattern: str, path: str | None = None) -> GlobResult:
        return self._resolve_sync().glob(pattern, path)

    async def aglob(self, pattern: str, path: str | None = None) -> GlobResult:
        return await (await self.resolve()).aglob(pattern, path)

    def grep(
        self, pattern: str, path: str | None = None, glob: str | None = None, *, max_count: int | None = None
    ) -> GrepResult:
        real = self._resolve_sync()
        kwargs = _grep_kwargs(real, "grep", max_count)
        return real.grep(pattern, path, glob, **kwargs)

    async def agrep(
        self, pattern: str, path: str | None = None, glob: str | None = None, *, max_count: int | None = None
    ) -> GrepResult:
        real = await self.resolve()
        kwargs = _grep_kwargs(real, "agrep", max_count)
        return await real.agrep(pattern, path, glob, **kwargs)

    def delete(self, file_path: str) -> DeleteResult:
        return self._resolve_sync().delete(file_path)

    async def adelete(self, file_path: str) -> DeleteResult:
        return await (await self.resolve()).adelete(file_path)


def _grep_kwargs(real: Any, method: str, max_count: int | None) -> dict[str, Any]:
    if max_count is not None and _method_accepts_max_count(type(real), method):  # type: ignore[arg-type]
        return {"max_count": max_count}
    return {}
