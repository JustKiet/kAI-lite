from abc import ABC, abstractmethod

from agent_worker.types import LLMEvent


class EventPublisherPort(ABC):
    """Outbound port for streaming LLM events to subscribers (Redis Pub/Sub)."""

    @abstractmethod
    async def publish(self, channel: str, event: LLMEvent) -> None:
        """Publish a single event to the given channel."""
        ...

    async def finalize(self, channel: str) -> None:
        """Called once after a run's terminal event.

        Stream-backed implementations use it to set a TTL on the per-run key.
        No-op for transports with nothing to clean up (e.g. Pub/Sub).
        """
        return None

    async def close(self) -> None:
        """Release any underlying connection. Override if needed."""
        return None
