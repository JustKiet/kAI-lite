"""Markdown chunking (agensus `aws/shared/chunker.py`).

Split on headings; when that yields a single oversized chunk (a document with
few or no headings), fall back to recursive character splitting.
"""

from __future__ import annotations

from langchain_text_splitters import MarkdownHeaderTextSplitter, RecursiveCharacterTextSplitter

_HEADERS = [("#", "H1"), ("##", "H2"), ("###", "H3"), ("####", "H4")]


class MarkdownChunker:
    def __init__(self, fallback_chunk_size: int = 5_000, fallback_chunk_overlap: int = 1_000) -> None:
        self._headers = MarkdownHeaderTextSplitter(_HEADERS)
        self._fallback_size = fallback_chunk_size
        self._fallback = RecursiveCharacterTextSplitter(
            chunk_size=fallback_chunk_size, chunk_overlap=fallback_chunk_overlap
        )

    def chunk(self, text: str) -> list[tuple[str, dict]]:
        docs = self._headers.split_text(text)
        oversized = [d for d in docs if len(d.page_content) > self._fallback_size]
        if len(docs) == 1 and oversized:
            docs = self._fallback.create_documents([text])
        elif oversized:
            # A long headed section is split further, keeping its headings.
            split = []
            for d in docs:
                if len(d.page_content) > self._fallback_size:
                    split += self._fallback.create_documents([d.page_content], metadatas=[d.metadata])
                else:
                    split.append(d)
            docs = split
        return [(d.page_content, dict(d.metadata)) for d in docs if d.page_content.strip()]
