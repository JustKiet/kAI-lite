"""Model failures the user can act on, in words written for them.

A failed turn shows the worker's fixed "try again" message. For these
failures that advice is wrong or incomplete, so the agent raises them as
`UserFacingError` instead, with the provider's error as the cause: it is
logged, never shown. Chat models are OpenAI clients of the LiteLLM proxy, so
a failure arrives as an `openai` error, and for a 400 the proxy's message
starts with LiteLLM's exception name.

The wording stays clear of the desktop's error rules (chat model/errors.ts).
In particular "content policy" there means the message never reached the
agent, which is not the case here.
"""

from __future__ import annotations

import openai
from langchain_core.exceptions import ContextOverflowError, ModelRateLimitError

from agent_worker.errors import UserFacingError

MODEL_BUSY = "The model is getting too many requests right now. Wait a minute, then try again."
CONVERSATION_TOO_LONG = (
    "This conversation is too long for the model to read at once. Start a new chat, or send a shorter message."
)
PROVIDER_DECLINED = "The model's provider declined to answer this message. Try rephrasing it."


def user_facing(exc: Exception) -> UserFacingError | None:
    """The failure as the user should read it, or None to leave it as is."""
    if isinstance(exc, (openai.RateLimitError, ModelRateLimitError)):
        return UserFacingError(MODEL_BUSY)
    if isinstance(exc, ContextOverflowError) or _from_litellm(exc, "ContextWindowExceededError"):
        return UserFacingError(CONVERSATION_TOO_LONG)
    if _from_litellm(exc, "ContentPolicyViolationError"):
        return UserFacingError(PROVIDER_DECLINED)
    return None


def _from_litellm(exc: Exception, name: str) -> bool:
    return isinstance(exc, openai.BadRequestError) and f"litellm.{name}" in str(exc)
