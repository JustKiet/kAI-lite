"""An OpenAI chat model that does not lose an answer whose stream never closes.

The Responses API ends a stream with `response.completed`. When the connection
stalls after the last text and before that event, LangChain waits until the
socket dies, a minute or more later, and raises. The user has read the whole
answer by then, and the run fails without saving it.

`response.output_text.done` says the text itself is whole. Once it arrived, and
unless the response also called a tool, a long silence or a dropped connection
only costs the closing event, so the stream ends as if it had been sent. The
token usage it carries is lost. A stream that breaks earlier still raises.
"""

import asyncio
import logging
from collections.abc import AsyncIterator
from typing import Any

import httpx
import openai
from langchain_core.outputs import ChatGenerationChunk
from langchain_openai import ChatOpenAI

logger = logging.getLogger(__name__)

# The closing event normally follows the text at once. A model that goes on to
# reason or call a tool announces that just as quickly.
CLOSING_EVENT_SECONDS = 10.0


class _Answer:
    """Whether the response, as streamed so far, is a finished text answer."""

    def __init__(self) -> None:
        self.finished = False
        self._called_tool = False
        self._commentary = False

    def observe(self, chunk: ChatGenerationChunk) -> None:
        message = chunk.message
        blocks = [b for b in message.content if isinstance(b, dict)] if isinstance(message.content, list) else []
        self._called_tool |= bool(getattr(message, "tool_call_chunks", None))
        for block in blocks:
            # Commentary is what the model says before it goes on working.
            if phase := block.get("phase"):
                self._commentary = phase == "commentary"
        # LangChain passes `output_text.done` on as an empty text block with the
        # item's ID. Anything after it means the response goes on.
        done = len(blocks) == 1 and blocks[0].get("type") == "text" and blocks[0].get("text") == "" and "id" in blocks[0]
        self.finished = done and not self._called_tool and not self._commentary


class ResilientChatOpenAI(ChatOpenAI):
    async def _astream(self, *args: Any, **kwargs: Any) -> AsyncIterator[ChatGenerationChunk]:
        stream = super()._astream(*args, **kwargs)
        answer = _Answer()
        try:
            while True:
                try:
                    async with asyncio.timeout(CLOSING_EVENT_SECONDS if answer.finished else None):
                        chunk = await anext(stream)
                except StopAsyncIteration:
                    return
                except (TimeoutError, httpx.TransportError, openai.APIConnectionError) as exc:
                    if not answer.finished:
                        raise
                    logger.warning(
                        "Model %s finished its answer but never closed the stream (%s); keeping the answer",
                        self.model_name,
                        type(exc).__name__,
                    )
                    return
                answer.observe(chunk)
                yield chunk
        finally:
            await stream.aclose()
