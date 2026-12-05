from abc import ABC, abstractmethod


class IngestionQueuePort(ABC):
    @abstractmethod
    async def publish(self, job_id: str) -> None: ...

    async def close(self) -> None:  # noqa: B027 — optional hook
        return None
