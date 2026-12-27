"""Work queue contracts shared by the worker and knowledge service."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Protocol


class Delivery(Protocol):
    @property
    def body(self) -> bytes: ...

    @property
    def attempt(self) -> int:
        """One for new work, at least two for redelivery."""
        ...

    async def ack(self) -> None: ...
    async def retry(self) -> None: ...
    async def reject(self, reason: str) -> None: ...


Handler = Callable[[Delivery], Awaitable[None]]


class Broker(Protocol):
    async def publish(self, queue: str, body: bytes, id: str) -> None: ...
    async def consume(
        self,
        queue: str,
        concurrency: int,
        handle: Handler,
        tasks: set[asyncio.Task[None]],
    ) -> None: ...
    async def close(self) -> None: ...


class QueueSettings(Protocol):
    QUEUE_PROVIDER: str
    RABBITMQ_URL: str
    NATS_URL: str
    NATS_USER: str
    NATS_PASSWORD: str


def create_broker(
    settings: QueueSettings,
    role: str,
    *,
    nats_user: str | None = None,
    nats_password: str | None = None,
) -> Broker:
    provider = settings.QUEUE_PROVIDER.strip().lower()
    if provider in ("", "nats"):
        from .jetstream import JetStreamBroker

        return JetStreamBroker(
            settings.NATS_URL,
            settings.NATS_USER if nats_user is None else nats_user,
            settings.NATS_PASSWORD if nats_password is None else nats_password,
            role,
        )
    if provider == "rabbitmq":
        from .rabbitmq import RabbitBroker

        return RabbitBroker(settings.RABBITMQ_URL)
    raise ValueError("QUEUE_PROVIDER must be nats or rabbitmq")
