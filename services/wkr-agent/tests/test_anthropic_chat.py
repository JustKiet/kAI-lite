"""Claude's thinking blocks survive a tool round: captured from the gateway, sent back, dropped only if rejected.

The chunks below are what LiteLLM 1.89 really streams for an Anthropic thinking turn (captured by running a
simulated Anthropic stream through its own code): text pieces with an empty signature, then a piece with an
empty text and the block's signature, then the answer and the tool call.
"""

import httpx
import openai
import pytest
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage, ToolMessage
from langchain_openai import ChatOpenAI

from agent_worker.anthropic_chat import AnthropicThinkingChatOpenAI, BLOCKS_KEY, STREAM_KEY, thinking_blocks_of
from agent_worker.openai_chat import ResilientChatOpenAI
from agent_worker.model import build_chat_model
from agent_worker.types import AgentConfig, ModelSpec


def _delta(**delta):
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]}


STREAM = [
    _delta(role="assistant", content="", thinking_blocks=[{"type": "thinking", "thinking": "Let me look ", "signature": ""}]),
    _delta(content="", thinking_blocks=[{"type": "thinking", "thinking": "that up.", "signature": ""}]),
    _delta(content="", thinking_blocks=[{"type": "thinking", "thinking": "", "signature": "SIG-ONE=="}]),
    _delta(content="Searching."),
    _delta(content="", tool_calls=[{"index": 0, "id": "toolu_1", "type": "function", "function": {"name": "search", "arguments": ""}}]),
    _delta(content="", tool_calls=[{"index": 0, "type": "function", "function": {"arguments": '{"q":"x"}'}}]),
]
ONE = [{"type": "thinking", "thinking": "Let me look that up.", "signature": "SIG-ONE=="}]


def _model() -> AnthropicThinkingChatOpenAI:
    return AnthropicThinkingChatOpenAI(model="claude-opus-5-5", api_key="test", base_url="http://gateway.test")


def _sum(model: AnthropicThinkingChatOpenAI, chunks: list[dict]) -> AIMessageChunk:
    total = None
    for chunk in chunks:
        generation = model._convert_chunk_to_generation_chunk(chunk, AIMessageChunk, None)
        if generation is not None:
            total = generation.message if total is None else total + generation.message
    assert total is not None
    return total


def test_a_streamed_turn_keeps_its_thinking_block_whole_with_its_signature():
    message = _sum(_model(), STREAM)
    assert message.content == "Searching."
    assert message.tool_call_chunks and message.tool_call_chunks[0]["name"] == "search"  # the rest of the turn is untouched
    assert thinking_blocks_of(message) == ONE


def test_several_blocks_in_one_turn_stay_in_order_and_a_cut_stream_leaves_no_half_block():
    blocks = [
        {"type": "thinking", "thinking": "First. ", "signature": ""},
        {"type": "thinking", "thinking": "", "signature": "SIG-A"},
        {"type": "redacted_thinking", "data": "REDACTED-BLOB"},
        {"type": "thinking", "thinking": "", "signature": "SIG-B"},  # `display: omitted`: no text, only the signature
        {"type": "thinking", "thinking": "cut off here", "signature": ""},  # the stream ended before its signature
    ]
    message = _sum(_model(), [_delta(content="", thinking_blocks=[b]) for b in blocks])
    assert thinking_blocks_of(message) == [
        {"type": "thinking", "thinking": "First. ", "signature": "SIG-A"},
        {"type": "redacted_thinking", "data": "REDACTED-BLOB"},
        {"type": "thinking", "thinking": "", "signature": "SIG-B"},
    ]


