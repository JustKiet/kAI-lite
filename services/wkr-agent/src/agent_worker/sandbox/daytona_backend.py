"""Daytona sandbox backend.

`langchain_daytona.DaytonaSandbox` is the deepagents-official Daytona backend
and does the real work (session-based `execute`, `fs.upload_files` /
`fs.download_files`). This subclass adds back the two behaviours our agent
stack depends on that it does not provide, plus the shared shell ops so a
provider switch is invisible to the model:

1. **Output capping.** `DaytonaSandbox.execute` hard-codes `truncated=False`
   and returns whatever the command printed, however large. A single
   `cat`-of-a-big-file or a chatty training loop would then land in the
   context window in full. `ShellOpsMixin` applies a 10 MiB head/tail cap.

2. **stderr framing.** `DaytonaSandbox` appends stderr as
   `\\n<stderr>...</stderr>`. Callers that parse `execute` output — most
   sharply `display_media`'s `base64 -w0` fallback read — expect a plain
   `\\n`-separated suffix, so we normalise to it.
"""

from __future__ import annotations

import re
import shlex

from agent_worker.sandbox.shell_ops import (
    DEFAULT_MAX_OUTPUT_BYTES,
    ShellOpsMixin,
)
import logging
from daytona import Sandbox as DaytonaRuntimeSandbox
from deepagents.backends.protocol import ExecuteResponse
from langchain_daytona import DaytonaSandbox

logger = logging.getLogger(__name__)

# Matches the trailing `\n<stderr>...</stderr>` that DaytonaSandbox.execute
# appends. Anchored to the end because that is the only place it emits one.
_STDERR_WRAPPER = re.compile(r"\n<stderr>(.*)</stderr>\Z", re.DOTALL)

_DEFAULT_EXECUTE_TIMEOUT: int = 180  # seconds


def _subshell(command: str) -> str:
    """Wrap `command` so it runs in its own shell.

    `DaytonaSandbox.execute` runs the command inside a Daytona *session*, then
    polls `get_session_command` for an exit code. A command that terminates
    the shell itself — a bare `exit 3`, or an `exec` — takes the session's
    shell down with it, so no exit code is ever recorded and the SDK polls
    until its timeout: a 5ms command becomes a full-timeout 124.

    Ordinary failures (`false`, a script calling `sys.exit(7)`) are unaffected
    either way, but the model writes shell freely and `|| exit 1` is a natural
    thing for it to emit. Running in a subshell makes the exit terminate that
    subshell instead, and the real status propagates. The agensus OpenSandbox backend
    did the same thing on its timeout path.
    """
    return f"sh -c {shlex.quote(command)}"


class PlatformDaytonaSandbox(ShellOpsMixin, DaytonaSandbox):
    """`DaytonaSandbox` with the platform's output cap, stderr framing and shell ops."""

    def __init__(
        self,
        sandbox: DaytonaRuntimeSandbox,
        *,
        sandbox_id: str | None = None,
        max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES,
        execute_timeout: int = _DEFAULT_EXECUTE_TIMEOUT,
    ) -> None:
        super().__init__(sandbox=sandbox, timeout=execute_timeout)
        self._id = sandbox_id or getattr(sandbox, "id", None) or "daytona"
        self._max_output_bytes = max_output_bytes
        self._execute_timeout = execute_timeout

    @property
    def id(self) -> str:
        return self._id

    def execute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        """Run `command`, capping output and normalising stderr framing.

        `timeout` is clamped to `execute_timeout` so a hung command can't hold
        an agent turn open for Daytona's 30-minute default.
        """
        effective_timeout = (
            self._execute_timeout
            if timeout is None
            else min(timeout, self._execute_timeout)
        )
        response = super().execute(_subshell(command), timeout=effective_timeout)

        output = _STDERR_WRAPPER.sub(
            lambda m: "\n" + m.group(1), response.output or ""
        )
        output, truncated = self._apply_output_cap(output)
        return ExecuteResponse(
            output=output,
            exit_code=response.exit_code,
            truncated=truncated or response.truncated,
        )

    # ── Lifecycle ─────────────────────────────────────────────────────────
    # Nothing in the agent path calls these (the provider owns teardown).

    def __enter__(self) -> "PlatformDaytonaSandbox":
        return self

    def kill(self) -> None:
        try:
            self._sandbox.delete()
        except Exception as e:
            logger.warning(f"Failed to delete Daytona sandbox {self._id}: {e}")

    def close(self) -> None:
        """No-op: Daytona sandboxes are server-side and outlive the client.

        Teardown is the provider's job (`DaytonaProvider.kill_sandbox`), driven
        by conversation delete and Daytona's own auto-stop/auto-delete
        intervals.
        """
        return None
