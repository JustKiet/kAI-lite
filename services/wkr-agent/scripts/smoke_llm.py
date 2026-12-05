#!/usr/bin/env python
"""Smoke-test the LiteLLM proxy directly (no worker involved).

Checks readiness and runs one live chat completion through the proxy using the
worker's configured base URL, key, and model alias.

Usage:
    uv run python scripts/smoke_llm.py [model]

Reads LITELLM_BASE_URL / LITELLM_API_KEY / MODEL from the worker settings
(environment or the worker directory's .env).
"""

import asyncio
import sys

import httpx

from agent_worker.config import settings as st


async def main(model: str) -> int:
    base = st.LITELLM_BASE_URL.rstrip("/")
    headers = {"Authorization": f"Bearer {st.LITELLM_API_KEY}"}
    async with httpx.AsyncClient(timeout=60.0) as client:
        try:
            h = await client.get(f"{base}/health/readiness")
            print(f"[readiness] HTTP {h.status_code} status={h.json().get('status')}")
        except Exception as exc:  # noqa: BLE001
            print(f"[readiness] FAILED to reach {base}: {exc}")
            return 1

        r = await client.post(
            f"{base}/v1/chat/completions",
            headers=headers,
            json={
                "model": model,
                "messages": [
                    {"role": "user", "content": "Reply with exactly: LITELLM OK"}
                ],
                "max_tokens": 20,
            },
        )
        print(f"[completion] model={model} HTTP {r.status_code}")
        if r.status_code == 200:
            print("  reply:", r.json()["choices"][0]["message"]["content"])
            print("RESULT: PASS")
            return 0
        print("  body:", r.text[:400])
        print("RESULT: FAIL (401=key/master-key mismatch, 400=guardrail/bad request)")
        return 1


if __name__ == "__main__":
    model = sys.argv[1] if len(sys.argv) > 1 else st.MODEL
    raise SystemExit(asyncio.run(main(model)))
