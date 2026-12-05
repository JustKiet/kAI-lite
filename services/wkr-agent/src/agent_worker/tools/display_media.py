"""`display_media` — the explicit way an agent surfaces a sandbox file.

The agent generates a file (via write_file/execute/etc.) then calls
`display_media(path=...)`. The tool reads the bytes from the sandbox backend,
uploads them via the conversation service, and returns a ToolMessage whose
`additional_kwargs["artifacts"]` carries the ref — which the deepagents adapter
turns into an ARTIFACT event.

Ported from `agensus_v2/agents/tools/display_media.py`, adapted to the
deepagents backend + HTTP upload.
"""

from __future__ import annotations

from typing import Annotated, Any

from langchain.messages import ToolMessage
from langchain.tools import ToolRuntime, tool

from agent_worker.artifacts import ArtifactUploader, surface_sandbox_file


def build_display_media_tool(
    backend: Any,
    uploader: ArtifactUploader,
    user_id: str,
    max_bytes: int,
    workspace_prefix: str,
    content_cache: dict[str, dict[str, Any]] | None = None,
) -> Any:
    """Build a `display_media` tool bound to this run's sandbox + uploader.

    `content_cache` is an optional sha256→ref dedup dict; pass the same dict to
    `WriteAutoSurfaceMiddleware` so a file surfaced by both paths uploads once.
    """
    if content_cache is None:
        content_cache = {}

    @tool("display_media")
    async def display_media(
        path: Annotated[
            str,
            "Absolute path inside the sandbox to a file the user should preview "
            "or download. Must be under the workspace (e.g. "
            "/workspace/outputs/<name>).",
        ],
        runtime: ToolRuntime[Any, Any],
        description: Annotated[
            str | None,
            "Optional caption shown alongside the artifact (image alt text, "
            "etc.). Leave None to default to the filename.",
        ] = None,
    ) -> ToolMessage | str:
        """Surface a sandbox file to the user as a chat artifact.

        Use this for any file you generated that the user should preview or
        download — charts, PDFs, CSVs, images, markdown reports, etc. Images
        render inline; everything else appears as a downloadable card.

        Generate the file first (preferably under /workspace/outputs/), then
        call display_media(path="/workspace/outputs/<name>"). Files not routed
        through this tool stay invisible to the user.
        """
        outcome = await surface_sandbox_file(
            backend=backend,
            uploader=uploader,
            user_id=user_id,
            path=path,
            max_bytes=max_bytes,
            workspace_prefix=workspace_prefix,
            content_cache=content_cache,
        )
        if isinstance(outcome, str):
            return outcome
        ref = outcome
        caption = description or ref["name"]
        summary = (
            f"Surfaced {ref['kind']} `{ref['name']}` ({ref['mime']}, "
            f"{ref['size']} bytes) to the user."
        )
        if description:
            summary = f"{summary} Caption: {caption!r}."
        return ToolMessage(
            content=summary,
            name="display_media",
            tool_call_id=runtime.tool_call_id,
            additional_kwargs={"artifacts": [ref]},
        )

    return display_media
