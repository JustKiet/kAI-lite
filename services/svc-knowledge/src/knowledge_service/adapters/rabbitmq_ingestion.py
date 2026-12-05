"""`ingestion_queue`: confirm publishes a job id, the consumer runs the pipeline.

The message carries only the job id; everything else is read from the job
row, so a redelivered or replayed message cannot smuggle in different scope
or ownership. Each job runs in its own DB session. A job the pipeline marks
FAILED is dead-lettered (inspectable in `ingestion_queue.dead`) rather than
retried forever; an unexpected crash is requeued once.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractRobustChannel, AbstractRobustConnection

from knowledge_service.config import settings as st
from knowledge_service.ports.queue import IngestionQueuePort
from knowledge_service.utils.queue import connect, ensure_topology, get_queue

logger = logging.getLogger(__name__)


class RabbitMQIngestionQueue(IngestionQueuePort):
    def __init__(self) -> None:
        self._connection: AbstractRobustConnection | None = None
        self._channel: AbstractRobustChannel | None = None
        self._lock = asyncio.Lock()

    async def _ensure(self) -> AbstractRobustChannel:
        async with self._lock:
            if self._channel is None or self._channel.is_closed:
                if self._connection is None or self._connection.is_closed:
                    self._connection = await connect()
                    await ensure_topology(self._connection, st.INGESTION_QUEUE)
                self._channel = await self._connection.channel()  # type: ignore[assignment]
            return self._channel  # type: ignore[return-value]

    async def publish(self, job_id: str) -> None:
        channel = await self._ensure()
        await channel.default_exchange.publish(
            aio_pika.Message(
                json.dumps({"job_id": job_id}).encode(),
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                content_type="application/json",
            ),
            routing_key=st.INGESTION_QUEUE,
        )

    async def close(self) -> None:
        if self._connection is not None and not self._connection.is_closed:
            await self._connection.close()


# The pipeline entry point: returns True when the job ended COMPLETED.
ProcessJob = Callable[[str], Awaitable[bool]]


class IngestionConsumer:
    def __init__(self, process: ProcessJob) -> None:
        self._process = process
        self._connection: AbstractRobustConnection | None = None

    async def run(self) -> None:
        self._connection = await connect()
        await ensure_topology(self._connection, st.INGESTION_QUEUE)
        channel = await self._connection.channel()
        await channel.set_qos(prefetch_count=max(1, st.INGESTION_PREFETCH))
        queue = await get_queue(channel, st.INGESTION_QUEUE)
        logger.info("Consuming ingestion jobs from %r", st.INGESTION_QUEUE)
        async with queue.iterator() as iterator:
            async for message in iterator:
                # Prefetch bounds concurrency; each job runs as its own task.
                asyncio.create_task(self.handle(message))

    async def handle(self, message: AbstractIncomingMessage) -> None:
        try:
            job_id = str(json.loads(message.body)["job_id"])
        except (ValueError, KeyError, TypeError):
            logger.warning("Dead-lettering an unreadable ingestion message")
            await message.nack(requeue=False)
            return
        try:
            completed = await self._process(job_id)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("Ingestion crashed for job %s", job_id)
            # Requeue a first crash (likely transient: DB, broker); a second
            # delivery that crashes again is dead-lettered.
            await message.nack(requeue=not message.redelivered)
            return
        if completed:
            await message.ack()
        else:
            await message.nack(requeue=False)  # FAILED → ingestion_queue.dead

    async def close(self) -> None:
        if self._connection is not None and not self._connection.is_closed:
            await self._connection.close()
