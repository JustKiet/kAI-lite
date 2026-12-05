"""Visibility, management rights, chunk edits, search, deletes and the internal routes."""

import pytest

from knowledge_service.services.visibility import Viewer
from tests.conftest import ORG, PEOPLE

TEXT = b"# Launch checklist\n\nShip the knowledge base before the offsite."


@pytest.fixture
async def corpus(ingest, fakes):
    fakes["scopes"].owned.add(("u-bob", "c-bob"))
    return {
        "bob_personal": await ingest("bob", "bob-notes.md", TEXT),
        "bob_conversation": await ingest("bob", "bob-chat.md", TEXT, scope_type="CONVERSATION", scope_id="c-bob"),
        "eng_group": await ingest("bob", "eng-runbook.md", b"# Runbook\n\nRestart the ingestion consumer.", scope_type="GROUP", scope_id="g-eng"),
        "org_wide": await ingest("alice", "handbook.md", b"# Handbook\n\nVacation policy and expenses.", scope_type="ORG"),
    }


@pytest.mark.parametrize(
    "who,visible",
    [
        ("bob", {"bob_personal", "bob_conversation", "eng_group", "org_wide"}),
        ("alice", {"eng_group", "org_wide"}),  # an org admin does not see bob's personal docs
        ("carol", {"org_wide"}),
        ("dave", set()),  # another organization
    ],
)
async def test_visibility(client, as_user, corpus, who, visible):
    listed = {d["id"] for d in (await client.get("/documents", headers=as_user(who))).json()["documents"]}
    assert listed == {corpus[k] for k in visible}
    for key, doc_id in corpus.items():
        status = (await client.get(f"/documents/{doc_id}", headers=as_user(who))).status_code
        assert status == (200 if key in visible else 404), (who, key)  # existence not disclosed


async def test_scope_filters(client, as_user, corpus):
    r = await client.get("/documents", params={"scope_type": "CONVERSATION", "scope_id": "c-bob"}, headers=as_user("bob"))
    assert [d["id"] for d in r.json()["documents"]] == [corpus["bob_conversation"]]
    r = await client.get("/documents", params={"ids": f"{corpus['org_wide']},{corpus['bob_personal']}"}, headers=as_user("carol"))
    assert [d["id"] for d in r.json()["documents"]] == [corpus["org_wide"]]


async def test_title_search_respects_visibility(client, as_user, corpus):
    names = lambda r: sorted(d["title"] for d in r.json()["documents"])  # noqa: E731
    assert names(await client.get("/documents/search", params={"q": "b"}, headers=as_user("bob"))) == [
        "bob-chat.md", "bob-notes.md", "eng-runbook.md", "handbook.md"
    ]
    assert names(await client.get("/documents/search", params={"q": "b"}, headers=as_user("carol"))) == ["handbook.md"]
    assert names(await client.get("/documents/search", params={"q": "100%_"}, headers=as_user("bob"))) == []


@pytest.mark.parametrize(
    "who,key,status",
    [
        ("bob", "bob_personal", 200),  # owner
        ("alice", "bob_personal", 404),  # agensus let an org admin edit any document
        ("alice", "org_wide", 200),
        ("bob", "org_wide", 403),  # can see, cannot manage
        ("alice", "eng_group", 200),  # org admin
        ("carol", "eng_group", 404),
    ],
)
async def test_chunk_edits_need_management_rights(client, as_user, corpus, fakes, who, key, status):
    doc_id = corpus[key]
    owner = "alice" if key == "org_wide" else "bob"
    chunk = (await client.get(f"/documents/{doc_id}/chunks", headers=as_user(owner))).json()["chunks"][0]
    r = await client.patch(f"/documents/{doc_id}/chunks/{chunk['id']}", headers=as_user(who), json={"text": "edited text"})
    assert r.status_code == status, r.text
    if status == 200:
        assert fakes["embedder"].calls[-1] == ["edited text"]  # re-embedded


async def test_an_edit_whose_embedding_fails_changes_nothing(client, as_user, corpus, fakes):
    doc_id = corpus["bob_personal"]
    chunk = (await client.get(f"/documents/{doc_id}/chunks", headers=as_user("bob"))).json()["chunks"][0]
    fakes["embedder"].fail = True
    r = await client.patch(f"/documents/{doc_id}/chunks/{chunk['id']}", headers=as_user("bob"), json={"text": "new"})
    assert r.status_code == 502
    fakes["embedder"].fail = False
    again = (await client.get(f"/documents/{doc_id}/chunks", headers=as_user("bob"))).json()["chunks"][0]
    assert again["text"] == chunk["text"]


