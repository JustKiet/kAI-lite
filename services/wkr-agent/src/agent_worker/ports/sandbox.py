"""Sandbox runtime behind the agent (ported from agensus `agents/sandbox/provider.py`).

A provider creates, resumes and destroys sandboxes and hands back a deepagents
`BaseSandbox` the agent drives. Everything that touches files
(`SkillSandboxLoader`, `display_media`, `WriteAutoSurfaceMiddleware`) is
written against `BaseSandbox` only.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any


class SandboxProvider(ABC):
    """Runtime-specific sandbox create/connect/destroy."""

    @property
    @abstractmethod
    def name(self) -> str:
        """Short provider identifier, used in logs."""

    @abstractmethod
    async def get_or_create_for_conversation(
        self,
        conversation_id: str,
        sandbox_id: str | None,
        user_id: str,
    ) -> tuple[Any, str]:
        """Return `(sandbox, sandbox_id)` for a conversation.

        With `sandbox_id`, reconnect to that sandbox (resuming it if stopped) —
        but only if it was created for this conversation and user. Otherwise,
        or when reconnecting fails, provision a fresh one. Must return a
        usable sandbox or raise.
        """

    @abstractmethod
    async def kill_sandbox(self, sandbox_id: str, conversation_id: str | None = None) -> None:
        """Destroy a sandbox. "Already gone" is success. With `conversation_id`,
        refuse to touch a sandbox labelled for a different conversation."""

    @abstractmethod
    def create_backend(self, sandbox: Any, sandbox_id: str) -> Any:
        """Wrap a runtime sandbox handle in the deepagents backend."""


class DisabledSandboxProvider(SandboxProvider):
    """Used when sandboxing is off; costs nothing to build, refuses to provision."""

    @property
    def name(self) -> str:
        return "disabled"

    async def get_or_create_for_conversation(
        self, conversation_id: str, sandbox_id: str | None, user_id: str
    ) -> tuple[Any, str]:
        raise RuntimeError("Sandboxing is disabled; no sandbox can be provisioned.")

    async def kill_sandbox(self, sandbox_id: str, conversation_id: str | None = None) -> None:
        return None

    def create_backend(self, sandbox: Any, sandbox_id: str) -> Any:
        raise RuntimeError("Sandboxing is disabled; no sandbox backend is available.")
