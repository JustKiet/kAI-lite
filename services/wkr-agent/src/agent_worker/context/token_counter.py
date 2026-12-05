"""Token budget for injected context (agensus `agents/context/token_counter.py`).

tiktoken downloads its encoding on first use. On an offline host without a
pre-populated `TIKTOKEN_CACHE_DIR` that fails, so counting degrades to a
characters/4 estimate instead of breaking every run that injects context.
"""

from __future__ import annotations

import logging
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

TOKEN_LIMIT = 20_000


@lru_cache(maxsize=1)
def _encoder() -> Any | None:
    # tiktoken's own default is $TMPDIR, wiped at every reboot (tmpfs): each
    # restart re-downloaded the encoding, stalling the first turn on a slow
    # network. Images set TIKTOKEN_CACHE_DIR (pre-cached at build).
    os.environ.setdefault("TIKTOKEN_CACHE_DIR", str(Path.home() / ".cache" / "tiktoken"))
    try:
        import tiktoken

        return tiktoken.get_encoding("o200k_base")
    except Exception:  # noqa: BLE001 — no network / no cache: estimate instead
        logger.warning("tiktoken encoding unavailable; estimating tokens from length")
        return None


def count_tokens(text: str) -> int:
    enc = _encoder()
    if enc is None:
        return (len(text) + 3) // 4
    return len(enc.encode(text, disallowed_special=()))


def exceeds_token_limit(text: str, limit: int = TOKEN_LIMIT) -> bool:
    return count_tokens(text) > limit
