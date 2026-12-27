"""RabbitMQ work queues compatible with platform-queue/rabbit.go."""

import asyncio
import logging
from urllib.parse import urlsplit

import aio_pika
from aio_pika.abc import AbstractChannel, AbstractConnection, AbstractIncomingMessage
from aio_pika.exceptions import CONNECTION_EXCEPTIONS

from . import Handler

logger = logging.getLogger(__name__)
DEAD_QUEUE = "kai_dead"
REQUEST_TIMEOUT = 5
RETRY_DELAY = 3


class RabbitDelivery:
    def __init__(
        self, broker: "RabbitBroker", queue: str, message: AbstractIncomingMessage
    ) -> None:
        self._broker = broker
        self._queue = queue
        self._message = message

    @property
    def body(self) -> bytes:
        return self._message.body

    @property
    def attempt(self) -> int:
        # AMQP guarantees a redelivery flag, not an exact retry count.
        return 2 if self._message.redelivered else 1

    async def ack(self) -> None:
        await self._message.ack()

    async def retry(self) -> None:
        await asyncio.sleep(RETRY_DELAY)
        await self._message.reject(requeue=True)

    async def reject(self, reason: str) -> None:
        await self._broker.send(
            DEAD_QUEUE,
            self.body,
            self._message.message_id,
            {"Kai-Source-Stream": self._queue, "Kai-Failure-Reason": reason},
        )
        await self.ack()


class RabbitBroker:
    def __init__(self, url: str) -> None:
        parsed = urlsplit(url)
        if parsed.scheme not in ("amqp", "amqps") or not parsed.hostname:
            raise ValueError("RABBITMQ_URL must be an amqp or amqps URL")
        self._url = url
        self._connection: AbstractConnection | None = None
        self._lock = asyncio.Lock()

    async def _connect(self) -> AbstractConnection:
        async with self._lock:
            if self._connection is None or self._connection.is_closed:
                self._connection = await aio_pika.connect(
                    self._url, timeout=REQUEST_TIMEOUT
                )
            return self._connection

    async def close(self) -> None:
        async with self._lock:
            if self._connection is not None:
                await self._connection.close()
                self._connection = None

    async def publish(self, queue: str, body: bytes, id: str) -> None:
        await self.send(queue, body, id, None)

    async def send(
        self,
        queue: str,
        body: bytes,
        message_id: str | None,
        headers: dict[str, str] | None,
    ) -> None:
        message = aio_pika.Message(
            body,
            message_id=message_id,
            headers=headers,
            content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
        )
        async with asyncio.timeout(REQUEST_TIMEOUT):
            connection = await self._connect()
            async with connection.channel(
                publisher_confirms=True, on_return_raises=True
            ) as channel:
                await channel.declare_queue(queue, durable=True)
                confirm = await channel.default_exchange.publish(
                    message, routing_key=queue, mandatory=True
                )
                if not isinstance(confirm, aio_pika.abc.aiormq.spec.Basic.Ack):
                    raise RuntimeError("RabbitMQ did not confirm publication")

    async def consume(
        self,
        queue: str,
        concurrency: int,
        handle: Handler,
        tasks: set[asyncio.Task[None]],
    ) -> None:
        limit = max(1, concurrency)
        slots = asyncio.Semaphore(limit)
        while True:
            channel = None
            try:
                connection = await self._connect()
                channel = await connection.channel()
                await channel.set_qos(prefetch_count=limit)
                work = await channel.declare_queue(queue, durable=True)
                await channel.declare_queue(DEAD_QUEUE, durable=True)
                async with work.iterator(no_ack=False) as messages:
                    async for message in messages:
                        await slots.acquire()
                        delivery = RabbitDelivery(self, queue, message)
                        task = asyncio.create_task(
                            self._process(delivery, handle, slots, channel)
                        )
                        tasks.add(task)
                        task.add_done_callback(tasks.discard)
            except asyncio.CancelledError:
                # Stop intake but keep the channel open for worker.close() to drain.
                # Broker.close() then requeues any remaining unacked deliveries.
                raise
            except CONNECTION_EXCEPTIONS:
                logger.warning("RabbitMQ consumer for %s disconnected, retrying", queue)
            if channel is not None and not channel.is_closed:
                await channel.close()
            await asyncio.sleep(2)

    async def _process(
        self,
        delivery: RabbitDelivery,
        handle: Handler,
        slots: asyncio.Semaphore,
        channel: AbstractChannel,
    ) -> None:
        try:
            await handle(delivery)
        except Exception:
            logger.exception("RabbitMQ message processing failed, retrying")
            try:
                await delivery.retry()
            except Exception:
                # No ack deadline on AMQP. Close to release stuck prefetch slots.
                if not channel.is_closed:
                    await channel.close()
        finally:
            slots.release()
