from abc import ABC, abstractmethod


class ConversationSandboxPort(ABC):
    """The conversation → sandbox binding, kept by conversation-service."""

    @abstractmethod
    async def get(self, conversation_id: str, user_id: str) -> str | None: ...

    @abstractmethod
    async def set(self, conversation_id: str, user_id: str, sandbox_id: str | None) -> None: ...
