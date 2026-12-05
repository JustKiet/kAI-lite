"""Extraction keeps real page numbers and retrieval honors document visibility."""

import pytest

from knowledge_service.adapters.extractor import MarkItDownExtractor
from knowledge_service.services import retrieval
from knowledge_service.services.chunker import MarkdownChunker


def two_page_pdf(*texts: str) -> bytes:
    """A minimal valid PDF, one text line per page."""
    objects = ["<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{3 + i * 2} 0 R" for i in range(len(texts)))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {len(texts)} >>")
    font_id = 3 + len(texts) * 2
    for i, t in enumerate(texts):
        content_id = 4 + i * 2
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content_id} 0 R "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>"
        )
        stream = f"BT /F1 18 Tf 72 700 Td ({t}) Tj ET"
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    objects.append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out, offsets = b"%PDF-1.4\n", []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def test_pdf_pages_keep_their_numbers():
    doc = MarkItDownExtractor().extract(two_page_pdf("Alpha first page", "Beta second page"), "x.pdf", "application/pdf")
    assert doc.document_type == "pdf" and len(doc.pages) == 2
    assert "Alpha" in doc.pages[0] and "Beta" in doc.pages[1]


def test_markdown_and_unsupported_files():
    doc = MarkItDownExtractor().extract(b"# Title\n\nBody text", "notes.md", "text/markdown")
    assert doc.pages == ["# Title\n\nBody text"] and doc.document_type == "md"
    with pytest.raises(ValueError):
        MarkItDownExtractor().extract(b"MZ", "tool.exe", None)
    with pytest.raises(ValueError):
        MarkItDownExtractor().extract(b"   ", "empty.txt", "text/plain")


def test_chunker_splits_headings_and_long_sections():
    text = "# A\n\n" + ("word " * 2_000) + "\n\n# B\n\nshort"
    chunks = MarkdownChunker().chunk(text)
    assert len(chunks) >= 3 and chunks[-1] == ("short", {"H1": "B"})
    assert all(len(t) <= 5_000 for t, _ in chunks)


@pytest.fixture
def retrieve(client, identity):
    async def request(user, operation, **body):
        response = await client.post(
            f"/internal/documents/retrieval/{operation}", headers=identity.headers(user), json=body
        )
        assert response.status_code == 200, response.text
        return response.json()

    return request


@pytest.fixture
async def docs(ingest):
    return {
        "eng": await ingest("bob", "eng-runbook.md", b"# Runbook\n\nRestart the ingestion consumer.", scope_type="GROUP", scope_id="g-eng"),
        "mine": await ingest("carol", "carol.md", b"# Carol\n\nPrivate notes about the offsite."),
    }


async def test_semantic_search_respects_the_callers_visibility(docs, retrieve):
    query = "restart the ingestion consumer"
    hits = await retrieve("u-bob", "semantic", query=query)
    assert hits[0]["document_id"] == docs["eng"] and hits[0]["document_title"] == "eng-runbook.md"
    hits = await retrieve("u-carol", "semantic", query=query)
    assert docs["eng"] not in {hit["document_id"] for hit in hits}


async def test_summary_and_pages_by_id_or_title(docs, retrieve):
    assert (await retrieve("u-carol", "summary", document_id_or_name="carol.md")).startswith("Summary of carol.md")
    pages = await retrieve("u-carol", "pages", document_id_or_name=docs["mine"], page_number=1)
    assert pages["pages"][0]["content"].startswith("# Carol")
    assert (await retrieve("u-carol", "pages", document_id_or_name="eng-runbook.md"))["pages"] == []
    assert await retrieve("u-carol", "summary", document_id_or_name=docs["eng"]) is None


async def test_page_reads_are_bounded(ingest, retrieve, monkeypatch):
    monkeypatch.setattr(retrieval, "MAX_PAGES_PER_CALL", 2)
    from sqlalchemy import update

    from knowledge_service.db.models import DocumentDB, DocumentPageDB
    from knowledge_service.db.session import async_session

    doc_id = await ingest("bob", "long.md", b"# Long\n\nbody")
    async with async_session() as session:
        session.add_all(
            DocumentPageDB(id=f"p{n}", document_id=doc_id, page_number=n, content=f"page {n}") for n in range(2, 6)
        )
        await session.execute(update(DocumentDB).where(DocumentDB.id == doc_id).values(total_pages=5))
        await session.commit()
    out = await retrieve("u-bob", "pages", document_id_or_name=doc_id)
    assert [page["page_number"] for page in out["pages"]] == [1, 2] and out["next_page"] == 3


async def test_retrieval_title_search(docs, retrieve):
    rows = await retrieve("u-bob", "titles", query="runbook")
    assert [document["title"] for document in rows] == ["eng-runbook.md"]
    assert await retrieve("u-carol", "titles", query="runbook") == []


async def test_retrieval_requires_signed_service_and_knowledge_has_no_mcp_mount(client, as_user, identity):
    path = "/internal/documents/retrieval/semantic"
    query = {"query": "anything"}
    assert (await client.post(path, json=query)).status_code == 401
    assert (await client.post(path, json=query, headers=as_user("bob"))).status_code == 403
    assert (await client.post("/mcp/documents/", headers=identity.headers("u-bob"))).status_code == 404
