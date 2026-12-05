from typing import Annotated

import httpx
from fastmcp.exceptions import ToolError
from fastmcp.tools.function_tool import FunctionTool
from pydantic import BaseModel, Field

from outbound import ConnectorTransport

SEARCH_URL = httpx.URL("https://api.exa.ai/search")


class SearchSource(BaseModel):
    title: str
    url: str
    content: str


class SearchResult(BaseModel):
    message: str
    sources: list[SearchSource] = Field(default_factory=list)


def exa_tools(key: str) -> tuple[FunctionTool, ...]:
    async def exa_web_search(query: Annotated[str, Field(description="The search query string.")]) -> SearchResult:
        """Search the web using EXA and return summaries with source URLs."""
        if not query.strip():
            return SearchResult(message="Empty query provided.")
        request = {"query": query, "type": "auto", "contents": {"summary": True, "maxAgeHours": 2}}
        transport = ConnectorTransport(SEARCH_URL, trusted=False)
        try:
            async with httpx.AsyncClient(timeout=15, transport=transport, trust_env=False) as client:
                response = await client.post(SEARCH_URL, headers={"x-api-key": key}, json=request)
        except (httpx.RequestError, OSError, TimeoutError):
            raise ToolError("EXA search could not be reached") from None
        if response.status_code != 200:
            raise ToolError(f"EXA search returned HTTP {response.status_code}")
        try:
            rows = response.json().get("results", [])
            sources, summaries = [], []
            for row in rows:
                title, url, summary = row.get("title") or "No Title", row.get("url") or "", row.get("summary") or ""
                summaries.append(f"---\nTitle: {title}\nURL: {url}\nContent: {summary}\n---\n\n")
                sources.append(SearchSource(title=title, url=url, content=summary[:100]))
        except (AttributeError, TypeError, ValueError):
            raise ToolError("EXA search returned an invalid response") from None
        message = "Summaries:\n\n" + "".join(summaries) if sources else "No results found for the query."
        return SearchResult(message=message, sources=sources)

    return (FunctionTool.from_function(exa_web_search),)
