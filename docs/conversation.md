# Conversation Service

`svc-conversation` is the Go port of the Python Conversation Service. It owns private conversations and project folders, ordered messages, run settlement, sandbox bindings, and artifact metadata. PostgreSQL stores the transcript and checkpoint log. Versity S3 Gateway stores artifact bytes. Chat still streams live replies, and the Worker still publishes durable checkpoints.

## Local setup

1. Complete [Identity setup](identity.md). Use the shared S3 settings in `.env.example`. Generate independent hex values with `openssl rand -hex 32` for `CONVERSATION_DB_PASSWORD` and `CONVERSATION_RABBITMQ_PASSWORD` and add them to your local environment file.
2. From the repository root, start the Conversation overlay.

   ```sh
   docker compose -f compose.yaml -f compose.conversation.yaml up -d --build
   curl -fsS http://127.0.0.1:8001/health
   ```

The overlay provisions the dedicated `conversation` database and role on the existing PostgreSQL instance. It shares Versity with the Agent overlay and creates the separate `conversation-artifacts` bucket. To run both service overlays in the same Compose project, pass both `-f compose.agent.yaml` and `-f compose.conversation.yaml` with the base file. See the [SeaweedFS migration instructions](agent.md#replacing-seaweedfs) for existing deployments.

| Setting | Default or purpose |
| --- | --- |
| `CONVERSATION_PORT` | Loopback HTTP port `8001`. A host-run binary reads `CONVERSATION_ADDR` for its bind address. |
| `CONVERSATION_MODE` | `all` runs the API and one consumer. With `api`, deploy a separate `consumer` process against the same database and broker. Run one checkpoint consumer per queue to preserve delivery order. |
| `CONVERSATION_RABBITMQ_USER` and `CONVERSATION_RABBITMQ_PASSWORD` | Credentials for the overlay broker. The default user is `conversation`. |
| `CONVERSATION_AMQP_URL` | Optional external broker, including the matching vhost. Set the same broker and vhost on the Worker. |
| `CHECKPOINT_QUEUE` and `SANDBOX_CLEANUP_QUEUE` | Default to `checkpoint_queue` and `sandbox_cleanup_queue`. `CHECKPOINT_PREFETCH` defaults to `16`. |
| `CONVERSATION_S3_BUCKET_NAME` | Defaults to `conversation-artifacts`. `S3_PUBLIC_ENDPOINT` signs browser PUTs and GETs. `S3_WORKER_ENDPOINT` signs Worker PUTs. Both hosts must be reachable by their callers. |
| `KNOWLEDGE_SERVICE_URL` | Enables signed cleanup of conversation and project uploads. The [Knowledge overlay](../services/svc-knowledge/README.md) sets it automatically. |
| `HISTORY_MAX_LIMIT` | Caps plain replay at `500` messages by default. |
| `ACTIVE_RUN_WINDOW_SECONDS` | Defaults to `2400` seconds. This filters the active run shown in the UI. The settlement endpoint uses the durable run state. |
| `CONVERSATION_UPLOAD_BYTES_LIMIT` | Caps the multipart file body at `209715200` bytes by default. Presigned PUTs go directly to object storage. |

Set `CONVERSATION_SERVICE_URL` in Chat, Worker, and Knowledge to the reachable address of the Go API. Use the same platform signing key across services. The desktop uses Authelia access tokens. Chat, Worker, and Knowledge use `X-Platform-Identity` with an acting application user ID. Route desktop traffic for `/conversations`, `/projects`, and `/blobs` through the gateway. Keep `/internal/*` on the service network. Set `CORS_ALLOW_ORIGINS` for browser origins outside the desktop defaults.

## HTTP and queue contracts

| Routes | Behavior |
| --- | --- |
| `GET/POST /conversations` and `GET/PATCH/DELETE /conversations/{id}` | Private conversation CRUD, optional project association, and the latest active run on list and detail. |
| `GET/POST /conversations/{id}/messages` | Bounded worker replay in oldest-first order and message creation. Writing a user message with a new `run_id` registers its run in the same transaction. Retrying that write returns the existing user turn. |
| `GET /conversations/{id}/messages/rich` | Renderable history with content blocks, citations, and current artifact URLs. |
| `GET /conversations/{id}/turns/settled` and `POST /conversations/{id}/truncate` | Wait for earlier turns before replay. Truncation returns affected run IDs and leaves tombstones so late completions cannot bring deleted turns back. |
| `GET/POST /projects` and `GET/PATCH/DELETE /projects/{id}` | Private folders. Deleting a folder detaches its conversations and requests Knowledge cleanup for the project scope. |
| `POST /blobs`, `POST /blobs/upload-url`, and `POST /blobs/{id}/confirm` | Direct or presigned upload. Confirmation checks ownership and verifies the object before marking it active. |
| `GET /internal/scopes/{scope_type}/{id}/access` and `GET/PUT /internal/conversations/{id}/sandbox` | Signed, owner-scoped Knowledge access checks and Worker sandbox bindings. |

The consumer keys checkpoints by `(run_id, seq)` and acknowledges a completion after committing its message rows and settlement state. An error settles a run without adding assistant output. A stopped run can keep its partial response. Malformed payloads are rejected and go to the dead-letter queue when the broker queue has dead-lettering configured. A malformed payload with a recoverable run ID can settle that run as failed. Fresh queues use the legacy `llm_dlx` exchange and `.dead` queue suffix. Existing queues keep their original arguments when reused.

## Migrating an existing deployment

1. Rehearse with a fresh destination database, bucket, and isolated broker queues. Upgrade a restored Python database through Alembic revision `0004_unsettled_runs_index` before importing it. The Go schema matches that layout. Its startup SQL can provision a fresh database or open an existing database at that revision.
2. Validate the old application user IDs against `svc-identity` before deciding whether mapping is needed. If IDs changed, remap owners in projects, conversations, runs, checkpoints, and blob metadata, including shared blob user IDs. Keep object keys aligned with `blob_metadata.blob_name` even when ownership IDs change. Preserve conversation, project, message, run, and blob IDs so client, Worker, and Knowledge references still resolve.
3. Copy the MinIO objects to the destination S3 bucket using their full keys. Transfer `project_folders`, `conversations`, `conversation_messages`, `runs`, `checkpoints`, and `blob_metadata`. Load projects and conversations before their dependent rows. Preserve turn counters, ordering columns, JSON metadata, and settlement timestamps. Restart any in-progress presigned uploads after cutover so they use the destination signer.
4. Verify a private conversation, a continued turn, a stopped response, rich artifact download, and scoped deletion against the rehearsal. For final cutover, pause Chat writes and Worker producers, drain or account for the old checkpoint queue, stop the old consumer, and complete the data copy. Switch the gateway, HTTP callers, and consumer together, then resume producers. Keep a coordinated database, bucket, and queue rollback point.

## Development and verification

Gin serves the HTTP routes. Ent generates the folder, conversation, and blob metadata clients. The embedded PostgreSQL SQL provisions the legacy layout and implements the atomic run operations. Regenerate the client with Go 1.25 after editing the Ent schemas.

```sh
go generate ./services/svc-conversation/internal/ent
go test ./...
go vet ./...
```

To run the end-to-end test, supply a disposable PostgreSQL database, RabbitMQ broker, and S3 bucket using `CONVERSATION_TEST_DATABASE_URL`, `CONVERSATION_TEST_AMQP_URL`, `CONVERSATION_TEST_S3_ENDPOINT`, `CONVERSATION_TEST_S3_BUCKET`, `CONVERSATION_TEST_S3_ACCESS_KEY`, and `CONVERSATION_TEST_S3_SECRET_KEY`. Optionally set `CONVERSATION_TEST_S3_PUBLIC_ENDPOINT` to a second reachable hostname to exercise separate signers. The test creates and drops its PostgreSQL schema and uses unique test queues and artifact keys.

```sh
go test -count=1 -run TestConversationAgainstPostgresRabbitMQAndS3 ./services/svc-conversation/internal/app
```
