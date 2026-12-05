"""Shared aio-pika helpers: connection, topology, and passive queue lookup.

Every service that touches these queues declares the SAME topology at startup
(`ensure_topology`) and then only ever *looks up* queues in the hot path
(`get_queue`). That split matters: RabbitMQ rejects a redeclare whose arguments
differ from the existing queue with PRECONDITION_FAILED, and a failed declare
closes the channel — so doing it inside a consumer's setup is fragile.

The Go services declare the same topology in `libs/platform-queue/queue.go`.

## Dead-lettering

Messages rejected with `requeue=false` (unparseable payloads) used to vanish
silently. They now route to `<queue>.dead` via the `llm_dlx` exchange.

Adding those arguments changes the declaration, so a queue created by an earlier
version cannot be redeclared. `ensure_topology` detects that case, logs how to
fix it, and carries on using the existing queue — a pre-existing deployment keeps
working (without dead-lettering) instead of failing to boot. To enable it, delete
the old queues while no service is running:

    docker compose exec rabbitmq rabbitmqctl delete_queue llm_queue
    docker compose exec rabbitmq rabbitmqctl delete_queue checkpoint_queue
"""

import logging

import aio_pika
from aio_pika.abc import AbstractQueue, AbstractRobustChannel, AbstractRobustConnection
from aio_pika.exceptions import ChannelPreconditionFailed

from agent_worker.config import settings as st

logger = logging.getLogger(__name__)

DLX_NAME = "llm_dlx"
DLQ_SUFFIX = ".dead"

# Kept for reference/back-compat: the arguments a queue predating dead-lettering
# was created with.
QUORUM_ARGS: dict[str, str] = {"x-queue-type": "quorum"}


def queue_arguments(name: str) -> dict[str, str]:
    """Quorum-queue arguments plus dead-letter routing for `name`."""
    return {
        "x-queue-type": "quorum",
        "x-dead-letter-exchange": DLX_NAME,
        "x-dead-letter-routing-key": f"{name}{DLQ_SUFFIX}",
    }


async def connect() -> AbstractRobustConnection:
    """Open a robust (auto-reconnecting) connection to RabbitMQ."""
    if st.WORKER_AMQP_URL:
        return await aio_pika.connect_robust(st.WORKER_AMQP_URL)
    return await aio_pika.connect_robust(
        host=st.QUEUE_HOST,
        port=st.QUEUE_PORT,
        login=st.QUEUE_USER,
        password=st.QUEUE_PASSWORD,
        virtualhost=st.QUEUE_VHOST,
    )


async def ensure_topology(
    connection: AbstractRobustConnection, *names: str
) -> None:
    """Declare the dead-letter exchange plus each named queue and its DLQ.

    Idempotent, and safe to call from every service at startup. Each queue gets
    its own channel because a rejected declare closes the channel it ran on.
    """
    for name in names:
        channel: AbstractRobustChannel = await connection.channel()  # type: ignore[assignment]
        try:
            exchange = await channel.declare_exchange(
                DLX_NAME, aio_pika.ExchangeType.DIRECT, durable=True
            )
            dead_letter_name = f"{name}{DLQ_SUFFIX}"
            dead_letter = await channel.declare_queue(
                dead_letter_name, durable=True, arguments=QUORUM_ARGS
            )
            await dead_letter.bind(exchange, routing_key=dead_letter_name)
            await channel.declare_queue(
                name, durable=True, arguments=queue_arguments(name)
            )
        except ChannelPreconditionFailed:
            logger.warning(
                "Queue %r already exists with different arguments, so "
                "dead-lettering is NOT active for it. Delete it while all "
                "services are stopped to enable it: "
                "`rabbitmqctl delete_queue %s`",
                name,
                name,
            )
        finally:
            if not channel.is_closed:
                await channel.close()


async def get_queue(
    channel: AbstractRobustChannel, name: str
) -> AbstractQueue:
    """Look up a queue without declaring it (`ensure_topology` owns declaring)."""
    return await channel.get_queue(name, ensure=False)
