# Move kAI data to kai-homelab

This is an offline rehearsal and cutover checklist for the private operator. The
only commands here process local JSON or synthetic fixtures. No connection,
credential, provider administration, startup change or automatic switch is involved.
Use Compose project `kai-homelab` for the hosted copy. Record the actual source
project, volume IDs, application revision, schema versions, recovery owner and
freeze time privately. Keep the same application schema and identity issuer
through the comparison. Schedule Google account linking separately.

## Offline evidence

From the root of main, use Python 3 with the standard library.

```sh
cd infra/homelab/migration
python3 -B -m unittest -v
python3 -B verify.py --template
python3 -B verify.py < /private/path/to/completed-report.json
```

Save a fresh template outside the checkout for each rehearsal and final freeze.
Replace nulls with independently observed values. Never include rows, object
names, messages, signed links, connection strings or credentials. Treat even
the digests as private. A nonzero exit means stop. The checker compares reported
facts and requires every manual check to be true. It cannot establish provenance,
test access or authorize a switch. Keep dated supporting evidence separately.

## Rehearse first

1. Inventory all clients including workers, schedulers, cleanup jobs, migrations
   and outstanding signed uploads. Confirm the actual source names against the
   defaults below. Stop on overrides, unexpected data in targets, insufficient
   space for two copies, or incompatible versions.
2. Protect independent backups of all six databases, all object data and
   metadata, Redis persistence and broker state including dead letters. Record
   checksums and retention. Keep the old volumes and scoped access recoverable.
3. Restore into isolated empty resources with no external consumers, webhook
   delivery or model calls. Rehearse the checks below and a return to the old
   configuration. Record `restore_rehearsed` and `rollback_copy_verified` only
   after a successful recovery. Repeat with final consistent copies before release.

## Freeze and drain

Block new requests and scheduled producers. Fence direct uploads too, allowing
outstanding signed PUTs to finish or expire. Keep consumers and downstream
publishers running until accepted jobs, retries, checkpoints and cleanup finish.
Check application outboxes, unfinished runs and in-process work. A broker switch
does not transfer messages.

| Report key | Follow through completion |
| --- | --- |
| llm | Chat to Agent Worker, including any resulting checkpoints |
| checkpoint | Chat and Agent Worker to Conversation |
| ingestion | Knowledge submissions and ingestion workers |
| sandbox_cleanup | Conversation to Agent Worker |

Resolve actual names from the deployed topology. For JetStream check all work
streams and durable consumers, including unmatched stream messages, pending and
ack-pending counts. For RabbitMQ check ready and unacknowledged messages in the
application vhost and any retry queues. Record `pending`, `unacked` and
`delayed` including scheduled retries. All three must reach zero per work type.
Investigate stuck items without purging or force-acking. Stop remaining publishers
and consumers gracefully, then recheck across the configured redelivery and retry
window. Record `drain_stable` and `writers_fenced` only once there are no writes
to any store. Take the final snapshots at this boundary.

Count `dead` by original work type, including subjects in the shared JetStream
dead stream. Preserve bodies, IDs, headers and routing privately, verify contents
and record the verified count as `preserved`. Resolve unattributed messages before
proceeding. Never replay automatically. Check the destination's scoped topology,
bindings, permissions, publisher confirmations and empty work queues
(`target_queues_empty`). Use RabbitMQ for hosted traffic. Keep NATS fenced and
available for recovery. Apply the same drain in reverse before switching back.

## PostgreSQL 17

| Source | Hosted database |
| --- | --- |
| identity | kai_identity |
| agent | kai_agent |
| conversation | kai_conversation |
| chat | kai_chat |
| calendar | kai_calendar |
| knowledge | kai_knowledge |

Use a logical archive per database including schema, data, large objects and
sequence state. Restore into separate empty databases under the intended scoped
owners without importing standalone role ownership or grants. Have the platform
owner prepare extensions first. Compare actual extension versions and schemas
against the source. Only Knowledge explicitly creates `vector` and `pg_trgm`
in [initialization](../infra/knowledge/postgres-init.sh) and the
[initial migration](../services/svc-knowledge/src/knowledge_service/db/alembic/versions/0001_initial.py).
Include all installed names, even defaults, in sorted unique `extensions` arrays.
Investigate any difference before accepting. No other explicit extension
requirement was found in the five service schemas.

Record `tables` and exact total `rows` for application tables, counting partitions
once. Compare schema, constraints, indexes, migration revisions, sequence values
and per-table counts. For `sha256`, use the same deterministic logical inventory
on each side, excluding database name and owner. Include qualified table names,
column definitions, row counts, row content hashes in stable order and sequence
state. Use identical encodings and time zones. Preserve duplicates and sort
by canonical row bytes when there is no primary key. Do not hash independently
created dump archives for logical equality. Verify each role's required schema,
sequence and migration access and denial of unrelated application data
(`db_scope_verified`). Check identity IDs, memberships and consent, agent ownership,
chat history, conversations, calendar entries and a vector and trigram query.

