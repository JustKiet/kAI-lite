"""A ChatOpenAI that keeps an Anthropic model's thinking across tool calls.

Claude's newer models (Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5) think by default. After a
tool call Anthropic wants the assistant turn back *with* its thinking blocks (each carries a
signature). Our client chain is OpenAI-shaped, and `ChatOpenAI` drops the gateway's
`thinking_blocks` field on the way in and never sends it back: Anthropic accepts that ("the
model loses that reasoning") but it costs output tokens (in its test about 10% more at high
effort, 67% more at max) and can change answers that build on earlier reasoning.

LiteLLM already does both halves on its side: it returns `thinking_blocks` (streamed as text
pieces, then a piece carrying the block's signature) and turns `thinking_blocks` on an assistant
message back into the Anthropic blocks, in order, signatures untouched. This subclass is the
missing middle: it captures the blocks and sends them back.

* Streaming: each piece is appended to `additional_kwargs["thinking_stream"]` as one JSON line.
  Chunks are summed by LangChain, and strings concatenate, so the lines survive; the blocks are
  put back together when the turn is next sent.
* Not streaming: `additional_kwargs["thinking_blocks"]` holds them as returned.
* If Anthropic rejects the history because of its thinking blocks (a signature bound to a
  different conversation, a prefix that changed), the call is retried once without them, as
  Anthropic's own troubleshooting advises: the model loses that reasoning, the run goes on.
  The rest of that run (one instance lives for one run) stops sending blocks, so a rejection
  costs one extra request, not one per model call.

The text of a block is empty unless `display: "summarized"` is asked for (Anthropic's default on
these models is "omitted"); the signature is what matters for sending it back.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import openai
from langchain_core.messages import AIMessage, BaseMessage
from langchain_openai import ChatOpenAI
from pydantic import PrivateAttr

logger = logging.getLogger(__name__)

BLOCKS_KEY = "thinking_blocks"  # LiteLLM's name for the field, in both directions
STREAM_KEY = "thinking_stream"  # JSON lines, one per streamed piece


def _lines(blocks: Any) -> str:
    """The streamed pieces of one chunk, as JSON lines."""
    out = []
    for block in blocks or []:
        if not isinstance(block, dict):
            continue
        if block.get("type") == "thinking":
            out.append(json.dumps({"text": block.get("thinking") or "", "sig": block.get("signature") or ""}))
        elif block.get("type") == "redacted_thinking":
            out.append(json.dumps({"redacted": block.get("data") or ""}))
    return "".join(f"{line}\n" for line in out)


def thinking_blocks_of(message: BaseMessage) -> list[dict[str, Any]]:
    """The complete thinking blocks of an assistant message, in order (empty if it has none).

    A block is complete when its signature has arrived; a stream that was cut mid-block leaves
    no replayable block, so the unfinished text is dropped.
    """
    kwargs = message.additional_kwargs
    whole = kwargs.get(BLOCKS_KEY)
    if whole:
        return [b for b in whole if isinstance(b, dict)]
    blocks: list[dict[str, Any]] = []
    text = ""
    for line in (kwargs.get(STREAM_KEY) or "").splitlines():
        try:
            piece = json.loads(line)
        except ValueError:
            continue
        if "redacted" in piece:
            blocks.append({"type": "redacted_thinking", "data": piece["redacted"]})
        elif piece.get("sig"):
            blocks.append({"type": "thinking", "thinking": text + piece.get("text", ""), "signature": piece["sig"]})
            text = ""
        else:
            text += piece.get("text", "")
    return blocks


def _without_thinking(messages: list[BaseMessage]) -> list[BaseMessage]:
    out: list[BaseMessage] = []
    for message in messages:
        if isinstance(message, AIMessage) and (BLOCKS_KEY in message.additional_kwargs or STREAM_KEY in message.additional_kwargs):
            kwargs = {k: v for k, v in message.additional_kwargs.items() if k not in (BLOCKS_KEY, STREAM_KEY)}
            message = message.model_copy(update={"additional_kwargs": kwargs})
        out.append(message)
    return out


def _is_about_thinking(error: openai.BadRequestError) -> bool:
    text = str(error).lower()
    return "thinking" in text or "signature" in text


class AnthropicThinkingChatOpenAI(ChatOpenAI):
    """ChatOpenAI against LiteLLM for an Anthropic model: thinking blocks kept and sent back."""

    _thinking_rejected: bool = PrivateAttr(default=False)  # set once Anthropic refuses the blocks; the run then sends none

    def _convert_chunk_to_generation_chunk(self, chunk: dict, default_chunk_class: type, base_generation_info: dict | None) -> Any:
        generation = super()._convert_chunk_to_generation_chunk(chunk, default_chunk_class, base_generation_info)
        if generation is None:
            return None
        choices = chunk.get("choices") or (chunk.get("chunk") or {}).get("choices") or []
        delta = (choices[0].get("delta") or {}) if choices else {}
        if lines := _lines(delta.get(BLOCKS_KEY)):
            generation.message.additional_kwargs[STREAM_KEY] = lines
        return generation

    def _create_chat_result(self, response: Any, generation_info: dict | None = None) -> Any:
        result = super()._create_chat_result(response, generation_info)
        body = response if isinstance(response, dict) else response.model_dump(warnings=False)
        for generation, choice in zip(result.generations, body.get("choices") or []):
            blocks = [b for b in ((choice.get("message") or {}).get(BLOCKS_KEY) or []) if isinstance(b, dict)]
            if blocks:
                generation.message.additional_kwargs[BLOCKS_KEY] = blocks
        return result

    def _get_request_payload(self, input_: Any, *, stop: list[str] | None = None, **kwargs: Any) -> dict:
        payload = super()._get_request_payload(input_, stop=stop, **kwargs)
        if self._thinking_rejected:
            return payload
        messages = self._convert_input(input_).to_messages()
        sent = payload.get("messages")
        if isinstance(sent, list) and len(sent) == len(messages):
            for message, entry in zip(messages, sent):
                if isinstance(message, AIMessage) and (blocks := thinking_blocks_of(message)):
                    entry[BLOCKS_KEY] = blocks
        return payload

    async def _astream(self, messages: list[BaseMessage], stop: list[str] | None = None, run_manager: Any = None, **kwargs: Any):
        started = False
        try:
            async for chunk in super()._astream(messages, stop, run_manager, **kwargs):
                started = True
                yield chunk
        except openai.BadRequestError as error:
            plain = _without_thinking(messages)
            if started or not _is_about_thinking(error) or all(a is b for a, b in zip(plain, messages)):
                raise
            logger.warning("Anthropic rejected the thinking blocks in the history; retrying once without them: %s", error)
            self._thinking_rejected = True
            async for chunk in super()._astream(plain, stop, run_manager, **kwargs):
                yield chunk

    async def _agenerate(self, messages: list[BaseMessage], stop: list[str] | None = None, run_manager: Any = None, **kwargs: Any) -> Any:
        try:
            return await super()._agenerate(messages, stop, run_manager, **kwargs)
        except openai.BadRequestError as error:
            plain = _without_thinking(messages)
            if not _is_about_thinking(error) or all(a is b for a, b in zip(plain, messages)):
                raise
            logger.warning("Anthropic rejected the thinking blocks in the history; retrying once without them: %s", error)
            self._thinking_rejected = True
            return await super()._agenerate(plain, stop, run_manager, **kwargs)
