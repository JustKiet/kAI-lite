"""Mentioned documents reach the model; uploads reach the sandbox; search
results become DOCUMENT citations."""

import json
from types import SimpleNamespace

from langchain_core.messages import ToolMessage

from agent_worker.adapters.deepagents_agent import extract_document_citations, handle_update_message
from agent_worker.context.documents import CTX_ERROR, CTX_PAGE, CTX_PAGE_RANGE, CTX_SUMMARY, resolve_document_mentions
from agent_worker.ports.knowledge import DocumentNotFound, KnowledgeDocument, KnowledgePort
from agent_worker.sandbox.conversation_files import ConversationFilesLoader
from agent_worker.types import CitationType, DocumentMention, LLMEventType, ToolsetConnection


class Knowledge(KnowledgePort):
    def __init__(self):
        self.docs = {
            "d1": {"title": "plan.pdf", "summary": "A plan.", "pages": {1: "intro", 2: "budget", 3: "risks"}},
            "d2": {"title": "empty.md", "summary": None, "pages": {}},
        }
        self.downloads: list[str] = []

    async def summary(self, document_id, user_id):
        if document_id not in self.docs:
            raise DocumentNotFound(document_id)
        d = self.docs[document_id]
        return d["title"], d["summary"]

    async def pages(self, document_id, start, end, user_id):
        if document_id not in self.docs:
            raise DocumentNotFound(document_id)
        return [(n, t) for n, t in sorted(self.docs[document_id]["pages"].items()) if start <= n <= end]

    async def find_by_title(self, title, user_id):
        for doc_id, d in self.docs.items():
            if d["title"].lower() == title.lower():
                return KnowledgeDocument(id=doc_id, title=d["title"])
        return None

    async def conversation_documents(self, conversation_id, user_id):
        return []

    async def download(self, document_id, user_id):
        self.downloads.append(document_id)
        return f"bytes of {document_id}".encode()


def _m(doc_id, kind="summary", **kw):
    return DocumentMention(document_id=doc_id, document_name=f"name-{doc_id}", mention_type=kind, **kw)


async def test_structured_mentions_inject_summary_page_and_range():
    items = await resolve_document_mentions(
        Knowledge(), "u", [_m("d1"), _m("d1", "page", page_number=2), _m("d1", "page_range", start_page=1, end_page=3)], ""
    )
    assert [i.context_name for i in items] == [CTX_SUMMARY, CTX_PAGE, CTX_PAGE_RANGE]
    assert "A plan." in items[0].content and "budget" in items[1].content
    assert "--- Page 3 ---\nrisks" in items[2].content and items[2].query == "@name-d1:1-3"


async def test_failures_become_notes_the_model_can_relay():
    items = await resolve_document_mentions(
        Knowledge(), "u", [_m("d2"), _m("d1", "page", page_number=9), _m("gone")], ""
    )
    assert [i.context_name for i in items] == [CTX_ERROR] * 3
    assert "No summary" in items[0].content and "Page not found" in items[1].content and "not found" in items[2].content


async def test_oversized_ranges_are_refused(monkeypatch):
    from agent_worker.context import documents

    monkeypatch.setattr(documents, "count_tokens", lambda text: 10**6)
    [item] = await resolve_document_mentions(Knowledge(), "u", [_m("d1", "page_range", start_page=1, end_page=3)], "")
    assert item.context_name == CTX_ERROR and "shorter range" in item.content


async def test_typed_mentions_resolve_by_title():
    items = await resolve_document_mentions(Knowledge(), "u", [], 'compare @plan.pdf:2 with @"missing doc"')
    assert [i.context_name for i in items] == [CTX_PAGE, CTX_ERROR]
    assert "budget" in items[0].content and "no document with that name" in items[1].content


# ── uploads → /workspace/uploads ────────────────────────────────────────


class Backend:
    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.commands: list[str] = []

    async def adownload_files(self, paths):
        return [SimpleNamespace(content=self.files.get(p), error=None if p in self.files else "missing") for p in paths]

    async def aupload_files(self, files):
        self.files.update(dict(files))
        return [SimpleNamespace(path=p, error=None) for p, _ in files]

    async def aexecute(self, command):
        self.commands.append(command)


async def test_uploads_sync_once_then_follow_deletions():
    knowledge, backend = Knowledge(), Backend()
    loader = ConversationFilesLoader(knowledge)
    docs = [KnowledgeDocument(id="d1", title="Q3 plan.pdf", updated_at="t1"), KnowledgeDocument(id="d2", title="data.csv", updated_at="t1")]
    assert sorted(await loader.sync(docs, "u", backend)) == ["Q3_plan.pdf", "data.csv"]
    assert backend.files["/workspace/uploads/Q3_plan.pdf"] == b"bytes of d1"
    await loader.sync(docs, "u", backend)
    assert knowledge.downloads == ["d1", "d2"]  # unchanged files are not fetched again
    assert await loader.sync(docs[:1], "u", backend) == ["Q3_plan.pdf"]
    assert any("rm -f" in c and "data.csv" in c for c in backend.commands)


# ── DOCUMENT citations ───────────────────────────────────────────────────

HITS = [
    {"document_id": "d1", "document_title": "plan.pdf", "chunk_index": 0, "text": "Revenue up.", "score": 0.9},
    {"document_id": "d1", "document_title": "plan.pdf", "chunk_index": 3, "text": "Costs down.", "score": 0.8},
    {"document_id": "d2", "document_title": "notes.md", "chunk_index": 1, "text": "x" * 1_000, "score": 0.7},
]


def test_one_citation_per_document_with_a_snippet():
    cites = extract_document_citations(json.dumps(HITS))
    assert [(c.citation_type, c.title, c.source) for c in cites] == [
        (CitationType.DOCUMENT, "plan.pdf", "d1"),
        (CitationType.DOCUMENT, "notes.md", "d2"),
    ]
    assert len(cites[1].content) == 300
    assert extract_document_citations("not json") == []


def test_the_documents_connector_search_emits_citations():
    docs = ToolsetConnection(connector_id="c", slug="documents", name="Documents", url="http://k/mcp/documents", auth="builtin")
    events = handle_update_message(
        ToolMessage(content=json.dumps(HITS), tool_call_id="t", name="documents_retrieve_relevant_documents"),
        {"documents_retrieve_relevant_documents": docs},
    )
    assert [e.type for e in events] == [LLMEventType.CITATIONS, LLMEventType.TOOL_RESULT]
