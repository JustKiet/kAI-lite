"""Static AgentConfig from env — used when USE_MOCK_AGENT_CONFIG is set or an
inference request carries no agent_id. Keeps the pipeline runnable without the
agent-service."""

from typing import Any

from agent_worker.config import settings as st
from agent_worker.ports.agent_config import AgentConfigPort
from agent_worker.types import AgentConfig


class MockAgentConfig(AgentConfigPort):
    async def fetch(self, agent_id: str, user_id: str) -> AgentConfig | None:
        return AgentConfig(
            id=agent_id or "mock",
            user_id=user_id,
            name="default",
            system_prompt=st.SYSTEM_PROMPT,
            model_name=st.MODEL,
        )

    async def fetch_skill_bundle(self, agent_id: str, user_id: str) -> list[dict[str, Any]]:
        return []
