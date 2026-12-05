from abc import ABC, abstractmethod

from agent_worker.types import CheckpointEnvelope


class CheckpointPublisherPort(ABC):
    """Outbound port for persisting checkpoints via a durable queue (RabbitMQ)."""

    @abstractmethod
    async def publish(self, envelope: CheckpointEnvelope) -> None:
        """Publish a checkpoint envelope for the conversation service to persist."""
        ...

    async def close(self) -> None:
        """Release any underlying connection. Override if needed."""
        return None
