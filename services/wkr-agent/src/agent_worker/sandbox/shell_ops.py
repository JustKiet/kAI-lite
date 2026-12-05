"""Shell-based filesystem ops shared by every sandbox backend.

`deepagents`' `BaseSandbox` already ships default `ls`/`glob`/`read`
implementations, but they are tuned for the reference backends. Two of them
misbehave on the runtimes we actually use. Ported from agensus, where it kept
two providers (OpenSandbox and Daytona) observably identical; only Daytona is
carried over, but a provider class still implements just the four genuinely
provider-specific primitives (`execute`, `id`, `upload_files`,
`download_files`) and inherits everything observable from here:

* `ls`    — `find`-based. `BaseSandbox`'s default shells out to a multiline
            `python3 -c` script, which silently returns empty on some sandbox
            configs (multiline quoting + stderr swallowed) even when the
            directory clearly has files.
* `glob`  — `find`-based, returning **absolute** paths. deepagents >= 0.7
            applies `_check_fs_permission` deny rules against glob output and
            those rules only match absolute paths, so returning relative paths
            (which this backend used to do via `-printf '%P'`) quietly
            defeated them.
* `read`  — routes binary files through `download_files`/base64 instead of the
            text-oriented paginating read.
* output caps — `execute` output is capped so a runaway command can't blow up
            the context window. Daytona's own backend applies no cap at all.
"""

from __future__ import annotations

import base64
import shlex

from deepagents.backends.protocol import (
    FileData,
    FileInfo,
    GlobResult,
    LsResult,
    ReadResult,
)
from deepagents.backends.utils import _get_file_type  # type: ignore[reportPrivateUsage]

DEFAULT_MAX_OUTPUT_BYTES: int = 10 * 1024 * 1024  # 10 MiB

# Binary reads are hexdumped through `execute`, so they need far more headroom
# than a normal command's output cap.
_BINARY_READ_OUTPUT_BYTES: int = 4_000_000


def glob_pattern_to_find_args(base: str, pattern: str) -> tuple[str, str, int | None]:
    """
    Convert a glob *pattern* relative to *base* into (search_path, name_filter, max_depth).

    ``max_depth=None`` means no limit on depth (recursive), ``max_depth=1`` means
    the immediate directory only (non-recursive). The conversion rules are:

    * ``**/*.py`` -> (base, '*.py', None)
    * ``*.py`` -> (base, '*.py', 1)
    * ``src/**/*.py`` -> (base/src, '*.py', None)
    * ``src/sub/*.py`` -> (base/src/sub, '*.py', 1)
    """
    parts = pattern.split("/")
    is_recursive = any(part == "**" for part in parts)

    if is_recursive:
        prefix: list[str] = []
        for p in parts:
            if p == "**":
                break
            prefix.append(p)
        name = next((p for p in reversed(parts) if p != "**"), "*")
        search_path = "/".join([base.rstrip("/")] + prefix) if prefix else base
        return search_path, name, None
    else:
        name = parts[-1] or "*"
        prefix = parts[:-1]
        search_path = "/".join([base.rstrip("/")] + prefix) if prefix else base
        return search_path, name, 1


