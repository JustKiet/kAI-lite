from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass(frozen=True)
class KnowledgeDocument:
    id: str
    title: str
    status: str | None = None
    updated_at: str | None = None


class KnowledgeError(Exception):
    """knowledge-service could not answer."""


class DocumentNotFound(KnowledgeError):
    """Absent, or not visible to the run's user."""


class KnowledgePort(ABC):
    """knowledge-service, called as the run's user."""

    @abstractmethod
    async def summary(self, document_id: str, user_id: str) -> tuple[str, str | None]:
        """(title, summary or None)."""

    @abstractmethod
    async def pages(self, document_id: str, start: int, end: int, user_id: str) -> list[tuple[int, str]]: ...

    @abstractmethod
    async def find_by_title(self, title: str, user_id: str) -> KnowledgeDocument | None: ...

    @abstractmethod
    async def conversation_documents(self, conversation_id: str, user_id: str) -> list[KnowledgeDocument]: ...

    @abstractmethod
    async def download(self, document_id: str, user_id: str) -> bytes: ...
