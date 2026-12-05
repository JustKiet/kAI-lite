from abc import ABC, abstractmethod
from collections.abc import Callable


class CancellationListenerPort(ABC):
    """Inbound port for run-cancellation signals from the edge plane.

    The edge (chat-service) knows when a client has gone away; the runtime plane
    is the only place that can stop the work. This port carries that one bit.
    """

    @abstractmethod
    async def listen(self, on_cancel: Callable[[str], None]) -> None:
        """Run forever, invoking `on_cancel(run_id)` per cancellation signal.

        Implementations must not raise on malformed payloads — a bad signal is
        logged and skipped, never fatal to the worker.
        """
        ...

    async def close(self) -> None:
        """Release any underlying connection. Override if needed."""
        return None
