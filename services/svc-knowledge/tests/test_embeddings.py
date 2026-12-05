"""Embedding model bookkeeping: input types, the recorded model, re-indexing."""

from sqlalchemy import select, update

from knowledge_service.config import settings as st
from knowledge_service.db.models import DocumentChunkDB
from knowledge_service.db.session import async_session
from knowledge_service.reindex import count_stale, reindex

DOC = b"# Plan\n\nRevenue targets for the north.\n\n## Hiring\n\nTwo engineers in Hanoi."


async def test_chunks_are_documents_and_searches_are_queries(client, ingest, fakes, identity):
    await ingest("bob", "plan.md", DOC)
    assert fakes["embedder"].input_types == ["document"]
    result = await client.post(
        "/internal/documents/retrieval/semantic",
        json={"query": "engineers in Hanoi"},
        headers=identity.headers("u-bob"),
    )
    assert result.status_code == 200
    assert fakes["embedder"].input_types[-1] == "query"


async def test_each_vector_records_its_model(client, as_user, ingest):
    await ingest("bob", "plan.md", DOC)
    async with async_session() as s:
        models = set((await s.execute(select(DocumentChunkDB.embedding_model))).scalars())
    assert models == {st.EMBEDDING_MODEL}


async def test_reindex_reembeds_only_stale_chunks(client, as_user, ingest):
    await ingest("bob", "plan.md", DOC)
    async with async_session() as s:
        ids = list((await s.execute(select(DocumentChunkDB.id).order_by(DocumentChunkDB.id))).scalars())
        await s.execute(update(DocumentChunkDB).where(DocumentChunkDB.id == ids[0]).values(embedding_model="old-model"))
        await s.commit()
        assert await count_stale(s) == 1

    calls = []

    async def embed(texts):
        calls.append(list(texts))
        return [[0.5] * st.EMBEDDING_DIM for _ in texts]

    assert await reindex(async_session, embed, batch_size=1) == 1
    assert len(calls) == 1
    async with async_session() as s:
        assert await count_stale(s) == 0
        assert await count_stale(s, all_chunks=True) == len(ids)
    assert await reindex(async_session, embed, all_chunks=True, batch_size=1) == len(ids)


def test_input_types_follow_the_model_family(monkeypatch):
    from knowledge_service.adapters.litellm_models import embedding_input_types

    monkeypatch.setattr(st, "EMBEDDING_INPUT_TYPE", None)
    for model, expected in [("voyage-3-large", True), ("text-embedding-3-small", False), ("cohere-embed-v4", True)]:
        monkeypatch.setattr(st, "EMBEDDING_MODEL", model)
        assert embedding_input_types() is expected
    monkeypatch.setattr(st, "EMBEDDING_INPUT_TYPE", False)
    monkeypatch.setattr(st, "EMBEDDING_MODEL", "voyage-3-large")
    assert embedding_input_types() is False
