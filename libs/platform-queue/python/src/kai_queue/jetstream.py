"""Shared JetStream transport for the kAI Python services."""

import asyncio
from collections.abc import Awaitable, Callable
import logging

from . import Delivery

from nats.aio.client import Client
from nats.aio.msg import Msg
from nats.errors import Error, TimeoutError
from nats.js.client import JetStreamContext

logger = logging.getLogger(__name__)

ACK_INTERVAL = 15  # Smaller than the 60-second AckWait in platform-queue.
REQUEST_TIMEOUT = 5
RECONNECT_DELAY = 2
RETRY_DELAY = 3


class JetStreamDelivery:
    def __init__(self, broker: "JetStreamBroker", queue: str, message: Msg) -> None:
        self._broker = broker
        self._queue = queue
        self._message = message

    @property
    def body(self) -> bytes:
        return self._message.data

    @property
    def attempt(self) -> int:
        return self._message.metadata.num_delivered

    async def ack(self) -> None:
        await self._message.ack_sync(timeout=REQUEST_TIMEOUT)

    async def retry(self) -> None:
        await self._message.nak(delay=RETRY_DELAY)

    async def reject(self, reason: str) -> None:
        meta = self._message.metadata
        await self._broker.dead_letter(
            self._queue, meta.stream, meta.sequence.stream, self.body, reason
        )
        await self.ack()

    async def keep_alive(self) -> None:
        while True:
            await asyncio.sleep(ACK_INTERVAL)
            try:
                await self._message.in_progress()
            except Error:
                logger.warning(
                    "Could not renew %s delivery", self._queue, exc_info=True
                )


class JetStreamBroker:
    def __init__(
        self,
        url: str,
        user: str,
        password: str,
        role: str,
        dead_stream: str = "kai_dead",
    ) -> None:
        self._servers = [server.strip() for server in url.split(",")]
        self._user = user or None
        self._password = password or None
        self._role = role
        self._dead_stream = dead_stream
        self._connection: Client | None = None
        self._lock = asyncio.Lock()

    async def _jetstream(self) -> JetStreamContext:
        async with self._lock:
            if self._connection is None or self._connection.is_closed:
                connection = Client()
                try:
                    async with asyncio.timeout(REQUEST_TIMEOUT):
                        await connection.connect(
                            servers=self._servers,
                            user=self._user,
                            password=self._password,
                            name=f"kai-{self._role}",
                            inbox_prefix=f"_INBOX.kai.{self._role}",
                            connect_timeout=2,
                            reconnect_time_wait=1,
                            max_reconnect_attempts=-1,
                            pending_size=0,
                        )
                except BaseException:
                    await connection.close()
                    raise
                self._connection = connection
            return self._connection.jetstream(timeout=REQUEST_TIMEOUT)

    async def close(self) -> None:
        async with self._lock:
            if self._connection is not None:
                await self._connection.close()
                self._connection = None

    async def publish(self, queue: str, body: bytes, id: str) -> None:
        js = await self._jetstream()
        await js.publish(
            f"kai.work.{queue}",
            body,
            stream=queue,
            headers={"Content-Type": "application/json", "Nats-Msg-Id": id},
        )

    async def dead_letter(
        self, queue: str, stream: str, seq: int, body: bytes, reason: str
    ) -> None:
        js = await self._jetstream()
        await js.publish(
            f"kai.dead.{queue}",
            body,
            stream=self._dead_stream,
            headers={
                "Content-Type": "application/json",
                "Nats-Msg-Id": f"{stream}:{seq}",
                "Kai-Source-Stream": stream,
                "Kai-Source-Sequence": str(seq),
                "Kai-Failure-Reason": reason,
            },
        )

    async def consume(
        self,
        queue: str,
        concurrency: int,
        handle: Callable[[Delivery], Awaitable[None]],
        tasks: set[asyncio.Task[None]],
    ) -> None:
        slots = asyncio.Semaphore(max(1, concurrency))
        while True:
            subscription = None
            try:
                js = await self._jetstream()
                await js.consumer_info(queue, "work")
                subscription = await js.pull_subscribe_bind(
                    consumer="work", stream=queue
                )
                logger.info(
                    "Waiting for messages on %r (concurrency=%d)", queue, concurrency
                )
                while True:
                    await slots.acquire()
                    try:
                        [message] = await subscription.fetch(1, timeout=2)
                    except TimeoutError:
                        slots.release()
                        continue
                    except BaseException:
                        slots.release()
                        raise
                    task = asyncio.create_task(
                        self._process(
                            JetStreamDelivery(self, queue, message), handle, slots
                        )
                    )
                    tasks.add(task)
                    task.add_done_callback(tasks.discard)
            except (Error, OSError, asyncio.TimeoutError):
                logger.warning(
                    "JetStream consumer for %s disconnected, retrying",
                    queue,
                    exc_info=True,
                )
                await asyncio.sleep(RECONNECT_DELAY)
            finally:
                if subscription is not None:
                    try:
                        await subscription.unsubscribe()
                    except Error:
                        pass

    async def _process(
        self,
        delivery: JetStreamDelivery,
        handle: Callable[[Delivery], Awaitable[None]],
        slots: asyncio.Semaphore,
    ) -> None:
        heartbeat = asyncio.create_task(delivery.keep_alive())
        try:
            await handle(delivery)
        except Exception:
            logger.exception("JetStream message processing failed, retrying")
            try:
                await delivery.retry()
            except Error:
                logger.warning(
                    "Could not request redelivery. Waiting for the ack deadline",
                    exc_info=True,
                )
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)
            slots.release()