## Versity

| Source | Hosted bucket | Compose input | Stored reference |
| --- | --- | --- | --- |
| agent-skills | kai-agent-skills | S3_BUCKET_NAME | skill upload and delete object_key, including prefix deletes |
| conversation-artifacts | kai-conversation-artifacts | CONVERSATION_S3_BUCKET_NAME | blob_name |
| knowledge | kai-knowledge | KNOWLEDGE_S3_BUCKET_NAME | blob_key |

Knowledge maps its Compose input to service `S3_BUCKET_NAME`. The inspected
[skill schema](../services/svc-agent-mgmt/internal/ent/schema/storage.go),
[artifact schema](../services/svc-conversation/internal/ent/schema/conversation.go)
and Knowledge migration store keys separately from bucket configuration.
Preserve keys byte for byte. Audit custom metadata, cached links and any embedded
absolute URLs separately. Avoid blanket database replacements.

Copy via the object API to precreated private buckets. Preserve metadata,
content types and dispositions. Inventory any versions, delete markers and
unfinished multipart uploads before copying. Stop if required history cannot be
preserved. Compare paginated inventories including exact key, size, content
SHA-256 and metadata in key order, excluding the bucket name. Record the
inventory `sha256`, `objects` and total `bytes`. Multipart ETags alone are
insufficient. Check each committed reference against the destination and source.
Record missing active objects as `unresolved_keys` (must be zero). Reconcile
pending uploads, prefix deletes and orphans separately without deleting them.

[Standalone storage](../infra/storage/compose.yaml) uses gateway root settings.
The hosted workloads need scoped access. Check these assumptions from the
[skill](../services/svc-agent-mgmt/internal/skill/storage.go),
[artifact](../services/svc-conversation/internal/artifact/storage.go) and
[Knowledge](../services/svc-knowledge/src/knowledge_service/adapters/s3_storage.py)
clients in isolation.

- All three probe HeadBucket, try creation on missing buckets and can attempt
  PutBucketCors. Preconfigure CORS privately. Verify HeadBucket succeeds without
  granting creation or administrative access. CORS failures can be warnings or
  ignored, and Knowledge can continue after bucket setup fails.
- Test object PUT, GET, HEAD and deletion on disposable fixtures, plus prefix
  listing for skills. Verify cross-bucket denial (`bucket_scope_verified`).
- Check internal, worker and browser endpoints independently. Issue fresh signed
  links for the new bucket and host. Test browser preflight, PUT, GET, HEAD,
  exposed ETag and worker downloads (`signed_urls_verified`). Never rewrite a
  signed URL. Verify paths and region with the actual client.

## Redis 7 cold copy

[Chat Compose](../compose.chat.yaml) mounts `chat-redis-data` at `/data`.
[Redis startup](../infra/chat/redis-start.sh) enables AOF. Confirm actual volume
IDs. The default hosted volume is `kai-homelab_chat-redis-data`. Never mount
the same writable volume in both projects.

After drain, wait for successful persistence and no rewrite in progress. Stop
source Redis cleanly. Copy the entire cold data directory to a distinct empty
volume preserving ownership and modes. Include the multipart AOF manifest,
base (possibly RDB), all incremental files and any snapshot. Verify every
manifest reference and file checksum. Record `aof_files` as the number of
referenced data files and `volume_sha256` over the complete sorted relative
path, size and file digest inventory **before first start**. For all inventories
use the same unambiguous serialization on both sides, such as UTF-8 JSON arrays
with sorted object fields, compact separators and one LF per record. Report
lowercase hexadecimal SHA-256.

Replay a disposable clone with compatible Redis and AOF enabled. Reject
truncation, missing segments, load warnings or failed persistence. Compare
key types, stream lengths, last IDs, groups and pending entries where present,
run claims and expiry times allowing for elapsed TTLs. Verify authenticated
access, stream replay and a second restart (`redis_replay_verified`). Never
repair the original in place.

## Release and rollback

Review a passing final report. Keep ingress and background work fenced.
Point every service at the hosted resources and the same broker. Validate one
isolated client first, then check readiness across the stack. Treat startup
migrations and background tasks as possible writes. Release one controlled
workflow and verify chat streaming and checkpoints, skill downloads, artifact
round trips, ingestion and cleanup. Check for redelivery loops, duplicate
effects, access errors and missing history before reopening general traffic.

On any mismatch or failed smoke check, fence traffic immediately. Before new
writes, stop hosted clients, restore the previous configuration as a unit and
verify the old data and broker before resuming. After any writes, drain the new
broker safely, snapshot both sides and reconcile database changes, object
versions and deletes, Redis streams and claims, pending jobs and external side
effects by stable ID. Rehearse reverse restoration in isolation and repeat
comparisons with the hosted side as the authoritative baseline where applicable.
The template uses fixed standalone and hosted names. Compare the two named sides
after reconciliation. Keep traffic closed if any work is unaccounted for. Never
run both writer sets. Retain recovery copies through acceptance. Retirement and
destruction require separate authorization.
