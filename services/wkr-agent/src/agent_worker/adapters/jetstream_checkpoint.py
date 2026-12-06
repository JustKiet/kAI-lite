"""Publish conversation checkpoints with a stable ID and wait for storage."""

from kai_queue import Broker

from agent_worker.config import settings as st
from agent_worker.ports.checkpoint import CheckpointDeliveryError, CheckpointPublisherPort
from agent_worker.types import CheckpointEnvelope


class JetStreamCheckpointPublisher(CheckpointPublisherPort):
    def __init__(self, broker: Broker) -> None:
        self._broker = broker

    async def publish(self, envelope: CheckpointEnvelope) -> None:
        try:
            await self._broker.publish(
                st.CHECKPOINT_QUEUE,
                envelope.model_dump_json().encode(),
                f"{envelope.run_id}:{envelope.seq}",
            )
        except Exception as exc:
            raise CheckpointDeliveryError("could not confirm checkpoint publish") from exc
