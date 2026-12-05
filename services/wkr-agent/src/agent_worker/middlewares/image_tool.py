"""Let the model see images a tool returned.

Ported from agensus `context/middlewares/image_tool_middleware.py`. deepagents'
`read_file` on an image (and some MCP tools) return standard multimodal blocks
(`{"type": "image", "base64": …, "mime_type": …}`); the OpenAI-compatible chat
API only takes `image_url` parts, so without this rewrite the image is lost.
Other binary blocks (video, audio, file) become a short text placeholder
rather than bytes the model cannot read.

OpenAI also refuses images anywhere but in a *user* message ("Image URLs are
only allowed for messages with role 'user'"), which failed the whole turn. So
before each model call the images move out of the tool messages into one user
message right after them; the agent's state keeps them where they were.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware import AgentMiddleware, ModelRequest
from langchain.messages import AnyMessage, HumanMessage, ToolMessage
from langchain.tools.tool_node import ToolCallRequest
from langgraph.types import Command

_MULTIMODAL_BLOCK_TYPES = frozenset({"image", "video", "audio", "file"})


def _has_multimodal_block(msg: ToolMessage) -> bool:
    return isinstance(msg.content, list) and any(
        isinstance(block, dict) and block.get("type") in _MULTIMODAL_BLOCK_TYPES for block in msg.content
    )


def convert_block(block: str | dict[str, Any]) -> str | dict[str, Any]:
    if isinstance(block, str):
        return block
    block_type = block.get("type")
    if block_type == "image":
        b64 = block.get("base64", "")
        mime = block.get("mime_type", "image/png")
        if b64:
            return {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}}
        return {"type": "text", "text": "[Image with no data]"}
    if block_type in _MULTIMODAL_BLOCK_TYPES:
        name = block.get("name", block.get("mime_type", block_type))
        return {"type": "text", "text": f"[Binary {block_type} content: {name} - not displayable]"}
    return block


def process_result(result: ToolMessage | Command[Any]) -> ToolMessage | Command[Any]:
    if not isinstance(result, ToolMessage) or not _has_multimodal_block(result):
        return result
    return ToolMessage(
        content=[convert_block(block) for block in result.content],
        tool_call_id=result.tool_call_id,
        name=result.name,
        additional_kwargs=result.additional_kwargs,
    )


def _is_image_part(block: Any) -> bool:
    return isinstance(block, dict) and block.get("type") == "image_url"


def relocate_tool_images(messages: list[AnyMessage]) -> list[AnyMessage]:
    """Move images out of tool messages into a user message after them.

    Tool messages must follow the assistant message that called them with
    nothing in between, so a whole run of them is kept together: each keeps a
    text stand-in for its image, and one user message after the run carries
    the images. Returns the same list object when there is nothing to move.
    """
    if not any(isinstance(m, ToolMessage) and isinstance(m.content, list) and any(map(_is_image_part, m.content)) for m in messages):
        return messages
    out: list[AnyMessage] = []
    images: list[dict[str, Any]] = []
    sources: list[str] = []

    def flush() -> None:
        if images:
            intro = {"type": "text", "text": f"Image output of {', '.join(sources)} (from the tool results above):"}
            out.append(HumanMessage(content=[intro, *images]))
            images.clear()
            sources.clear()

    for msg in messages:
        if not isinstance(msg, ToolMessage):
            flush()
            out.append(msg)
            continue
        if not (isinstance(msg.content, list) and any(map(_is_image_part, msg.content))):
            out.append(msg)
            continue
        kept: list[Any] = []
        for block in msg.content:
            if _is_image_part(block):
                images.append(block)
                kept.append({"type": "text", "text": "[image — shown in the next message]"})
            else:
                kept.append(block)
        sources.append(msg.name or "a tool")
        texts = [b if isinstance(b, str) else b.get("text", "") for b in kept if isinstance(b, str) or b.get("type") == "text"]
        content: Any = "\n".join(texts) if len(texts) == len(kept) else kept
        out.append(msg.model_copy(update={"content": content}))
    flush()
    return out


class ImageToolMiddleware(AgentMiddleware):
    def wrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], ToolMessage | Command[Any]],
    ) -> ToolMessage | Command[Any]:
        return process_result(handler(request))

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        return process_result(await handler(request))

    def wrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], Any]) -> Any:
        messages = relocate_tool_images(request.messages)
        return handler(request if messages is request.messages else request.override(messages=messages))

    async def awrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[Any]]) -> Any:
        messages = relocate_tool_images(request.messages)
        return await handler(request if messages is request.messages else request.override(messages=messages))
