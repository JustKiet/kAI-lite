from abc import ABC, abstractmethod
from typing import AsyncGenerator

from agent_worker.turn_plan import TurnPlan
from agent_worker.types import LLMEvent


class AgentPort(ABC):
    @abstractmethod
    async def run_turn(self, plan: TurnPlan) -> AsyncGenerator[LLMEvent, None]:
        """Answer one turn exactly as planned, as a stream ending in COMPLETED.

        The plan is final: an agent looks nothing up about the turn. START and
        CONNECTORS_REQUIRED are the service's to send, not the agent's, and so
        is ERROR: a failure raises (`UserFacingError` when the user should read
        its message) and the worker reports it.
        """
        if False:
            yield
        pass
