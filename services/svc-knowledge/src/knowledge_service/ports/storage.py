from abc import ABC, abstractmethod
from typing import Optional


class ObjectStoragePort(ABC):
    """Uploaded originals. Bytes move by presigned URL; the service only signs,
    checks, reads (for extraction) and deletes."""

    @abstractmethod
    def presigned_put(self, key: str, content_type: Optional[str]) -> str: ...

    @abstractmethod
    def presigned_get(self, key: str, filename: str, *, for_service: bool = False) -> str: ...

    @abstractmethod
    async def size(self, key: str) -> Optional[int]:
        """Stored object size, or None when nothing was uploaded."""

    @abstractmethod
    async def read(self, key: str) -> bytes: ...

    @abstractmethod
    async def delete(self, key: str) -> None: ...
