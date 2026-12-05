"""Daytona sandbox provider (ported from agensus `agents/sandbox/daytona/provider.py`).

Maps the conversation-scoped sandbox model onto Daytona:

* **Persistence.** A Daytona sandbox *is* the persistent unit — its
  filesystem survives stop/start — so a conversation keeps its sandbox id and
  later turns resume the same box. `/workspace/uploads` and `/skills` stay
  warm between turns, which is what the manifest-diffing loaders assume.

* **Ownership.** Every sandbox is labelled with the conversation and user it
  was created for, and a stored id is only resumed when both labels match.
  The id comes from the conversation row; trusting it blindly would let a
  wrong or tampered id attach one user's run to another user's files.

* **Idle handling.** `auto_stop_interval` stops an idle sandbox (filesystem
  intact, resumable); `auto_delete_interval` eventually reclaims it. Both are
  Daytona-side, so an abandoned conversation costs nothing without the backend
  having to run a reaper.

* **Cold start.** Creation is from a pre-built *snapshot* (`DAYTONA_SNAPSHOT`),
  so there is no image pull to hide behind a pre-warmed pool.
"""

from __future__ import annotations

import asyncio
from typing import Any

from agent_worker.sandbox.daytona_backend import PlatformDaytonaSandbox
from agent_worker.ports.sandbox import SandboxProvider
import logging
from daytona import (
    CreateSandboxFromImageParams,
    CreateSandboxFromSnapshotParams,
    Daytona,
    DaytonaConfig,
    Resources,
    Sandbox,
    SandboxState,
)
from deepagents.backends.sandbox import BaseSandbox

logger = logging.getLogger(__name__)

# States a sandbox can be resumed from. Anything else (destroyed, error,
# build_failed, …) means the handle is spent and the conversation needs a
# fresh box.
_RESUMABLE_STATES: frozenset[str] = frozenset(
    {
        SandboxState.STOPPED.value,
        SandboxState.ARCHIVED.value,
        SandboxState.PAUSED.value,
    }
)

_RUNNING_STATES: frozenset[str] = frozenset(
    {
        SandboxState.STARTED.value,
        SandboxState.STARTING.value,
        SandboxState.RESUMING.value,
        SandboxState.RESTORING.value,
    }
)

# Directories the agent stack hard-codes. `ConversationFilesLoader` writes to
# /workspace/uploads, `WriteAutoSurfaceMiddleware` watches /workspace/outputs,
# and `SkillSandboxLoader` writes to /skills. A snapshot may not ship any of
# them, and /skills sits at the filesystem root where the default sandbox user
# usually cannot mkdir — hence the sudo fallback.
LABEL_CONVERSATION = "platform.conversation_id"
LABEL_USER = "platform.user_id"

_REQUIRED_DIRS: tuple[str, ...] = (
    "/workspace",
    "/workspace/uploads",
    "/workspace/outputs",
    "/skills",
)


