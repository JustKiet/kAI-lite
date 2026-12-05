from abc import ABC, abstractmethod

from agent_worker.types import ModelSpec


class ModelCatalogPort(ABC):
    """What a model accepts (tools, temperature, reasoning effort)."""

    @abstractmethod
    async def get(self, model_id: str, user_id: str) -> ModelSpec | None:
        """The catalog entry, or None when unknown or the catalog is unreachable."""
