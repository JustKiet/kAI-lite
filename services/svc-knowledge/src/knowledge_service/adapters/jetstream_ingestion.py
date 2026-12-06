import asyncio
from collections.abc import Awaitable, Callable
import json
import logging

from kai_queue import Broker, Delivery

from knowledge_service.config import settings as st
from knowledge_service.ports.queue import IngestionQueuePort

logger = logging.getLogger(__name__)

ProcessJob = Callable[[str], Awaitable[bool]]


class JetStreamIngestionQueue(IngestionQueuePort):
    def __init__(self, broker: Broker) -> None:
        self._broker = broker

    async def publish(self, job_id: str) -> None:
        body = json.dumps({"job_id": job_id}).encode()
        await self._broker.publish(st.INGESTION_QUEUE, body, job_id)


class IngestionConsumer:
    def __init__(self, process: ProcessJob, broker: Broker | None = None) -> None:
        self._process = process
        self._broker = broker
        self._tasks: set[asyncio.Task[None]] = set()

    async def run(self) -> None:
        if self._broker is None:
            raise RuntimeError("JetStream broker is required")
        await self._broker.consume(st.INGESTION_QUEUE, st.INGESTION_PREFETCH, self.handle, self._tasks)

    async def handle(self, message: Delivery) -> None:
        try:
            job_id = json.loads(message.body)["job_id"]
            if not isinstance(job_id, str) or not job_id:
                raise ValueError("job_id must be a nonempty string")
        except (ValueError, KeyError, TypeError):
            logger.warning("Dead-lettering an unreadable ingestion message")
            await message.reject("unreadable_ingestion_job")
            return
        try:
            completed = await self._process(job_id)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Ingestion crashed for job %s", job_id)
            if message.attempt == 1:
                await message.retry()
            else:
                await message.reject("ingestion_retries_exhausted")
            return
        if completed:
            await message.ack()
        else:
            await message.reject("ingestion_failed")

    async def close(self) -> None:
        tasks = tuple(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
