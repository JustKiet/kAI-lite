"""Cache gateway tool definitions per agent, acting user, and configuration."""

from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import timedelta
from functools import partial
from typing import Any

import httpx

from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.types import Toolset, ToolsetConnection

logger = logging.getLogger(__name__)


@dataclass
class ResolvedTools:
    tools: list[Any]
    # prefixed tool name -> its connector, for "via Linear" in the trace
    owners: dict[str, ToolsetConnection] = field(default_factory=dict)
    cached_at: float = 0.0
    degraded: bool = False


def filter_tools(tools: list[Any], toolset: Toolset) -> tuple[list[Any], dict[str, ToolsetConnection]]:
    """Apply per-agent allowlists and cap the total tool count.

    Names arrive as `<slug>_<tool>` (adapters' `tool_name_prefix`); slugs
    cannot contain "_", so the first underscore splits them unambiguously.
    """
    by_slug = {c.slug: c for c in toolset.connections}
    kept: list[Any] = []
    owners: dict[str, ToolsetConnection] = {}
    withheld = 0
    for tool in tools:
        name = getattr(tool, "name", "") or ""
        slug, _, bare = name.partition("_")
        conn = by_slug.get(slug)
        allow = conn.enabled_tools if conn else None
        if allow is not None and bare not in allow and name not in allow:
            withheld += 1
            continue
        if conn is not None:
            owners[name] = conn
        kept.append(tool)
    if withheld:
        logger.info("%d MCP tool(s) withheld by per-agent allowlist", withheld)
    cap = st.MCP_MAX_TOOLS_PER_AGENT
    if len(kept) > cap:
        logger.warning("Agent exposes %d MCP tools, over the %d cap; truncating", len(kept), cap)
        kept = kept[:cap]
    return kept, owners


class MCPClientCache:
    def __init__(
        self,
        max_entries: int | None = None,
        ttl_seconds: float | None = None,
        degraded_ttl_seconds: float = 5.0,
    ) -> None:
        self._entries: OrderedDict[str, ResolvedTools] = OrderedDict()
        self._locks: dict[str, asyncio.Lock] = {}
        self._locks_mutex = asyncio.Lock()
        self._max_entries = max_entries or st.MCP_CACHE_MAX_ENTRIES
        self._ttl = ttl_seconds or st.MCP_CACHE_TTL_SECONDS
        self._degraded_ttl = degraded_ttl_seconds

    @staticmethod
    def build_key(agent_id: str, user_id: str, config_version: str) -> str:
        return f"{agent_id}:{user_id}:{config_version}"

    async def _lock_for(self, key: str) -> asyncio.Lock:
        async with self._locks_mutex:
            lock = self._locks.get(key)
            if lock is None:
                lock = self._locks[key] = asyncio.Lock()
            return lock

    def _fresh(self, key: str) -> ResolvedTools | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        ttl = self._degraded_ttl if entry.degraded else self._ttl
        if ttl > 0 and time.monotonic() - entry.cached_at > ttl:
            self._entries.pop(key, None)
            return None
        self._entries.move_to_end(key)
        return entry

    def _store(self, key: str, entry: ResolvedTools) -> None:
        self._entries[key] = entry
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            evicted, _ = self._entries.popitem(last=False)
            self._locks.pop(evicted, None)

    async def get_tools(self, agent_id: str, user_id: str, toolset: Toolset) -> ResolvedTools:
        if not toolset.connections:
            return ResolvedTools(tools=[])
        key = self.build_key(agent_id, user_id, toolset.config_version)
        entry = self._fresh(key)
        if entry is not None:
            return entry
        async with await self._lock_for(key):
            entry = self._fresh(key)
            if entry is not None:
                return entry
            from langchain_mcp_adapters.client import MultiServerMCPClient

            connection = {
                "url": f"{st.MCP_GATEWAY_URL.rstrip('/')}/mcp",
                "transport": "streamable_http",
                "headers": {"X-Kai-Agent-ID": agent_id},
                "auth": acting_for(user_id),
                "httpx_client_factory": partial(httpx.AsyncClient, follow_redirects=False, trust_env=False),
                "timeout": timedelta(seconds=st.MCP_CONNECT_TIMEOUT_SECONDS),
                "sse_read_timeout": timedelta(seconds=st.MCP_SSE_READ_TIMEOUT_SECONDS),
            }
            client = MultiServerMCPClient({"gateway": connection})
            try:
                async with asyncio.timeout(st.MCP_TOOLS_FETCH_TIMEOUT_SECONDS):
                    tools = await client.get_tools(server_name="gateway")
            except Exception:
                logger.exception("MCP gateway discovery failed for agent %s", agent_id)
                self._store(key, ResolvedTools(tools=[], cached_at=time.monotonic(), degraded=True))
                return self._entries[key]
            kept, owners = filter_tools(tools, toolset)
            entry = ResolvedTools(tools=kept, owners=owners, cached_at=time.monotonic())
            self._store(key, entry)
            return entry
