"""Acting-user port for the Documents connector. A deployment supplies the adapter."""

from collections.abc import Callable
from typing import Annotated, Any, NotRequired, Protocol, TypedDict

from fastmcp.tools.function_tool import FunctionTool
from pydantic import Field


class DocumentHit(TypedDict):
    document_id: str
    document_title: str
    chunk_index: int
    text: str
    score: float


class DocumentMatch(TypedDict):
    id: str
    title: str
    total_pages: int
    status: str | None


class DocumentPage(TypedDict):
    page_number: int
    content: str


class DocumentPages(TypedDict):
    document_id: str
    title: str
    total_pages: int | None
    pages: list[DocumentPage]
    next_page: NotRequired[int]


class MissingDocument(TypedDict):
    error: str
    pages: list[DocumentPage]


class KnowledgePort(Protocol):
    """Enforce the acting user's document scope on every read and search."""

    async def retrieve_relevant_documents(self, user_id: str, query: str) -> list[DocumentHit]:
        """Return semantic hits from visible documents, ordered by relevance."""
        ...

    async def get_document_summary(self, user_id: str, document_id_or_name: str) -> str | None:
        """Resolve a visible ID or exact title and return its stored summary."""
        ...

    async def get_document_pages(self, user_id: str, document_id_or_name: str, *, page_number: int | None,
                                 start_page: int | None, end_page: int | None) -> DocumentPages | MissingDocument:
        """Read at most 30 pages, with a soft 60,000-character cap and a continuation page."""
        ...

    async def search_documents_by_title(self, user_id: str, query: str) -> list[DocumentMatch]:
        """Return up to 20 visible case-insensitive title matches with ingestion status."""
        ...


DocumentReference = Annotated[str, Field(description="A visible document ID or exact title.")]


def knowledge_tools(port: KnowledgePort, acting_user: Callable[[], str]) -> tuple[FunctionTool, ...]:
    async def retrieve_relevant_documents(query: str) -> list[DocumentHit]:
        """Search the user's documents for passages that answer the query."""
        return await port.retrieve_relevant_documents(acting_user(), query)

    async def get_document_summary(document_id_or_name: DocumentReference) -> str | None:
        """Get a document's summary without reading its pages."""
        return await port.get_document_summary(acting_user(), document_id_or_name)

    async def get_document_pages(document_id_or_name: DocumentReference, page_number: int | None = None,
                                 start_page: int | None = None, end_page: int | None = None) -> dict[str, Any]:
        """Read one page or an inclusive page range. Use next_page to continue a bounded result."""
        if page_number is not None:
            start_page, end_page = None, None
        return await port.get_document_pages(acting_user(), document_id_or_name, page_number=page_number,
                                              start_page=start_page, end_page=end_page)

    async def search_documents_by_title(query: str) -> list[DocumentMatch]:
        """Find documents whose title contains the query, ignoring case."""
        return await port.search_documents_by_title(acting_user(), query)

    return tuple(FunctionTool.from_function(fn) for fn in (
        retrieve_relevant_documents, get_document_summary, get_document_pages, search_documents_by_title,
    ))
