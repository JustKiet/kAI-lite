"""Upload → confirm → pipeline. Scope, size and ownership rules on the way in."""

import json

import pytest

from knowledge_service.adapters.jetstream_ingestion import IngestionConsumer
from knowledge_service.types import JobStatus

DOC = b"# Quarterly plan\n\nRevenue targets for the northern region.\n\n## Hiring\n\nTwo engineers in Hanoi."


async def _upload(client, headers, **overrides):
    body = {"filename": "plan.md", "content_type": "text/markdown", "size_bytes": 10, "scope_type": "PERSONAL", **overrides}
    return await client.post("/ingestion/upload", headers=headers, json=body)


async def test_a_document_goes_from_upload_to_searchable(client, as_user, ingest, fakes):
    doc_id = await ingest("bob", "plan.md", DOC)
    detail = (await client.get(f"/documents/{doc_id}", headers=as_user("bob"))).json()
    assert detail["status"] == "COMPLETED" and detail["total_pages"] == 1 and detail["size_bytes"] == len(DOC)
    assert detail["summary"].startswith("Summary of plan.md")
    assert detail["ingestion"]["chunk_count"] == 2  # one per heading
    chunks = (await client.get(f"/documents/{doc_id}/chunks", headers=as_user("bob"))).json()
    assert [c["metadata"] for c in chunks["chunks"]] == [{"H1": "Quarterly plan"}, {"H1": "Quarterly plan", "H2": "Hiring"}]
    pages = (await client.get(f"/documents/{doc_id}/pages/1", headers=as_user("bob"))).json()
    assert "Two engineers" in pages["pages"][0]["content"]
    assert fakes["queue"].published  # confirm queued it


async def test_job_status_is_polled_by_its_owner_only(client, as_user, ingest):
    r = await _upload(client, as_user("bob"))
    job_id = r.json()["job_id"]
    assert (await client.get(f"/ingestion/jobs/{job_id}", headers=as_user("bob"))).json()["status"] == "PENDING"
    assert (await client.get(f"/ingestion/jobs/{job_id}", headers=as_user("carol"))).status_code == 404
    listed = (await client.get("/ingestion/jobs", params={"ids": f"{job_id},nope"}, headers=as_user("bob"))).json()
    assert [j["job_id"] for j in listed["jobs"]] == [job_id]


async def test_confirm_checks_owner_bytes_and_state(client, as_user, fakes):
    r = await _upload(client, as_user("bob"))
    job_id, key = r.json()["job_id"], r.json()["upload_url"].removeprefix("memory://put/")
    assert (await client.post(f"/ingestion/{job_id}/confirm", headers=as_user("carol"))).status_code == 404
    assert (await client.post(f"/ingestion/{job_id}/confirm", headers=as_user("bob"))).status_code == 409  # nothing stored
    fakes["storage"].objects[key] = b"# hi"
    assert (await client.post(f"/ingestion/{job_id}/confirm", headers=as_user("bob"))).status_code == 200
    assert (await client.post(f"/ingestion/{job_id}/confirm", headers=as_user("bob"))).status_code == 409  # once only


async def test_unsupported_and_oversized_files_are_refused_up_front(client, as_user):
    assert (await _upload(client, as_user("bob"), filename="tool.exe")).status_code == 415
    r = await _upload(client, as_user("bob"), size_bytes=200 * 1024 * 1024)
    assert r.status_code == 413 and r.json()["detail"]["code"] == "FILE_TOO_LARGE"


async def test_the_stored_size_is_what_counts(client, as_user, fakes, monkeypatch):
    from knowledge_service.config import settings as st

    monkeypatch.setattr(st, "INGESTION_MAX_FILE_BYTES", 100)
    r = await _upload(client, as_user("bob"), size_bytes=10)  # declared small…
    job_id, key = r.json()["job_id"], r.json()["upload_url"].removeprefix("memory://put/")
    fakes["storage"].objects[key] = b"x" * 500  # …stored big
    assert (await client.post(f"/ingestion/{job_id}/confirm", headers=as_user("bob"))).status_code == 413
    assert key in fakes["storage"].deleted
    assert (await client.get(f"/ingestion/jobs/{job_id}", headers=as_user("bob"))).json()["status"] == "FAILED"


async def test_conversation_uploads_are_capped_per_conversation(client, as_user, ingest, fakes, monkeypatch):
    from knowledge_service.config import settings as st

    fakes["scopes"].owned.add(("u-bob", "c-1"))
    await ingest("bob", "a.md", b"# a" * 30, scope_type="CONVERSATION", scope_id="c-1", run=False)
    monkeypatch.setattr(st, "CONVERSATION_UPLOAD_BYTES_LIMIT", 100)
    r = await _upload(client, as_user("bob"), scope_type="CONVERSATION", scope_id="c-1", size_bytes=50)
    assert r.status_code == 413 and r.json()["detail"]["code"] == "CONVERSATION_UPLOAD_LIMIT"
    assert r.json()["detail"]["current_bytes"] == 90


