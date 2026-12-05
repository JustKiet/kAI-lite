"""Sync an agent's enabled skills into the Daytona sandbox before a run.

Ported from agensus `agents/sandbox/skills_loader.py`, adapted to the deepagents
backend + an HTTP bundle: skill files arrive as presigned GET URLs (from
agent-service's `/agents/{id}/skills/bundle`), are downloaded via httpx, and
uploaded into the sandbox at `/skills/<name>/`. deepagents' SkillsMiddleware
(via `skills=["/skills/"]`) then discovers them. A manifest keyed by
`{name: updated_at}` avoids re-uploading unchanged skills into a reused sandbox,
and lets a reused sandbox drop skills that were disabled since its last run —
SkillsMiddleware discovers whatever is under `/skills/`, so a leftover
directory would keep a disabled skill active.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import shlex
from typing import Any

import httpx

logger = logging.getLogger(__name__)

_MANIFEST_PATH = "/skills/.loaded_manifest.json"
# Skill names are slugs (agent-service enforces this); anything else is never
# turned into a path to delete.
_SKILL_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$")


class SkillSandboxLoader:
    SANDBOX_ROOT = "/skills"
    MAX_PARALLEL_DOWNLOADS = 8

    def __init__(self, http_timeout: float = 30.0) -> None:
        self._http_timeout = http_timeout

    async def load_bundle(
        self, bundle: list[dict[str, Any]], backend: Any
    ) -> list[str]:
        """Load the resolved skill bundle into the sandbox; return skill names
        that are available afterwards."""
        previous = await self._read_manifest(backend)
        if not bundle and not previous:
            return []
        target = {s["name"]: s.get("updated_at", "") for s in bundle}
        stale = [name for name in previous if name not in target]
        if stale:
            await self._remove(backend, stale)
        to_upload = [
            s for s in bundle if previous.get(s["name"]) != s.get("updated_at", "")
        ]
        unchanged = [s["name"] for s in bundle if s not in to_upload]
        if not to_upload:
            if stale:
                await self._write_manifest(backend, target)
            return [s["name"] for s in bundle]

        files_to_upload: list[tuple[str, bytes]] = []
        loaded_names: list[str] = []
        async with httpx.AsyncClient(timeout=self._http_timeout) as client:
            per_skill = await asyncio.gather(
                *[self._gather_skill(client, s) for s in to_upload]
            )
        for skill, batch in zip(to_upload, per_skill):
            if batch:
                files_to_upload.extend(batch)
                loaded_names.append(skill["name"])
            else:
                target.pop(skill["name"], None)

        if files_to_upload:
            responses = await backend.aupload_files(files_to_upload)
            failed = {r.path for r in responses if getattr(r, "error", None)}
            if failed:
                logger.error("[skills] %d sandbox uploads failed", len(failed))
                failed_names = {
                    p.split("/", 3)[2] for p in failed if len(p.split("/", 3)) >= 3
                }
                loaded_names = [n for n in loaded_names if n not in failed_names]
                for n in failed_names:
                    target.pop(n, None)

        await self._write_manifest(backend, target)
        return loaded_names + unchanged

    async def _gather_skill(
        self, client: httpx.AsyncClient, skill: dict[str, Any]
    ) -> list[tuple[str, bytes]]:
        sem = asyncio.Semaphore(self.MAX_PARALLEL_DOWNLOADS)
        name = skill["name"]

        async def _download(f: dict[str, str]) -> tuple[str, bytes] | None:
            async with sem:
                try:
                    resp = await client.get(f["url"])
                    resp.raise_for_status()
                except httpx.HTTPError:
                    logger.exception("Failed to download skill file %s", f.get("rel_path"))
                    return None
                sandbox_path = f"{self.SANDBOX_ROOT}/{name}/{f['rel_path']}"
                return (sandbox_path, resp.content)

        results = await asyncio.gather(*[_download(f) for f in skill.get("files", [])])
        return [r for r in results if r is not None]

    async def _remove(self, backend: Any, names: list[str]) -> None:
        paths = [f"{self.SANDBOX_ROOT}/{n}" for n in names if _SKILL_NAME.match(n)]
        if not paths:
            return
        try:
            await backend.aexecute("rm -rf " + " ".join(shlex.quote(p) for p in paths))
        except Exception:  # noqa: BLE001
            logger.warning("[skills] could not remove disabled skills %s", names, exc_info=True)

    async def _read_manifest(self, backend: Any) -> dict[str, str]:
        try:
            probe = await backend.aexecute(
                f"test -f {_MANIFEST_PATH} && echo exists || echo missing"
            )
            if "exists" not in getattr(probe, "output", ""):
                return {}
            responses = await backend.adownload_files([_MANIFEST_PATH])
        except Exception:  # noqa: BLE001
            return {}
        if not responses or getattr(responses[0], "error", None):
            return {}
        content = getattr(responses[0], "content", None)
        if not content:
            return {}
        try:
            data = content.decode("utf-8") if isinstance(content, bytes) else content
            parsed = json.loads(data)
            return {k: str(v) for k, v in parsed.items()} if isinstance(parsed, dict) else {}
        except (json.JSONDecodeError, UnicodeDecodeError, AttributeError):
            return {}

    async def _write_manifest(self, backend: Any, manifest: dict[str, str]) -> None:
        try:
            await backend.aupload_files(
                [(_MANIFEST_PATH, json.dumps(manifest).encode("utf-8"))]
            )
        except Exception:  # noqa: BLE001
            logger.warning("[skills] manifest write failed", exc_info=True)
