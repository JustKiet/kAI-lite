"""A failing tool becomes a tool result the model can react to.

Ported from agensus `context/middlewares/tool_exception_middleware.py`. An
uncaught tool exception would otherwise end the whole run in ERROR; returned
as a ToolMessage the model can retry with different input or explain the
failure. Graph control flow (interrupts, `Command` bubbling) is re-raised,
not swallowed, and the message is clipped so a huge traceback string cannot
flood the context.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain.messages import ToolMessage
from langchain.tools.tool_node import ToolCallRequest
from langgraph.errors import GraphBubbleUp
from langgraph.types import Command

logger = logging.getLogger(__name__)

_MAX_ERROR_CHARS = 1_000


def error_message(request: ToolCallRequest, exc: Exception) -> ToolMessage:
    detail = str(exc)[:_MAX_ERROR_CHARS]
    return ToolMessage(
        content=f"Tool error: Please check your input and try again. ({detail})",
        tool_call_id=request.tool_call["id"],
        name=request.tool_call.get("name"),
        status="error",
    )


class AgentToolExceptionMiddleware(AgentMiddleware):
    def wrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], ToolMessage | Command[Any]],
    ) -> ToolMessage | Command[Any]:
        try:
            return handler(request)
        except GraphBubbleUp:
            raise
        except Exception as exc:  # noqa: BLE001 — the point is to catch everything
            logger.warning("Tool %s failed: %s", request.tool_call.get("name"), exc)
            return error_message(request, exc)

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        try:
            return await handler(request)
        except GraphBubbleUp:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning("Tool %s failed: %s", request.tool_call.get("name"), exc)
            return error_message(request, exc)
