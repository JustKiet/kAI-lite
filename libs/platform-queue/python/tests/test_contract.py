"""Offline wire contracts shared with queue.go and rabbit.go."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import aio_pika
import pytest

from kai_queue import create_broker
from kai_queue.jetstream import JetStreamBroker, JetStreamDelivery
from kai_queue.rabbitmq import RabbitBroker, RabbitDelivery

QUEUE = "checkpoint_queue"
BODY = b'{"seq":4}'
ID = "run:4"
HEADERS = {"Kai-Source-Stream": QUEUE, "Kai-Failure-Reason": "invalid"}


@pytest.mark.parametrize("provider", ["", " NATS "])
def test_default_provider(provider):
    settings = SimpleNamespace(
        QUEUE_PROVIDER=provider,
        NATS_URL="nats://localhost",
        NATS_USER="",
        NATS_PASSWORD="",
    )
    assert isinstance(create_broker(settings, "worker"), JetStreamBroker)


def test_provider_selection():
    settings = SimpleNamespace(
        QUEUE_PROVIDER=" RabbitMQ ", RABBITMQ_URL="amqp://localhost/kai"
    )
    assert isinstance(create_broker(settings, "worker"), RabbitBroker)
    settings.RABBITMQ_URL = ""
    with pytest.raises(ValueError, match="RABBITMQ_URL"):
        create_broker(settings, "worker")
    settings.QUEUE_PROVIDER = "unknown"
    with pytest.raises(ValueError, match="QUEUE_PROVIDER"):
        create_broker(settings, "worker")


@pytest.fixture
def rabbit(monkeypatch):
    broker = RabbitBroker("amqp://localhost/kai")
    channel = MagicMock()
    channel.declare_queue = AsyncMock()
    channel.default_exchange.publish = AsyncMock(
        return_value=aio_pika.abc.aiormq.spec.Basic.Ack()
    )
    connection = MagicMock()
    connection.channel.return_value.__aenter__.return_value = channel
    monkeypatch.setattr(broker, "_connect", AsyncMock(return_value=connection))
    return broker, connection, channel


@pytest.mark.asyncio
async def test_rabbit_wire(rabbit):
    broker, connection, channel = rabbit
    await broker.publish(QUEUE, BODY, ID)
    connection.channel.assert_called_once_with(
        publisher_confirms=True, on_return_raises=True
    )
    channel.declare_queue.assert_awaited_once_with(QUEUE, durable=True)
    publish = channel.default_exchange.publish
    message = publish.await_args.args[0]
    publish.assert_awaited_once_with(message, routing_key=QUEUE, mandatory=True)
    assert message.body == BODY and message.message_id == ID
    assert message.delivery_mode == aio_pika.DeliveryMode.PERSISTENT
    assert message.content_type == "application/json"


@pytest.mark.asyncio
async def test_rabbit_dead_letter_requires_confirmation(rabbit, monkeypatch):
    broker, _, channel = rabbit
    msg = SimpleNamespace(
        body=BODY, message_id=ID, redelivered=False, ack=AsyncMock(), reject=AsyncMock()
    )
    delivery = RabbitDelivery(broker, QUEUE, msg)
    assert delivery.attempt == 1
    monkeypatch.setattr("kai_queue.rabbitmq.RETRY_DELAY", 0)
    await delivery.retry()
    msg.reject.assert_awaited_once_with(requeue=True)
    msg.redelivered = True
    assert delivery.attempt == 2
    publish = channel.default_exchange.publish
    publish.return_value = None
    with pytest.raises(RuntimeError, match="confirm"):
        await delivery.reject("invalid")
    msg.ack.assert_not_awaited()
    publish.return_value = aio_pika.abc.aiormq.spec.Basic.Ack()
    await delivery.reject("invalid")
    dead = publish.await_args.args[0]
    publish.assert_awaited_with(dead, routing_key="kai_dead", mandatory=True)
    assert dead.body == BODY and dead.message_id == ID and dead.headers == HEADERS
    msg.ack.assert_awaited_once()


@pytest.mark.asyncio
async def test_jetstream_wire_and_settlement(monkeypatch):
    broker = JetStreamBroker("nats://localhost", "", "", "worker")
    js = AsyncMock()
    monkeypatch.setattr(broker, "_jetstream", AsyncMock(return_value=js))
    await broker.publish(QUEUE, BODY, ID)
    js.publish.assert_awaited_once_with(
        "kai.work.checkpoint_queue",
        BODY,
        stream=QUEUE,
        headers={"Content-Type": "application/json", "Nats-Msg-Id": ID},
    )
    meta = SimpleNamespace(
        stream=QUEUE, sequence=SimpleNamespace(stream=7), num_delivered=2
    )
    msg = SimpleNamespace(
        metadata=meta, data=BODY, nak=AsyncMock(), ack_sync=AsyncMock()
    )
    delivery = JetStreamDelivery(broker, QUEUE, msg)
    assert delivery.attempt == 2
    await delivery.retry()
    msg.nak.assert_awaited_once_with(delay=3)
    js.publish.side_effect = TimeoutError
    with pytest.raises(TimeoutError):
        await delivery.reject("invalid")
    msg.ack_sync.assert_not_awaited()
    js.publish.side_effect = None
    await delivery.reject("invalid")
    js.publish.assert_awaited_with(
        "kai.dead.checkpoint_queue",
        BODY,
        stream="kai_dead",
        headers={
            **HEADERS,
            "Content-Type": "application/json",
            "Kai-Source-Sequence": "7",
            "Nats-Msg-Id": "checkpoint_queue:7",
        },
    )
    msg.ack_sync.assert_awaited_once()


@pytest.mark.asyncio
async def test_rabbit_consumption_uses_manual_ack_and_bounded_prefetch(rabbit):
    broker, connection, channel = rabbit
    connection.channel = AsyncMock(return_value=channel)
    channel.set_qos = AsyncMock()
    queue = MagicMock()
    channel.declare_queue.return_value = queue
    queue.iterator.return_value.__aenter__.side_effect = asyncio.CancelledError
    with pytest.raises(asyncio.CancelledError):
        await broker.consume(QUEUE, 2, AsyncMock(), set())
    channel.set_qos.assert_awaited_once_with(prefetch_count=2)
    channel.declare_queue.assert_any_await(QUEUE, durable=True)
    channel.declare_queue.assert_any_await("kai_dead", durable=True)
    queue.iterator.assert_called_once_with(no_ack=False)


@pytest.mark.asyncio
async def test_jetstream_binds_go_durable(monkeypatch):
    broker = JetStreamBroker("nats://localhost", "", "", "worker")
    js = AsyncMock()
    monkeypatch.setattr(broker, "_jetstream", AsyncMock(return_value=js))
    js.pull_subscribe_bind.side_effect = asyncio.CancelledError
    with pytest.raises(asyncio.CancelledError):
        await broker.consume(QUEUE, 1, AsyncMock(), set())
    js.pull_subscribe_bind.assert_awaited_once_with(consumer="work", stream=QUEUE)
