# svc-knowledge

Knowledge owns document uploads, ingestion jobs, page text, vector chunks,
summaries, and retrieval. The Python service retains
the API, Alembic revisions, and 1024-dimensional pgvector index from
`llm-microservice`'s knowledge-service.

## Run in Compose

Set up [Identity and Authelia](../../docs/identity.md) first and fill in the
Agent, Conversation, and Chat settings from the repository's
[environment example](../../.env.example). Set `KNOWLEDGE_DB_PASSWORD` to a
fresh value and configure the [MCP gateway](../../docs/mcp-gateway.md) signing
key. Set `OPENAI_API_KEY` in `.env`: Compose points `LITELLM_BASE_URL` at
`https://api.openai.com/v1` and embeds with `text-embedding-3-small`.

```sh
docker compose -f compose.yaml -f compose.agent.yaml -f compose.conversation.yaml \
  -f compose.chat.yaml -f compose.worker.yaml -f compose.knowledge.yaml \
  up -d --build
curl -fsS http://localhost:8004/health
```

The Knowledge overlay adds a dedicated PostgreSQL 17 instance with pgvector
and Alembic migrations run before the API starts. Knowledge shares the JetStream broker
with the runtime and Versity S3 Gateway with Agent and Conversation. The overlay sets
`KNOWLEDGE_SERVICE_URL` in Chat, Conversation, the worker, and the MCP gateway.
Override it for a separate deployment. The gateway hosts the Documents
connector and calls Knowledge's retrieval API as the acting user.

| Setting | Purpose |
| --- | --- |
| `KNOWLEDGE_PORT` | Local HTTP port, default `8004`. |
| `KNOWLEDGE_S3_BUCKET_NAME` | Bucket for originals, default `knowledge`. Knowledge creates it at startup. |
| `S3_PUBLIC_ENDPOINT`, `S3_WORKER_ENDPOINT` | Endpoints reachable from the desktop and service network respectively. SigV4 signs the hostname the caller uses. |
| `INGESTION_QUEUE`, `INGESTION_PREFETCH` | JetStream work queue (default `ingestion_queue`) and ingestion concurrency (default 2). |
| `INGESTION_MAX_FILE_BYTES`, `CONVERSATION_UPLOAD_BYTES_LIMIT` | Default limits are 100 MiB per upload and 200 MiB per conversation. Confirm checks the stored bytes. |
| `EMBEDDING_MODEL`, `EMBEDDING_INPUT_TYPE` | Default `voyage-3-large` is a 1024-d route. Voyage and Cohere get separate `document` and `query` input types by default. |
| `SUMMARY_ENABLED`, `SUMMARY_MODEL` | Summarization is on by default using `gpt-4o-mini`. Summary failures leave the document searchable. |
| `CORS_ALLOW_ORIGINS` | Comma-separated desktop or browser origins. Knowledge also accepts a JSON array in standalone settings. |

The API runs the ingestion consumer inline by default. For a separate
consumer, set `RUN_INGESTION_CONSUMER_INLINE=false` and run the same image
with `python -m knowledge_service.ingestion` using the API's database,
storage, model, and broker configuration. See the [broker runbook](../../docs/broker.md) for provisioning.

## Auth and visibility

Desktop calls use an Authelia access token after `POST /me/sync`.
Knowledge passes the bearer credential to `svc-identity`'s `GET /me`
for validation and current workspace membership. Internal HTTP routes
require `X-Platform-Identity` signed with the same
`INTERNAL_SIGNING_KEY` as the Go services, with a kAI application user
ID as the acting subject. Knowledge resolves that user's roles and groups
from Identity. Keep the internal routes on the service network.

`PERSONAL`, `PROJECT`, and `CONVERSATION` documents are visible to the
uploader. `GROUP` documents are visible to members of the group, and
`ORG` documents to members of the organization. Knowledge checks project
and conversation ownership in `svc-conversation` before issuing an
upload URL. Only the uploader or an eligible admin can edit or delete a
visible document.

## Verify an upload

1. With a synced user's access token, send `POST /ingestion/upload` with
   `filename`, `content_type`, `size_bytes`, and `scope_type` (start with
   `PERSONAL`). Use a small Markdown file.
2. PUT the exact file bytes at the returned `upload_url` using the same
   content type. Send `POST /ingestion/{job_id}/confirm` to queue ingestion.
3. Poll `GET /ingestion/jobs/{job_id}` for `COMPLETED` and open
   `GET /documents/{document_id}` to verify the saved metadata and summary.
   Use the Documents connector to search the document from an agent.

MarkItDown extracts pages and the consumer chunks, embeds, and summarizes.
PDF extraction preserves page numbers. Scanned pages use the OCR port when
an engine is configured. The default build has no OCR engine. Failed jobs
include the reason and are dead-lettered to `ingestion_queue.dead` by default.

| Area | Routes and tools |
| --- | --- |
| Documents | `GET /documents`, `GET /documents/search?q=…`, `GET/DELETE /documents/{id}` |
| Content and original | `/documents/{id}/summary`, `/pages/{n}`, `/pages?start&end`, `/chunks`, `PATCH /chunks/{chunk_id}`, `/download` |
| Ingestion | `POST /ingestion/upload`, `POST /ingestion/{job_id}/confirm`, `GET /ingestion/jobs`, `GET /ingestion/jobs/{job_id}` |
| Inter-service | `GET /internal/documents/status` for Chat readiness, `GET /internal/documents/by-title` for the worker, `DELETE /internal/documents?scope_type&scope_id` for Conversation scope cleanup |
| Gateway retrieval | Signed POST endpoints under `/internal/documents/retrieval/` for `semantic`, `summary`, `pages`, and `titles`. The gateway exposes these as `retrieve_relevant_documents`, `get_document_summary`, `get_document_pages`, and `search_documents_by_title`. |

## Data and development

For a data migration, restore the Knowledge PostgreSQL database and copy
its S3 originals while preserving object keys, document IDs, and Alembic
revision history. Verify that document and ingestion owner IDs, organization
and group scope IDs, and project and conversation IDs match the migrated
services. Apply any required ID mapping before enabling traffic.
Compose creates an empty database and bucket on a fresh install.

Each chunk records the embedding model. After changing `EMBEDDING_MODEL`,
run `python -m knowledge_service.reindex --dry-run` in the service container
to count stale embeddings, then run without `--dry-run` to replace them.
`--all` re-embeds every chunk. The schema fixes the dimension at 1024.

For local development, copy [the service environment example](.env.example)
to `.env` in this directory and run `make svc-knowledge` from the repository
root. To run `make test-knowledge`, configure access to a disposable
`knowledge_test` database (or set `TEST_POSTGRES_DB` to a database name ending
in `_test`). The test database role must be able to use pgvector and pg_trgm,
or install them in the disposable database. Tests migrate the schema and
truncate the service's tables.
