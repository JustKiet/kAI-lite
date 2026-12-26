# Chat Service

`svc-chat` ports the Python Chat gateway to Go. Gin authenticates requests and serves SSE. Ent owns the expiring run-to-user mapping in a dedicated PostgreSQL database. Conversation owns the transcript and run settlement. The Worker pulls JetStream jobs, uses Redis for live events and Stop requests, and publishes durable checkpoints to Conversation.

## Local setup

1. Complete the [Identity setup](identity.md) and configure the [Agent](agent.md) and [Conversation](conversation.md) overlays. Generate a separate `CHAT_DB_PASSWORD` with `openssl rand -hex 32`. Use [.env.example](../.env.example) as the settings template.
2. Start the overlays from this repository root.

   ```sh
   docker compose -f compose.yaml -f compose.agent.yaml -f compose.conversation.yaml -f compose.chat.yaml up -d --build
   curl -fsS http://127.0.0.1:8000/health
   ```

3. Add `-f compose.worker.yaml` to start the [Agent Worker](../services/wkr-agent/README.md) and run a test turn. The overlay shares the broker, Redis, and signing key with Chat and Conversation. Add `-f compose.knowledge.yaml` to enable document readiness checks. [Knowledge setup](../services/svc-knowledge/README.md)

Route `/chat/*` through the desktop gateway to Chat. Forward the client's Authelia bearer token, disable SSE proxy buffering, and allow long-lived responses. A closed SSE connection leaves the Worker running.

| Setting | Default or purpose |
| --- | --- |
| `CHAT_PORT`, `CHAT_ADDR` | Compose exposes loopback port `8000`. A host-run binary binds to `CHAT_ADDR` or `HTTP_HOST` and `HTTP_PORT`. |
| `NATS_URL`, `NATS_USER`, `NATS_PASSWORD` | Server and account for host-run Chat. Compose uses its scoped Chat account. See the [broker runbook](broker.md). |
| `LLM_QUEUE`, `CHECKPOINT_QUEUE` | Defaults to `llm_queue` and `checkpoint_queue`. Use the same names on all callers. |
| `REDIS_URL`, `EVENT_CHANNEL_PREFIX`, `CANCEL_CHANNEL` | Compose defaults to the local Redis using the password from `make env`, `llm:events:`, and `llm:cancel`. Match all three on the Worker. |
| `RUN_OWNER_TTL_SECONDS`, `RELAY_MAX_SECONDS` | Defaults to two hours for ownership and 35 minutes for each SSE connection. PostgreSQL removes expired ownership records hourly. The Worker sets the retention on its Redis streams. |
| `POLL_INTERVAL_SECONDS`, `EVENT_READ_BATCH`, `REDIS_MAX_CONNECTIONS` | Defaults to two seconds, 100 events per read, and 512 blocking Redis connections per Chat replica. |
| `LITELLM_BASE_URL`, `LITELLM_API_KEY` | OpenAI-compatible endpoint and credentials for title generation, moderation, and jailbreak screening. Compose sets them to `https://api.openai.com/v1` and `OPENAI_API_KEY`. Without the endpoint, new conversations use a title derived from the turn. |
| `MODERATION_ENABLED`, `MODERATION_FAIL_CLOSED` | Screening defaults to enabled. Provider failures allow the turn by default. Set `MODERATION_FAIL_CLOSED=true` to block when screening is unavailable. |
| `CORS_ALLOW_ORIGINS` | Optional comma-separated list or JSON array of desktop or browser origins. |

## HTTP and messaging

| Route | Behavior |
| --- | --- |
| `POST /chat/query` | Checks agent access, moderates input, and checks mentioned document readiness before storing a turn. Conversation allocates the `turn_seq`. Chat publishes a confirmed JetStream job and emits SSE `START` with the conversation, run, and turn IDs. |
| `GET /chat/runs/{run_id}/stream?from_id=…` | Owner-only replay and live relay. Use the last SSE `id` to read later entries, or `0` for the retained stream. |
| `POST /chat/runs/{run_id}/cancel` | Owner-only, best-effort Stop. Returns `202` and publishes the run ID to the Worker's Redis control channel. |
| `GET /health` | Process liveness. |

Agent denial, a moderation block, and pending documents return `403`, `400 CONTENT_BLOCKED`, and `409 DOCUMENTS_NOT_READY` before SSE begins. The Worker job carries IDs, document mentions, and page context. Conversation stores the user message and mentioned document IDs. Redis entry IDs become SSE cursors. Worker `COMPLETED` and `ERROR` events close the relay with `[DONE]`. [Redis stream read semantics](https://redis.io/docs/latest/commands/xread/)

Chat checks broker topology before saving a turn. If JetStream rejects the job after the turn is saved, Chat attempts to send a failure checkpoint and record an SSE error. If the connection drops before confirmation, Chat leaves delivery to the broker and Worker and relays any resulting events. Conversation's existing timeout covers runs that produce no checkpoint.

## Cutover from Python

Keep the Worker and Chat on the same Redis instance and stream prefix during cutover. Follow the [broker migration steps](broker.md#cut-over-from-rabbitmq) when switching their queues. The Go service checks the legacy Redis owner key for runs that have no Ent row. This lets users resume or stop Python-started runs until their Redis owner keys expire. Application user IDs must match in both deployments. Existing history goes through the [Conversation migration](conversation.md). To roll back with Python, drain Go-started active runs first, since their owner records are in PostgreSQL.

## Development

```sh
go generate ./services/svc-chat/internal/ent
go test ./...
go vet ./...
```

To exercise the real transport and Ent schema, set `CHAT_TEST_DATABASE_URL`, `CHAT_TEST_NATS_URL`, and `CHAT_TEST_REDIS_URL` to disposable instances. The integration test uses a separate PostgreSQL schema, JetStream streams, and Redis key prefix.

```sh
go test -count=1 -run TestChatAgainstPostgresJetStreamAndRedis ./services/svc-chat/internal/app
```