def test_a_reply_that_is_not_streamed_keeps_its_blocks_too():
    response = {
        "id": "x", "object": "chat.completion", "created": 1, "model": "claude-opus-5-5",
        "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "Done.", "thinking_blocks": ONE}}],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }
    message = _model()._create_chat_result(response).generations[0].message
    assert message.additional_kwargs[BLOCKS_KEY] == ONE
    plain = ChatOpenAI(model="gpt-x", api_key="test", base_url="http://gateway.test")._create_chat_result(response).generations[0].message
    assert BLOCKS_KEY not in plain.additional_kwargs  # what the stock client does: it drops them


def _history() -> list:
    turn = AIMessage(
        content="Searching.",
        tool_calls=[{"id": "toolu_1", "name": "search", "args": {"q": "x"}}],
        additional_kwargs={STREAM_KEY: '{"text": "Let me look that up.", "sig": "SIG-ONE=="}\\n'.replace("\\n", "\n")},
    )
    return [HumanMessage(content="find it"), turn, ToolMessage(content="found", tool_call_id="toolu_1")]


def test_the_next_call_sends_the_assistant_turn_back_with_its_blocks():
    payload = _model()._get_request_payload(_history())
    user, assistant, tool = payload["messages"]
    assert assistant["thinking_blocks"] == ONE and assistant["tool_calls"][0]["id"] == "toolu_1"
    assert BLOCKS_KEY not in user and BLOCKS_KEY not in tool  # only the assistant turn carries them
    stock = ChatOpenAI(model="gpt-x", api_key="test", base_url="http://gateway.test")._get_request_payload(_history())
    assert BLOCKS_KEY not in stock["messages"][1]  # the stock client would have sent none


def _rejected() -> openai.BadRequestError:
    request = httpx.Request("POST", "http://gateway.test/v1/chat/completions")
    return openai.BadRequestError(
        "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.",
        response=httpx.Response(400, request=request), body=None,
    )


async def test_if_anthropic_rejects_the_thinking_the_stream_is_retried_once_without_it(monkeypatch):
    seen: list[list] = []

    async def fake(self, messages, stop=None, run_manager=None, **kwargs):
        seen.append(messages)
        if any(m.additional_kwargs.get(STREAM_KEY) for m in messages if isinstance(m, AIMessage)):
            raise _rejected()
        yield "ok"

    monkeypatch.setattr(ChatOpenAI, "_astream", fake)
    out = [c async for c in _model()._astream(_history())]
    assert out == ["ok"] and len(seen) == 2
    assert STREAM_KEY not in seen[1][1].additional_kwargs  # the retry carried no thinking
    assert STREAM_KEY in _history()[1].additional_kwargs  # and the original history was not edited


async def test_after_one_rejection_the_rest_of_the_run_sends_no_thinking(monkeypatch):
    """One instance lives for one run: a refusal costs one extra request, not one per model call."""

    async def fake(self, messages, stop=None, run_manager=None, **kwargs):
        if any(m.additional_kwargs.get(STREAM_KEY) for m in messages if isinstance(m, AIMessage)):
            raise _rejected()
        yield "ok"

    monkeypatch.setattr(ChatOpenAI, "_astream", fake)
    model = _model()
    assert BLOCKS_KEY in model._get_request_payload(_history())["messages"][1]  # before: sent
    [c async for c in model._astream(_history())]
    assert BLOCKS_KEY not in model._get_request_payload(_history())["messages"][1]  # after: not sent
    assert BLOCKS_KEY in _model()._get_request_payload(_history())["messages"][1]  # a new run starts with them again


async def test_other_rejections_and_a_failure_mid_stream_are_not_hidden(monkeypatch):
    async def other(self, messages, stop=None, run_manager=None, **kwargs):
        raise openai.BadRequestError("max_tokens is too large", response=httpx.Response(400, request=httpx.Request("POST", "http://x")), body=None)
        yield  # pragma: no cover

    monkeypatch.setattr(ChatOpenAI, "_astream", other)
    with pytest.raises(openai.BadRequestError, match="max_tokens"):
        [c async for c in _model()._astream(_history())]

    async def late(self, messages, stop=None, run_manager=None, **kwargs):
        yield "first"
        raise _rejected()

    monkeypatch.setattr(ChatOpenAI, "_astream", late)
    got = []
    with pytest.raises(openai.BadRequestError):
        async for c in _model()._astream(_history()):
            got.append(c)
    assert got == ["first"]  # text already streamed to the person is never repeated by a retry


async def test_the_same_retry_applies_when_the_reply_is_not_streamed(monkeypatch):
    calls = []

    async def fake(self, messages, stop=None, run_manager=None, **kwargs):
        calls.append(messages)
        if any(m.additional_kwargs.get(STREAM_KEY) for m in messages if isinstance(m, AIMessage)):
            raise _rejected()
        return "result"

    monkeypatch.setattr(ChatOpenAI, "_agenerate", fake)
    assert await _model()._agenerate(_history()) == "result" and len(calls) == 2


def test_only_anthropic_models_get_the_thinking_aware_client():
    cfg = AgentConfig(id="a", user_id="u", name="n", model_name="claude-opus-5-5")
    claude = ModelSpec(id="claude-opus-5-5", provider="anthropic", supports_reasoning_effort=True, reasoning_effort_levels=["low", "high"], default_reasoning_effort="high")
    built = build_chat_model(cfg, claude)
    assert isinstance(built, AnthropicThinkingChatOpenAI) and built.extra_body == {"output_config": {"effort": "high"}}
    openai_model = build_chat_model(AgentConfig(id="a", user_id="u", name="n", model_name="gpt-x"), ModelSpec(id="gpt-x", provider="openai"))
    assert type(openai_model) is ResilientChatOpenAI
    assert type(build_chat_model(cfg, None)) is ResilientChatOpenAI  # an unknown model: the OpenAI client