class ShellOpsMixin:
    """Provider-agnostic `ls`/`glob`/`read` + output capping.

    Mix in *before* the concrete `BaseSandbox` subclass so these overrides win
    on the MRO while `super()` still resolves to the deepagents defaults::

        class PlatformDaytonaSandbox(ShellOpsMixin, DaytonaSandbox): ...
    """

    # Concrete backends overwrite this in __init__; the class-level default
    # keeps the mixin usable standalone (and in tests).
    _max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES

    # ── Output capping ────────────────────────────────────────────────────

    def _apply_output_cap(self, output: str) -> tuple[str, bool]:
        """Clamp `output` to `_max_output_bytes`, keeping head and tail.

        Returns `(output, truncated)`. The middle is replaced with a marker so
        the model can tell that it is looking at an elided result rather than
        a complete one.
        """
        limit = self._max_output_bytes
        if len(output) <= limit:
            return output, False
        head = output[: limit // 2]
        tail = output[-limit // 2 :]
        dropped = len(output) - limit
        return (
            f"{head}\n...[output truncated {dropped} characters]...\n{tail}",
            True,
        )

    # ── Listing ───────────────────────────────────────────────────────────

    def ls(self, path: str) -> LsResult:
        """List the immediate children of `path` using `find`.

        Returns absolute paths, matching `BaseSandbox.ls`'s contract.
        """
        # Strip trailing slash so `find` treats the path as a single dir.
        # `find /skills/` and `find /skills` both work, but stripping keeps
        # `-printf '%p\t%y'` outputs cleaner.
        target = path.rstrip("/") or "/"
        cmd = (
            f"find {shlex.quote(target)} -mindepth 1 -maxdepth 1 "
            f"-printf '%p\\t%y\\n' 2>/dev/null || true"
        )
        result = self.execute(cmd)  # type: ignore[attr-defined]
        return LsResult(entries=_parse_find_output(result.output))

    def glob(self, pattern: str, path: str | None = None) -> GlobResult:
        """Match `pattern` under `path` using `find`, returning absolute paths.

        `path=None` means "search from the filesystem root", matching the
        `BaseSandbox` signature introduced in deepagents 0.7.
        """
        base = path or "/"
        search_path, name_filter, max_depth = glob_pattern_to_find_args(base, pattern)
        depth_arg = f"-maxdepth {max_depth}" if max_depth is not None else ""
        # `%p` (absolute) rather than `%P` (relative): deepagents applies
        # filesystem permission deny rules to these paths and they only match
        # absolute ones.
        cmd = (
            f"find {shlex.quote(search_path)} {depth_arg} "
            f"-name {shlex.quote(name_filter)} "
            f"-printf '%p\\t%y\\n' 2>/dev/null || true"
        )
        result = self.execute(cmd)  # type: ignore[attr-defined]
        return GlobResult(matches=_parse_find_output(result.output))

    # ── Reading ───────────────────────────────────────────────────────────

    def read(self, file_path: str, offset: int = 0, limit: int = 2000) -> ReadResult:
        """Read `file_path`, routing binary content through base64.

        Text files use the deepagents paginating reader unchanged. Binary
        files go through `download_files` first (one round trip, no shell
        quoting) and fall back to `base64 -w0` via `execute` when the SDK
        path fails.
        """
        if _get_file_type(file_path) == "text":
            return super().read(file_path, offset, limit)  # type: ignore[misc]

        responses = self.download_files([file_path])  # type: ignore[attr-defined]
        if responses and not responses[0].error:
            content = responses[0].content
            if not content:
                raise ValueError("No content in file download response")
            if isinstance(content, (bytes, bytearray)):
                encoded = base64.b64encode(bytes(content)).decode("ascii")
            else:
                # Already-base64 payloads come back as str.
                encoded = str(content)
            return ReadResult(
                file_data=FileData(content=encoded, encoding="base64"), error=None
            )

        saved_limit = self._max_output_bytes
        self._max_output_bytes = max(saved_limit, _BINARY_READ_OUTPUT_BYTES)
        try:
            result = self.execute(  # type: ignore[attr-defined]
                f"base64 -w0 {shlex.quote(file_path)} 2>/dev/null"
            )
        finally:
            self._max_output_bytes = saved_limit

        b64_text = result.output.strip()
        if result.exit_code != 0 or not b64_text:
            return ReadResult(
                file_data=None,
                error=f"File not found or could not be read: {file_path}",
            )
        return ReadResult(
            file_data=FileData(content=b64_text, encoding="base64"), error=None
        )


def _parse_find_output(output: str) -> list[FileInfo]:
    """Parse `find -printf '%p\\t%y\\n'` output into `FileInfo` entries."""
    stripped = output.strip()
    if not stripped:
        return []
    entries: list[FileInfo] = []
    for line in stripped.splitlines():
        parts = line.split("\t", 1)
        if len(parts) != 2:
            continue
        abs_path, ftype = parts
        if abs_path:
            entries.append(FileInfo(path=abs_path, is_dir=ftype == "d"))
    return entries
