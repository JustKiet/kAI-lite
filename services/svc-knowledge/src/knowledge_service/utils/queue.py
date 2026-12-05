"""aio-pika topology helpers for the ingestion queue.

Mirrors `agent_worker/utils/queue.py` (quorum queue + dead-letter exchange) —
this service is both producer and consumer of `ingestion_queue`, but the
arguments MUST stay identical wherever it is declared.

Declaring happens once at startup (`ensure_topology`); the consumer then only
looks the queue up (`get_queue`), because a rejected declare closes the channel
it ran on and would take the consumer down with it.
"""

import logging

import aio_pika
from aio_pika.abc import AbstractQueue, AbstractRobustChannel, AbstractRobustConnection
from aio_pika.exceptions import ChannelPreconditionFailed

from knowledge_service.config import settings as st

logger = logging.getLogger(__name__)

DLX_NAME = "llm_dlx"
DLQ_SUFFIX = ".dead"

QUORUM_ARGS: dict[str, str] = {"x-queue-type": "quorum"}


def queue_arguments(name: str) -> dict[str, str]:
    """Quorum-queue arguments plus dead-letter routing for `name`."""
    return {
        "x-queue-type": "quorum",
        "x-dead-letter-exchange": DLX_NAME,
        "x-dead-letter-routing-key": f"{name}{DLQ_SUFFIX}",
    }


async def connect() -> AbstractRobustConnection:
    return await aio_pika.connect_robust(
        host=st.QUEUE_HOST,
        port=st.QUEUE_PORT,
        login=st.QUEUE_USER,
        password=st.QUEUE_PASSWORD,
    )


async def ensure_topology(
    connection: AbstractRobustConnection, *names: str
) -> None:
    """Declare the dead-letter exchange plus each named queue and its DLQ.

    Tolerates a queue that predates dead-lettering (logs how to migrate) so an
    existing deployment keeps working instead of failing to boot.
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
