import asyncio
import logging

import aio_pika
from aio_pika.abc import AbstractRobustChannel, AbstractRobustConnection

from agent_worker.config import settings as st
from agent_worker.ports.checkpoint import CheckpointPublisherPort
from agent_worker.types import CheckpointEnvelope
from agent_worker.utils.queue import connect, ensure_topology

logger = logging.getLogger(__name__)


class RabbitMQCheckpointPublisher(CheckpointPublisherPort):
    """Publishes checkpoint envelopes to a durable RabbitMQ queue.

    The conversation microservice consumes this queue and persists each event
    as a checkpoint.

    A channel is not a safe unit of concurrency: interleaving publishes from many
    runs on one channel is what corrupts frames / confuses confirms. Now that the
    worker runs `WORKER_CONCURRENCY` inferences at once, this keeps a small pool
    and lends one channel at a time to each publisher.
    """

    def __init__(self, pool_size: int | None = None) -> None:
        self._connection: AbstractRobustConnection | None = None
        self._channels: list[AbstractRobustChannel] = []
        self._available: asyncio.LifoQueue[AbstractRobustChannel] = asyncio.LifoQueue()
        self._size = max(1, pool_size or st.WORKER_CONCURRENCY)
        self._init_lock = asyncio.Lock()
        self._ready = False

    async def _ensure_pool(self) -> None:
        if self._ready:
            return
        async with self._init_lock:
            if self._ready:
                return
            self._connection = await connect()
            # Idempotent; the queue must exist before we publish to the default
            # exchange, or messages are silently unroutable.
            await ensure_topology(self._connection, st.CHECKPOINT_QUEUE)
            for _ in range(self._size):
                channel: AbstractRobustChannel = await self._connection.channel()  # type: ignore[assignment]
                self._channels.append(channel)
                self._available.put_nowait(channel)
            self._ready = True
            logger.info(
                "Checkpoint publisher ready (%d channel(s) → %r)",
                self._size,
                st.CHECKPOINT_QUEUE,
            )

    async def publish(self, envelope: CheckpointEnvelope) -> None:
        await self._ensure_pool()
        channel = await self._available.get()
        try:
            message = aio_pika.Message(
                body=envelope.model_dump_json().encode("utf-8"),
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                content_type="application/json",
            )
            await channel.default_exchange.publish(
                message, routing_key=st.CHECKPOINT_QUEUE
            )
        finally:
            self._available.put_nowait(channel)

    async def close(self) -> None:
        self._ready = False
        self._channels.clear()
        while not self._available.empty():
            self._available.get_nowait()
        if self._connection is not None:
            await self._connection.close()
            self._connection = None