async def test_semantic_search_finds_visible_completed_chunks(app, corpus, ingest):
    from knowledge_service.adapters.sqlalchemy_repositories import (
        SQLAlchemyDocumentRepository,
        SQLAlchemyIngestionJobRepository,
    )
    from knowledge_service.db.session import async_session
    from knowledge_service.services.documents import DocumentService

    pending = await ingest("bob", "pending.md", b"# Restart\n\nRestart the ingestion consumer now.", run=False)
    c = app.state.container
    async with async_session() as s:
        svc = DocumentService(SQLAlchemyDocumentRepository(s), SQLAlchemyIngestionJobRepository(s), c.storage(), c.embedder())
        bob = await svc.search(_viewer("bob"), "restart the ingestion consumer", 3)
        carol = await svc.search(_viewer("carol"), "restart the ingestion consumer", 3)
    assert bob[0].document_id == corpus["eng_group"] and bob[0].score > 0.5
    assert pending not in {h.document_id for h in bob}  # not searchable until COMPLETED
    assert corpus["eng_group"] not in {h.document_id for h in carol}


def _viewer(name):
    return Viewer.of(PEOPLE[name])


async def test_delete_needs_management_rights_and_removes_the_original(client, as_user, corpus, fakes):
    assert (await client.delete(f"/documents/{corpus['org_wide']}", headers=as_user("bob"))).status_code == 403
    assert (await client.delete(f"/documents/{corpus['bob_personal']}", headers=as_user("bob"))).status_code == 204
    assert (await client.get(f"/documents/{corpus['bob_personal']}", headers=as_user("bob"))).status_code == 404
    assert any("bob-notes.md" in k for k in fakes["storage"].deleted)


async def test_download_url_for_visible_documents(client, as_user, corpus, identity):
    r = await client.get(f"/documents/{corpus['org_wide']}/download", headers=as_user("carol"))
    assert r.status_code == 200 and r.json()["filename"] == "handbook.md"
    assert r.json()["url"].startswith("memory://get/")
    r = await client.get(f"/documents/{corpus['org_wide']}/download", headers=identity.headers("u-carol"))
    assert r.status_code == 200 and r.json()["url"].startswith("memory://worker/")
    assert (await client.get(f"/documents/{corpus['bob_personal']}/download", headers=as_user("carol"))).status_code == 404


async def test_page_ranges_are_validated(client, as_user, corpus):
    doc_id = corpus["bob_personal"]
    assert (await client.get(f"/documents/{doc_id}/pages", params={"start": 3, "end": 1}, headers=as_user("bob"))).status_code == 400
    assert (await client.get(f"/documents/{doc_id}/pages", params={"start": 1, "end": 500}, headers=as_user("bob"))).status_code == 400


# ── internal routes ──────────────────────────────────────────────────────


async def test_internal_routes_refuse_a_users_own_token(client, as_user, corpus):
    for method, path in (("GET", "/internal/documents/status?ids=x"), ("DELETE", "/internal/documents?scope_type=CONVERSATION&scope_id=c")):
        assert (await client.request(method, path, headers=as_user("bob"))).status_code == 403


async def test_invalid_bearer_does_not_fall_back_to_a_signed_service_identity(client, identity):
    headers = identity.headers("u-bob") | {"Authorization": "Bearer invalid"}
    assert (await client.get("/documents", headers=headers)).status_code == 401


async def test_signed_calls_require_an_active_acting_user(client, identity):
    assert (await client.get("/documents", headers=identity.headers())).status_code == 401
    response = await client.get("/documents", headers=identity.headers("deactivated"))
    assert response.status_code == 403 and response.json()["detail"]["code"] == "ACCOUNT_DEACTIVATED"
    response = await client.get("/documents", headers=identity.headers("unknown"))
    assert response.status_code == 401 and response.json()["detail"]["code"] == "SYNC_REQUIRED"


async def test_status_and_title_lookup_act_for_the_user(client, identity, corpus, ingest):
    pending = await ingest("bob", "draft.md", TEXT, run=False)
    r = await client.get("/internal/documents/status", params={"ids": f"{corpus['bob_personal']},{pending}"}, headers=identity.headers("u-bob"))
    assert {d["id"]: d["status"] for d in r.json()["documents"]} == {corpus["bob_personal"]: "COMPLETED", pending: "QUEUED"}
    r = await client.get("/internal/documents/status", params={"ids": corpus["bob_personal"]}, headers=identity.headers("u-carol"))
    assert r.json()["documents"] == []
    r = await client.get("/internal/documents/by-title", params={"title": "HANDBOOK.md"}, headers=identity.headers("u-carol"))
    assert r.status_code == 200 and r.json()["id"] == corpus["org_wide"]


async def test_a_deleted_conversation_takes_its_documents(client, identity, as_user, corpus):
    r = await client.delete("/internal/documents", params={"scope_type": "CONVERSATION", "scope_id": "c-bob"}, headers=identity.headers("u-bob"))
    assert r.json() == {"deleted": 1}
    assert (await client.get(f"/documents/{corpus['bob_conversation']}", headers=as_user("bob"))).status_code == 404
    # another user cannot delete bob's scope by naming it
    r = await client.delete("/internal/documents", params={"scope_type": "CONVERSATION", "scope_id": "c-bob"}, headers=identity.headers("u-carol"))
    assert r.json() == {"deleted": 0}
    r = await client.delete("/internal/documents", params={"scope_type": "ORG", "scope_id": ORG}, headers=identity.headers("u-alice"))
    assert r.status_code == 400