class DaytonaProvider(SandboxProvider):
    """Provisions conversation sandboxes on Daytona Cloud."""

    def __init__(
        self,
        api_key: str,
        *,
        api_url: str | None = None,
        target: str | None = None,
        organization_id: str | None = None,
        snapshot: str | None = None,
        image: str | None = None,
        auto_stop_minutes: int = 20,
        auto_archive_minutes: int = 60,
        auto_delete_minutes: int = 1440,
        create_timeout_seconds: float = 180.0,
        cpu: int | None = None,
        memory_gb: int | None = None,
        disk_gb: int | None = None,
    ) -> None:
        if not api_key:
            raise ValueError(
                "DAYTONA_API_KEY is required when SANDBOX_PROVIDER=daytona"
            )
        if snapshot and image:
            logger.warning(
                "Both DAYTONA_SNAPSHOT and DAYTONA_IMAGE are set; "
                "using the snapshot and ignoring the image."
            )

        self._client = Daytona(
            DaytonaConfig(
                api_key=api_key,
                api_url=api_url or None,
                target=target or None,
                organization_id=organization_id or None,
            )
        )
        self._snapshot = snapshot or None
        self._image = image or None
        self._auto_stop_minutes = auto_stop_minutes
        self._auto_archive_minutes = auto_archive_minutes
        self._auto_delete_minutes = auto_delete_minutes
        self._create_timeout_seconds = create_timeout_seconds
        self._cpu = cpu
        self._memory_gb = memory_gb
        self._disk_gb = disk_gb

    @property
    def name(self) -> str:
        return "daytona"

    # ── Conversation sandbox ──────────────────────────────────────────────

    async def get_or_create_for_conversation(
        self,
        conversation_id: str,
        sandbox_id: str | None,
        user_id: str,
    ) -> tuple[Any, str]:
        if sandbox_id:
            sandbox = await self._try_resume(sandbox_id, conversation_id, user_id)
            if sandbox is not None:
                return sandbox, sandbox.id

        sandbox = await asyncio.to_thread(
            self._create_sandbox, conversation_id, user_id
        )
        logger.info(
            f"Created Daytona sandbox {sandbox.id} for conversation {conversation_id}"
        )
        await asyncio.to_thread(self._ensure_dirs, sandbox)
        return sandbox, sandbox.id

    async def _try_resume(
        self, sandbox_id: str, conversation_id: str, user_id: str
    ) -> Sandbox | None:
        """Fetch and, if needed, restart an existing sandbox.

        Returns `None` when the sandbox is gone or unusable, which tells the
        caller to provision a replacement. Every failure here is recoverable —
        the conversation just gets a new (empty) box — so nothing raises.
        """
        try:
            sandbox = await asyncio.to_thread(self._client.get, sandbox_id)
        except Exception as e:
            logger.info(
                f"Daytona sandbox {sandbox_id} unavailable for conversation "
                f"{conversation_id} ({e}); provisioning a new one"
            )
            return None

        if not _labelled_for(sandbox, conversation_id, user_id):
            logger.warning(
                f"Daytona sandbox {sandbox_id} is not labelled for conversation "
                f"{conversation_id}; refusing to reuse it and provisioning a new one"
            )
            return None

        state = _state_value(sandbox)
        if state in _RUNNING_STATES:
            logger.info(
                f"Reusing running Daytona sandbox {sandbox_id} "
                f"for conversation {conversation_id}"
            )
            return sandbox

        if state in _RESUMABLE_STATES:
            try:
                await asyncio.to_thread(sandbox.start, self._create_timeout_seconds)
                logger.info(
                    f"Resumed Daytona sandbox {sandbox_id} (was {state}) "
                    f"for conversation {conversation_id}"
                )
                # The filesystem persisted, but a snapshot upgrade or a manual
                # cleanup could have removed the well-known dirs.
                await asyncio.to_thread(self._ensure_dirs, sandbox)
                return sandbox
            except Exception as e:
                logger.warning(
                    f"Failed to resume Daytona sandbox {sandbox_id} "
                    f"(state={state}): {e}; provisioning a new one"
                )
                return None

        logger.info(
            f"Daytona sandbox {sandbox_id} is in terminal state {state}; "
            f"provisioning a new one for conversation {conversation_id}"
        )
        return None

    def _create_sandbox(self, conversation_id: str, user_id: str) -> Sandbox:
        """Create a sandbox from the configured snapshot (or image)."""
        # Labels are the only way to trace a stray sandbox in the Daytona
        # dashboard back to a conversation.
        labels = {LABEL_CONVERSATION: conversation_id, LABEL_USER: user_id}
        common: dict[str, Any] = {
            "labels": labels,
            "auto_stop_interval": self._auto_stop_minutes,
            "auto_archive_interval": self._auto_archive_minutes,
            "auto_delete_interval": self._auto_delete_minutes,
        }

        if self._snapshot:
            params: Any = CreateSandboxFromSnapshotParams(
                snapshot=self._snapshot, **common
            )
        elif self._image:
            resources = None
            if self._cpu or self._memory_gb or self._disk_gb:
                resources = Resources(
                    cpu=self._cpu,
                    memory=self._memory_gb,
                    disk=self._disk_gb,
                )
            params = CreateSandboxFromImageParams(
                image=self._image, resources=resources, **common
            )
        else:
            # Daytona's default snapshot. Fine for smoke tests, but it lacks
            # the charting/PDF toolchain the agent skills expect.
            logger.warning(
                "Neither DAYTONA_SNAPSHOT nor DAYTONA_IMAGE is set; falling "
                "back to Daytona's default snapshot. Agent skills that need "
                "a charting/PDF toolchain (WeasyPrint, matplotlib, poppler) will "
                "fail in this sandbox."
            )
            params = CreateSandboxFromSnapshotParams(**common)

        return self._client.create(params, timeout=self._create_timeout_seconds)

    def _ensure_dirs(self, sandbox: Sandbox) -> None:
        """Create the directories the agent stack writes to.

        Best-effort: a failure here surfaces later as an upload error with a
        clearer message than a bare permission denial, and some snapshots
        already ship the dirs.
        """
        quoted = " ".join(_REQUIRED_DIRS)
        # Try unprivileged first; fall back to sudo and hand ownership back to
        # the sandbox user so subsequent SDK writes (which are unprivileged)
        # still work.
        script = (
            f"mkdir -p {quoted} 2>/dev/null || "
            f"(sudo mkdir -p {quoted} && sudo chown -R $(id -u):$(id -g) {quoted})"
        )
        try:
            result = sandbox.process.exec(script, timeout=60)
        except Exception as e:
            logger.warning(
                f"Could not prepare sandbox directories on {sandbox.id}: {e}"
            )
            return
        exit_code = getattr(result, "exit_code", None)
        if exit_code not in (0, None):
            logger.warning(
                f"Preparing sandbox directories on {sandbox.id} exited "
                f"{exit_code}: {getattr(result, 'result', '')[:200]}"
            )

    # ── Cleanup ───────────────────────────────────────────────────────────

    async def kill_sandbox(self, sandbox_id: str, conversation_id: str | None = None) -> None:
        """Delete a sandbox. Already-gone is success; a sandbox labelled for a
        different conversation is left alone."""
        try:
            sandbox = await asyncio.to_thread(self._client.get, sandbox_id)
        except Exception as e:
            logger.info(
                f"Daytona sandbox {sandbox_id} already gone server-side "
                f"({e}); nothing to delete"
            )
            return
        if conversation_id is not None and _labels(sandbox).get(LABEL_CONVERSATION) != conversation_id:
            logger.warning(
                f"Not deleting Daytona sandbox {sandbox_id}: it is not labelled "
                f"for conversation {conversation_id}"
            )
            return
        try:
            await asyncio.to_thread(sandbox.delete)
            logger.info(f"Deleted Daytona sandbox {sandbox_id}")
        except Exception as e:
            logger.warning(f"Failed to delete Daytona sandbox {sandbox_id}: {e}")

    # ── Backend ───────────────────────────────────────────────────────────

    def create_backend(self, sandbox: Any, sandbox_id: str) -> BaseSandbox:
        return PlatformDaytonaSandbox(sandbox=sandbox, sandbox_id=sandbox_id)


def _state_value(sandbox: Sandbox) -> str:
    """Normalise `sandbox.state` to its string value.

    The SDK types it as an enum but returns a bare string for states minted
    server-side that the pinned client doesn't know about yet.
    """
    state = getattr(sandbox, "state", None)
    if state is None:
        return "unknown"
    return getattr(state, "value", state)


def _labels(sandbox: Sandbox) -> dict[str, str]:
    labels = getattr(sandbox, "labels", None)
    return labels if isinstance(labels, dict) else {}


def _labelled_for(sandbox: Sandbox, conversation_id: str, user_id: str) -> bool:
    labels = _labels(sandbox)
    return labels.get(LABEL_CONVERSATION) == conversation_id and labels.get(LABEL_USER) == user_id
