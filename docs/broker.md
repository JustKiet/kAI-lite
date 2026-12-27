# Broker selection

The [hosted deployment](homelab.md) defaults to RabbitMQ. Standalone development uses JetStream. The same four work queues and payloads apply to both providers. Drain before switching.

## JetStream broker

The Conversation Compose overlay runs one NATS server with file-backed JetStream and a persistent `nats-data` volume. The `nats-init` service provisions the stream and consumer configurations before Chat, Conversation, Knowledge, and the Agent Worker start. Generate independent hex passwords for the initializer and four runtime accounts listed in the root [environment example](../.env.example). Service accounts can access their own work subjects and reply inboxes. The bundled monitoring listener is bound to loopback inside the broker container.

| Stream and queue setting | Publisher → consumer | In flight per consumer |
| --- | --- | --- |
| `LLM_QUEUE` | Chat → Agent Worker | `WORKER_CONCURRENCY`, default 8 |
| `CHECKPOINT_QUEUE` | Agent Worker or Chat → Conversation | 1 |
| `INGESTION_QUEUE` | Knowledge API → Knowledge ingestion | `INGESTION_PREFETCH`, default 2 |
| `SANDBOX_CLEANUP_QUEUE` | Conversation → Agent Worker with a sandbox provider enabled | 1 |

Each stream uses `kai.work.<queue>` and has a durable pull consumer named `work`. Queue names use letters, digits, underscores, or hyphens and must be distinct. For host-run services, set `NATS_URL`, `NATS_USER`, and `NATS_PASSWORD` to the server and credentials for that service. An externally managed JetStream account can use `go run ./infra/nats/init` from the repository root with bootstrap credentials and the same queue settings. Set `NATS_REPLICAS` for that initializer to match the remote deployment.

The four work streams use `DiscardNew` and have a 64 MiB cap each by default. Work is retained until acknowledgment. The file storage quota defaults to 512 MiB and must accommodate the configured caps and any other JetStream storage. The server payload limit is 8 MiB by default. The bundled one-replica server uses `sync_interval: always` to sync each accepted message to disk. The volume is the single copy of pending work.

Rejected deliveries are copied to `kai_dead` on subjects `kai.dead.<queue>`. The consumer confirms the copy before acknowledging the source delivery. Dead letters carry the source stream and sequence in headers for investigation and replay. This stream defaults to 64 MiB and 14 days of retention. A full dead-letter stream delays acknowledgment of rejected work. Check pending and acknowledgment-pending counts, redeliveries, and available storage when a consumer falls behind. Application processors decide when to stop retrying and send a dead letter. JetStream continues delivering unacknowledged messages to recover work interrupted during the handoff.

The Worker claims each run ID in Redis before starting inference to guard model and tool calls against duplicates during the claim's lifetime. A finished claim is acknowledged on redelivery. A redelivery with an unfinished claim goes to the dead-letter stream. Conversation's active-run timeout covers an interrupted run that never recorded a terminal checkpoint. Claims expire after at least 24 hours.

## Cut over from RabbitMQ

1. Stage the new Compose services under a separate project. Test chat completion and Stop, ordered history materialization, upload and indexing, and sandbox deletion when enabled. Test broker and database interruption with disposable data.
2. Pause chats, upload confirmations, and conversation deletions. Keep the old consumers running until all RabbitMQ work queues have zero ready and unacknowledged messages. Retain or export any RabbitMQ dead letters.
3. Switch the producers and consumers together. Keep the old broker volume available for rollback. Verify Chat and checkpoint settlement, Knowledge ingestion, and sandbox cleanup before resuming traffic.
4. For rollback, pause intake and drain JetStream before switching the same services back together. If the broker is unavailable, recover the persistent volume and reconcile pending run and job IDs before replaying work.
