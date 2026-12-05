"""Build the chat model from an AgentConfig and its catalog entry.

Ported from agensus `agents/utils.py` (`build_chat_model`,
`_resolve_reasoning_effort`). Everything routes through the LiteLLM gateway as
an OpenAI-compatible endpoint; the catalog entry gates what is sent, because a
provider rejects parameters its model does not take:

* temperature is dropped for models that reject it (most reasoning models);
* reasoning_effort is sent only to models that declare it, and only at a level
  they offer — an agent switched from a reasoning model to a plain one keeps
  the old stored value, and that must not break chat.

The level reaches each provider in its own form (`reasoning_kwargs`).
"""

from typing import Any

from agent_worker.config import settings as st
from agent_worker.types import AgentConfig, ModelSpec


def resolve_reasoning_effort(agent_config: AgentConfig, spec: ModelSpec | None) -> str | None:
    """The effort to send, or None to omit it (also for an unknown model)."""
    if spec is None or not spec.supports_reasoning_effort:
        return None
    stored = agent_config.reasoning_effort
    if stored is not None and stored in spec.reasoning_effort_levels:
        return stored
    return spec.default_reasoning_effort


def reasoning_kwargs(spec: ModelSpec | None, effort: str | None) -> dict[str, Any]:
    """The chat-model arguments that carry `effort` to the provider, or none.

    * OpenAI: `reasoning_effort`. Except "max": LiteLLM's Responses bridge (which
      the GPT-6 models go over, so that tools work) maps "max" only when it is
      given as {"effort": "max"}, and its chat route turns that back into the
      plain string, so "max" is always sent that way.
    * Anthropic: `output_config.effort` (low, medium, high, xhigh, max) on its
      own, never LiteLLM's `reasoning_effort` translation, which always adds
      `thinking`. Whether the model thinks is Anthropic's per-model default (off
      on Opus 4.8, on or always on from Claude 5), and its thinking blocks are
      kept and sent back after tool calls by `AnthropicThinkingChatOpenAI`.
    """
    if effort is None:
        return {}
    if spec is not None and spec.provider == "anthropic":
        return {"extra_body": {"output_config": {"effort": effort}}}
    if effort == "max":
        return {"extra_body": {"reasoning_effort": {"effort": effort}}}
    return {"reasoning_effort": effort}


def supports_tools(spec: ModelSpec | None) -> bool:
    """Unknown models are assumed tool-capable, as agensus did."""
    return spec is None or spec.supports_tool_use


def build_chat_model(agent_config: AgentConfig, spec: ModelSpec | None = None) -> Any:
    from langchain.chat_models import init_chat_model

    kwargs: dict[str, Any] = {
        "model": agent_config.model_name,
        "model_provider": "openai",
        "base_url": st.LITELLM_BASE_URL,
        "api_key": st.LITELLM_API_KEY,
    }
    if agent_config.temperature is not None and (spec is None or spec.supports_temperature):
        kwargs["temperature"] = agent_config.temperature
    if agent_config.max_tokens is not None:
        kwargs["max_tokens"] = agent_config.max_tokens
    kwargs.update(reasoning_kwargs(spec, resolve_reasoning_effort(agent_config, spec)))
    if spec is not None and spec.provider == "anthropic":
        # Keeps the thinking blocks across tool calls (see anthropic_chat.py); the rest is the same chat model.
        from agent_worker.anthropic_chat import AnthropicThinkingChatOpenAI

        kwargs.pop("model_provider")
        return AnthropicThinkingChatOpenAI(**kwargs)
    return init_chat_model(**kwargs)
