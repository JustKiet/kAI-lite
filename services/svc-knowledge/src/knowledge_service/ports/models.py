from abc import ABC, abstractmethod
from collections.abc import Sequence
from typing import Literal

EmbeddingInput = Literal["document", "query"]


class EmbedderPort(ABC):
    @abstractmethod
    async def embed(self, texts: Sequence[str], input_type: EmbeddingInput = "document") -> list[list[float]]:
        """One vector per text, EMBEDDING_DIM long, in order. `input_type` says
        whether the texts are stored passages or a search query (Voyage and
        Cohere embed the two differently; others ignore it)."""


class SummarizerPort(ABC):
    @abstractmethod
    async def summarize(self, title: str, text: str) -> str: ...


class ExtractorPort(ABC):
    @abstractmethod
    def extract(self, data: bytes, filename: str, content_type: str | None):
        """Synchronous and CPU-bound — the pipeline runs it in a thread.
        Returns ExtractedDocument; raises ValueError for unreadable input."""
