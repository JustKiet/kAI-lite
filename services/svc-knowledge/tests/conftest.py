"""Test configuration — every DB test runs against `knowledge_test` (pgvector).

Must run before `knowledge_service.config` is imported anywhere: settings are
read once, at import. Storage, the model gateway, the queue and
conversation-service are replaced by in-memory fakes.
"""

import os

os.environ["POSTGRES_DB"] = os.environ.get("TEST_POSTGRES_DB", "knowledge_test")
os.environ["INTERNAL_SIGNING_KEY"] = "t" * 48
os.environ["RUN_INGESTION_CONSUMER_INLINE"] = "false"

import hashlib  # noqa: E402
import math  # noqa: E402
import re  # noqa: E402
from pathlib import Path  # noqa: E402

import httpx  # noqa: E402
import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from dependency_injector import providers  # noqa: E402
from sqlalchemy import text  # noqa: E402

from knowledge_service.identity import Authenticator, GroupMembership, PrincipalRecord, ServiceIdentity  # noqa: E402
from knowledge_service.ports.models import EmbedderPort, SummarizerPort  # noqa: E402
from knowledge_service.ports.queue import IngestionQueuePort  # noqa: E402
from knowledge_service.ports.scopes import ScopeAccessPort  # noqa: E402
from knowledge_service.ports.storage import ObjectStoragePort  # noqa: E402
SERVICE_ROOT = Path(__file__).resolve().parents[1]
ORG = "org-1"
ENG, DESIGN = "g-eng", "g-design"

PEOPLE = {
    # org admin, member of engineering
    "alice": PrincipalRecord(
        user_id="u-alice", organization_id=ORG, org_role="ORG_ADMIN",
        groups=[GroupMembership(group_id=ENG, role="MEMBER")],
    ),
    # engineering group admin
    "bob": PrincipalRecord(
        user_id="u-bob", organization_id=ORG, org_role="MEMBER",
        groups=[GroupMembership(group_id=ENG, role="GROUP_ADMIN")],
    ),
    # plain member, design only
    "carol": PrincipalRecord(
        user_id="u-carol", organization_id=ORG, org_role="MEMBER",
        groups=[GroupMembership(group_id=DESIGN, role="MEMBER")],
    ),
    # another organization entirely
    "dave": PrincipalRecord(user_id="u-dave", organization_id="org-2", org_role="ORG_ADMIN", groups=None),
}


def identity_response(request: httpx.Request) -> httpx.Response:
    if request.url.path == "/me":
        name = request.headers.get("Authorization", "").removeprefix("Bearer ")
        principal = PEOPLE.get(name)
        if principal is None:
            return httpx.Response(401)
        assert "X-Platform-Identity" not in request.headers
        record = principal.model_dump()
        record["id"] = record.pop("user_id")
        record["group_memberships"] = record.pop("groups")
        return httpx.Response(200, json=record)

    assert request.url.path.startswith("/internal/principals/")
    assert "X-Platform-Identity" in request.headers
    assert "Authorization" not in request.headers
    user = request.url.path.removeprefix("/internal/principals/")
    if user == "deactivated":
        return httpx.Response(410)
    for principal in PEOPLE.values():
        if principal.user_id == user:
            return httpx.Response(200, json=principal.model_dump())
    return httpx.Response(404)


class MemoryStorage(ObjectStoragePort):
    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.deleted: list[str] = []

    def presigned_put(self, key, content_type):
        return f"memory://put/{key}"

    def presigned_get(self, key, filename, *, for_service=False):
        endpoint = "worker" if for_service else "get"
        return f"memory://{endpoint}/{key}?filename={filename}"

    async def size(self, key):
        data = self.objects.get(key)
        return None if data is None else len(data)

    async def read(self, key):
        return self.objects[key]

    async def delete(self, key):
        self.deleted.append(key)
        self.objects.pop(key, None)


_WORD = re.compile(r"[a-z0-9]+")


def bag_of_words(text_: str, dim: int = 1024) -> list[float]:
    """Deterministic, similarity-preserving: shared words → closer vectors."""
    vec = [0.0] * dim
    for word in _WORD.findall(text_.lower()):
        vec[int(hashlib.sha1(word.encode()).hexdigest(), 16) % dim] += 1.0
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec] if any(vec) else [1.0 / math.sqrt(dim)] * dim


