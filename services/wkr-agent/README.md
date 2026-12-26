# Agent Worker

`wkr-agent` runs the existing Python DeepAgents and LangGraph runtime. Chat submits an `AgentInput` job after storing the user's message. The worker replays history from Conversation, builds the turn from Agent configuration and optional context, and calls OpenAI models over the Responses API. It has no HTTP listener.

## Run with Compose

1. Complete [Identity setup](../../docs/identity.md) and fill the Agent, Conversation, Chat, and Agent Worker settings in the root [.env.example](../../.env.example) template.
2. Set `OPENAI_API_KEY` in `.env`. Compose passes it to the worker as `LITELLM_API_KEY` with `LITELLM_BASE_URL=https://api.openai.com/v1`; set `OPENAI_BASE_URL` to use another endpoint that serves `/v1/responses`. To test without a model, set `USE_MOCK_AGENT=true`.
3. Start the stack from the repository root.

   ```sh
   docker compose -f compose.yaml -f compose.agent.yaml -f compose.conversation.yaml \
     -f compose.chat.yaml -f compose.worker.yaml up -d --build
   docker compose -f compose.yaml -f compose.agent.yaml -f compose.conversation.yaml \
     -f compose.chat.yaml -f compose.worker.yaml logs -f wkr-agent
   ```

The worker logs `Waiting for messages` after binding its durable JetStream consumer. Sign in through Authelia and sync the user with `POST /me/sync`. Submit a chat turn from the client or send an access token to Chat. With Echo enabled, expect streamed text containing `Echo: Hello from kAI`, a `COMPLETED` event, and `[DONE]`. Use the conversation ID from the first `START` event to check that both messages appear in Conversation's rich history.

```sh
curl -fsSN http://127.0.0.1:8000/chat/query \
  -H "Authorization: Bearer $KAI_ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"content":"Hello from kAI"}'

curl -fsS "http://127.0.0.1:8001/conversations/$CONVERSATION_ID/messages/rich" \
  -H "Authorization: Bearer $KAI_ACCESS_TOKEN"
```

## Runtime contracts

| Integration | Worker behavior |
| --- | --- |
| NATS JetStream | Consumes `LLM_QUEUE` and publishes tool, artifact, and terminal checkpoints to `CHECKPOINT_QUEUE`. Conversation materializes checkpoints in PostgreSQL. With Daytona enabled, the worker consumes `SANDBOX_CLEANUP_QUEUE` for deleted conversations. |
| Redis | Appends run events to `EVENT_CHANNEL_PREFIX` plus the run ID. Chat reads these streams as SSE and publishes Stop requests on `CANCEL_CHANNEL`. |
| Conversation | Waits for earlier turns to settle before replaying history. It also reads and updates conversation sandbox bindings and uploads artifact bytes when Daytona is enabled. |
| Agent management | Loads the selected agent, skills, model catalog, and MCP toolset. A run with no agent gets the [default agent's](../../docs/agent.md#default-agent) toolset: web search only, without Documents or Calendar, so that it cannot fetch private data and also send queries to a third party (prompt-injection exfiltration). Agent management's `defaultAgentBuiltins` allowlist decides, so adding a built-in means editing it. Built-in connector calls carry platform identity. Third-party connectors use the caller's configured credential where required. |
| Identity | Fetches consent-filtered user context. Timezone and location are available only when the user has granted the respective consent. |
| Knowledge | The [Knowledge overlay](../svc-knowledge/README.md) sets `KNOWLEDGE_SERVICE_URL` to enable document mentions and conversation upload context. For a separate deployment, set it to the trusted Knowledge API. |

Authelia authenticates the desktop user. Job payloads carry the application user ID from `svc-identity`. Each trusted backend request is signed with the shared `INTERNAL_SIGNING_KEY` and carries a five-minute `X-Platform-Identity` with `svc=wkr-agent` and the kAI user ID in `sub`. The worker-local signer implements the wire format in [the Go platform auth package](../../libs/platform-auth/service.go). The JetStream broker and queues belong on the trusted backend network because the worker acts for the user named in each message.

### Optional integrations and controls

- Use the same JetStream account and queue names across the participating services. Keep the Redis database, stream prefix, and cancellation channel aligned across Chat and the Worker. See the [broker runbook](../../docs/broker.md) for host and external deployments.
- `MCP_GATEWAY_URL` selects the worker's MCP endpoint. Compose sets it to `http://svc-mcp-gateway:8006`. Configure Calendar and Exa in the [gateway runbook](../../docs/mcp-gateway.md).
- Without a sandbox (the default), the agent has no code execution, but `write_file` and `edit_file` keep files in the run's own state. A text file written under `/workspace/outputs/` (an HTML page, Markdown, CSV, JSON, code) is uploaded through the conversation service and streamed as an artifact, like a sandbox file. The system prompt tells the model to use that folder.
- Set `USE_SANDBOX=true` and `DAYTONA_API_KEY` for Daytona. The image includes the sandbox dependencies. Sandboxes are created on demand and reused within a conversation. Conversation uploads are visible under `/workspace/uploads/`, and files written to `/workspace/outputs/` can become artifacts. Use `DAYTONA_SNAPSHOT` or `DAYTONA_IMAGE` to select the sandbox toolchain.
- `WORKER_CONCURRENCY` sets in-flight turns per process. `WORKER_DRAIN_SECONDS` is the graceful shutdown window. When increasing it, increase `WORKER_STOP_GRACE_PERIOD` to leave time for the worker to close its connections.
- Both skills and sandbox file operations may depend on presigned S3 URLs. `S3_WORKER_ENDPOINT` must be reachable from the worker. Compose defaults to `http://object-storage:8333`.

## Develop locally

Run `make test-worker` from the root. The worker uses uv and Python 3.14.10. For a host-run worker, copy [the worker environment example](.env.example) to `services/wkr-agent/.env`. Set reachable Redis, NATS, and API addresses, use the same signing key as the Go services, and set `S3_WORKER_ENDPOINT` on the Go services to a host-reachable S3 address. The default Compose broker and Redis stay on the backend network.

```sh
make wkr-agent
# Install sandbox dependencies for a host-run worker when enabled
uv --directory services/wkr-agent run --locked --extra sandbox python -m agent_worker.main
```

From the worker directory, `scripts/run_e2e.sh` runs an Echo turn directly against a disposable NATS account with provisioned JetStream queues and a Redis database. On an authenticated broker set `NATS_PUBLISH_USER` and `NATS_PUBLISH_PASSWORD` to the Chat account for the test publisher. Its synthetic conversation IDs are intended for testing the worker transport in isolation. Run `uv run --locked python scripts/smoke_llm.py` to test the configured model proxy directly.