@pytest.mark.parametrize(
    "who,scope_type,scope_id,status",
    [
        ("bob", "ORG", None, 403),  # not an org admin
        ("alice", "ORG", None, 201),  # org admin, defaults to her org
        ("dave", "ORG", "org-1", 403),  # admin of a different org
        ("alice", "GROUP", "g-eng", 201),  # org admin and member
        ("bob", "GROUP", "g-eng", 201),  # the group's admin
        ("carol", "GROUP", "g-eng", 403),  # not in the group
        ("bob", "GROUP", None, 403),
        ("bob", "CONVERSATION", "c-owned", 201),
        ("bob", "CONVERSATION", "c-someone-elses", 403),  # agensus accepted this
        ("bob", "PROJECT", None, 403),
    ],
)
async def test_upload_scopes(client, as_user, fakes, who, scope_type, scope_id, status):
    fakes["scopes"].owned.add(("u-bob", "c-owned"))
    overrides = {"scope_type": scope_type}
    if scope_id:
        overrides["scope_id"] = scope_id
    r = await _upload(client, as_user(who), **overrides)
    assert r.status_code == status, r.text


async def test_a_failing_extraction_marks_the_job_failed(client, as_user, ingest, pipeline):
    doc_id = await ingest("bob", "broken.pdf", b"%PDF-1.4 definitely not a pdf", run=False)
    jobs_before = (await client.get(f"/documents/{doc_id}", headers=as_user("bob"))).json()["ingestion"]
    assert await pipeline.process(jobs_before["job_id"]) is False
    detail = (await client.get(f"/documents/{doc_id}", headers=as_user("bob"))).json()
    assert detail["status"] == "FAILED" and detail["ingestion"]["error"]


async def test_a_summary_failure_does_not_fail_the_document(client, as_user, ingest, fakes):
    fakes["summarizer"].fail = True
    doc_id = await ingest("bob", "plan.md", DOC)
    detail = (await client.get(f"/documents/{doc_id}", headers=as_user("bob"))).json()
    assert detail["status"] == "COMPLETED" and detail["summary"] is None


async def test_reprocessing_replaces_rather_than_duplicates(client, as_user, ingest, pipeline):
    doc_id = await ingest("bob", "plan.md", DOC)
    job_id = (await client.get(f"/documents/{doc_id}", headers=as_user("bob"))).json()["ingestion"]["job_id"]
    from knowledge_service.services.pipeline import IngestionPipeline

    await IngestionPipeline._run(pipeline, job_id, doc_id, "plan.md", *(await _blob(client, as_user, doc_id)))
    assert (await client.get(f"/documents/{doc_id}/chunks", headers=as_user("bob"))).json()["total"] == 2


async def _blob(client, as_user, doc_id):
    from knowledge_service.db.models import DocumentDB
    from knowledge_service.db.session import async_session

    async with async_session() as s:
        row = await s.get(DocumentDB, doc_id)
        return row.blob_key, row.original_filename, row.content_type


async def test_abandoned_uploads_are_swept(client, as_user, fakes, monkeypatch):
    from knowledge_service.config import settings as st
    from knowledge_service.main import _sweep_abandoned_uploads

    r = await _upload(client, as_user("bob"))
    monkeypatch.setattr(st, "PENDING_UPLOAD_TTL_HOURS", -1)
    await _sweep_abandoned_uploads(client._transport.app.state.container)  # type: ignore[attr-defined]
    assert (await client.get(f"/ingestion/jobs/{r.json()['job_id']}", headers=as_user("bob"))).status_code == 404


# ── the consumer's settlement rules ──────────────────────────────────────


class Message:
    def __init__(self, body: bytes, redelivered=False):
        self.body, self.attempt = body, 2 if redelivered else 1
        self.outcome = None

    async def ack(self):
        self.outcome = "ack"

    async def retry(self):
        self.outcome = "requeue"

    async def reject(self, reason):
        self.outcome = "dead-letter"


@pytest.mark.parametrize(
    "result,redelivered,outcome",
    [(True, False, "ack"), (False, False, "dead-letter"), ("crash", False, "requeue"), ("crash", True, "dead-letter")],
)
async def test_consumer_settlement(result, redelivered, outcome):
    async def process(job_id):
        if result == "crash":
            raise RuntimeError("db down")
        return result

    msg = Message(json.dumps({"job_id": "j"}).encode(), redelivered=redelivered)
    await IngestionConsumer(process).handle(msg)
    assert msg.outcome == outcome


async def test_an_unreadable_message_is_dead_lettered():
    msg = Message(b"not json")
    await IngestionConsumer(lambda j: None).handle(msg)  # type: ignore[arg-type]
    assert msg.outcome == "dead-letter"


def test_job_status_terminality():
    assert JobStatus.COMPLETED.is_terminal and JobStatus.FAILED.is_terminal and not JobStatus.EMBEDDING.is_terminal
