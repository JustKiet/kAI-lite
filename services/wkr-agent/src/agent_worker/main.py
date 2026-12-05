import asyncio
import logging
import signal

from agent_worker.adapters.http_client import close_clients
from agent_worker.container import Container
from agent_worker.identity import service_identity

logger = logging.getLogger(__name__)


async def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    service_identity()
    container = Container()
    worker = container.worker()

    loop = asyncio.get_running_loop()
    run_task = asyncio.create_task(worker.run())

    def _request_stop() -> None:
        if not run_task.done():
            run_task.cancel()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _request_stop)
        except NotImplementedError:  # pragma: no cover - e.g. Windows
            pass

    try:
        await run_task
    except asyncio.CancelledError:
        logger.info("Shutting down agent worker...")
    finally:
        # worker.close() drains in-flight runs first, so the publishers it
        # depends on must be torn down after it, not before.
        await worker.close()
        await container.events().close()
        await container.checkpoints().close()
        await close_clients()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