class FakeEmbedder(EmbedderPort):
    def __init__(self):
        self.calls: list[list[str]] = []
        self.input_types: list[str] = []
        self.fail = False

    async def embed(self, texts, input_type="document"):
        if self.fail:
            raise RuntimeError("gateway down")
        self.calls.append(list(texts))
        self.input_types.append(input_type)
        return [bag_of_words(t) for t in texts]


class FakeSummarizer(SummarizerPort):
    def __init__(self):
        self.fail = False

    async def summarize(self, title, text_):
        if self.fail:
            raise RuntimeError("summary model down")
        return f"Summary of {title}: {text_[:40]}"


class RecordingQueue(IngestionQueuePort):
    def __init__(self):
        self.published: list[str] = []

    async def publish(self, job_id):
        self.published.append(job_id)


class FakeScopes(ScopeAccessPort):
    """Conversation/project ids the given user owns."""

    def __init__(self):
        self.owned: set[tuple[str, str]] = set()

    async def can_use(self, scope_type, scope_id, user_id):
        return (user_id, scope_id) in self.owned


@pytest.fixture(scope="session", autouse=True)
def _migrated_database():
    from knowledge_service.config import settings

    assert settings.POSTGRES_DB.endswith("_test"), "refusing to run against a non-test DB"
    cfg = Config(str(SERVICE_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVICE_ROOT / "src/knowledge_service/db/alembic"))
    command.upgrade(cfg, "head")


@pytest.fixture
async def clean_db():
    from knowledge_service.db.session import engine

    async with engine.begin() as conn:
        await conn.execute(text("TRUNCATE ingestion_jobs, document_chunks, document_pages, documents CASCADE"))
    yield


@pytest.fixture
def as_user():
    return lambda name: {"Authorization": f"Bearer {name}"}


@pytest.fixture
def identity():
    return ServiceIdentity("t" * 48, "wkr-agent")


@pytest.fixture
def fakes():
    return {
        "storage": MemoryStorage(),
        "embedder": FakeEmbedder(),
        "summarizer": FakeSummarizer(),
        "queue": RecordingQueue(),
        "scopes": FakeScopes(),
    }


@pytest.fixture
async def app(clean_db, fakes):
    from knowledge_service.main import create_app

    application = create_app()
    authenticator: Authenticator = application.state.authenticator
    await authenticator.aclose()
    authenticator._client = httpx.AsyncClient(transport=httpx.MockTransport(identity_response))
    c = application.state.container
    overrides = {
        c.storage: fakes["storage"],
        c.embedder: fakes["embedder"],
        c.summarizer: fakes["summarizer"],
        c.ingestion_queue: fakes["queue"],
        c.scope_access: fakes["scopes"],
    }
    for provider, fake in overrides.items():
        provider.override(providers.Object(fake))
    c.pipeline.reset()  # rebuilt with the fakes
    try:
        yield application
    finally:
        await authenticator.aclose()
        for provider in overrides:
            provider.reset_override()
        c.pipeline.reset()


@pytest.fixture
async def client(app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest.fixture
def pipeline(app):
    return app.state.container.pipeline()


@pytest.fixture
def ingest(client, as_user, fakes, pipeline):
    """Upload → PUT → confirm → run the pipeline, as `who`. Returns the document id."""

    async def _ingest(who, filename, data: bytes, scope_type="PERSONAL", scope_id=None, run=True):
        body = {"filename": filename, "content_type": "text/markdown", "size_bytes": len(data), "scope_type": scope_type}
        if scope_id:
            body["scope_id"] = scope_id
        r = await client.post("/ingestion/upload", headers=as_user(who), json=body)
        assert r.status_code == 201, r.text
        job_id = r.json()["job_id"]
        key = r.json()["upload_url"].removeprefix("memory://put/")
        fakes["storage"].objects[key] = data
        r = await client.post(f"/ingestion/{job_id}/confirm", headers=as_user(who))
        assert r.status_code == 200, r.text
        if run:
            assert await pipeline.process(job_id)
        return r.json()["document_id"]

    return _ingest
