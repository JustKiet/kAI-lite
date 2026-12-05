"""Destroy the sandboxes of deleted conversations.

conversation-service publishes `{conversation_id, sandbox_id, user_id}` to
`SANDBOX_CLEANUP_QUEUE` when a conversation is deleted; it holds no sandbox
credentials, this worker does. The provider refuses to delete a sandbox not
labelled for that conversation, so a malformed or replayed message cannot
destroy someone else's box. A failed delete is dead-lettered once; the
sandbox runtime's own idle deletion is the backstop.
"""

from __future__ import annotations

import asyncio
import json
import logging

from aio_pika.abc import AbstractIncomingMessage, AbstractRobustConnection

from agent_worker.ports.sandbox import SandboxProvider
from agent_worker.utils.queue import ensure_topology, get_queue

logger = logging.getLogger(__name__)


class SandboxCleanupConsumer:
    def __init__(self, provider: SandboxProvider, queue_name: str) -> None:
        self._provider = provider
        self._queue_name = queue_name

    async def run(self, connection: AbstractRobustConnection) -> None:
        await ensure_topology(connection, self._queue_name)
        channel = await connection.channel()
        await channel.set_qos(prefetch_count=4)
        queue = await get_queue(channel, self._queue_name)
        async with queue.iterator() as iterator:
            async for message in iterator:
                await self.handle(message)

    async def handle(self, message: AbstractIncomingMessage) -> None:
        try:
            body = json.loads(message.body)
            sandbox_id = str(body["sandbox_id"])
            conversation_id = str(body["conversation_id"])
        except (ValueError, KeyError, TypeError):
            logger.warning("Dropping malformed sandbox-cleanup message")
            await message.nack(requeue=False)
            return
        try:
            await self._provider.kill_sandbox(sandbox_id, conversation_id=conversation_id)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("Sandbox cleanup failed for %s", sandbox_id)
            await message.nack(requeue=False)
            return
        await message.ack()
