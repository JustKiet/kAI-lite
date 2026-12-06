"""Standalone ingestion consumer.

    python -m knowledge_service.ingestion

Extraction is CPU- and memory-heavy and scales with uploads, not with API
traffic, so production runs it separately; set RUN_INGESTION_CONSUMER_INLINE
=false on the API wherever this runs, or both consume the same queue.
"""

import asyncio
import logging
import signal

from knowledge_service.container import Container

logger = logging.getLogger(__name__)


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    container = Container()
    consumer = container.ingestion_consumer()
    task = asyncio.create_task(consumer.run())
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, task.cancel)
        except NotImplementedError:  # pragma: no cover
            pass
    try:
        await task
    except asyncio.CancelledError:
        logger.info("Shutting down the ingestion consumer...")
    finally:
        await consumer.close()
        await container.broker().close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
