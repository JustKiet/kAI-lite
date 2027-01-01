# kAI on kai-iac

Use the independent `kai-homelab` project. Standalone `make up` still selects
`kai-desktop` and its own PostgreSQL, Authelia, Versity and JetStream.
Both projects use loopback ports 8000–8005. Never run both against the same data.

## Prepare offline

```sh
make homelab-validate
make homelab-build
make homelab-smoke
make desktop-build
```

Validation needs Go, Python 3 and Docker Compose. Building also needs Docker,
the application dependencies and Tauri build tools. The launcher is a static
Linux executable for the local CPU. These targets do not deploy the stack.
The optional smoke test uses system Python with PyYAML to run disposable providers and synthetic credentials on internal networks, check API health and broker connections, then tear down its own randomly named project. Repeat build and smoke with QUEUE_PROVIDER=nats to exercise JetStream. Hosted Compose always passes `--env-file /dev/null` and bypasses local-env.py.

## Private provisioning

Follow [data migration and rollback](homelab-migration.md) before switching.
Use the platform owner for all grants. Use a dedicated database and matching
login per service on `postgres:5432` (agent uses kai_agent). Knowledge needs
vector and pg_trgm. Precreate the three buckets in the migration guide on
`versity:8333` and verify presigned URLs through `http://127.0.0.1:8334`.
Workers fetch signed URLs over the storage network without bucket credentials.
Preserve the calendar and MCP encryption keys when restoring existing records.

Use a private RabbitMQ vhost `kai`, one login per workload, AMQP on
`rabbitmq:5672`, and durable queues. Allow each client to declare only
the queues it touches. Publishers need write access to the default exchange.
Restrict consumer reads to their queues. Test denial outside this vhost.
Allow enough consumer time for the longest inference plus checkpoint handoff.

| Runtime | Publishes | Consumes |
| --- | --- | --- |
| svc-chat | llm_queue, checkpoint_queue | none |
| svc-conversation | sandbox_cleanup_queue, kai_dead | checkpoint_queue |
| wkr-agent | checkpoint_queue, kai_dead | llm_queue, sandbox_cleanup_queue when enabled |
| svc-knowledge | ingestion_queue, kai_dead | ingestion_queue |

Set broker policies for bounded storage with reject-publish on overflow.
Keep dead letters for reconciliation. Enable alerts for unacked backlog and
disk pressure. Do not grant application logins management or bootstrap access.

## Deliver runtime files

Use the platform's private renderer or isolated OpenBao Agents. Proposed KV v2
paths are `kv/kai/local/<service>/<purpose>` for postgres, storage, broker,
redis, llm, signing, encryption and google as applicable. Grant read only to
the corresponding workload identity on exact data paths. No wildcard reads,
list permission, bootstrap accounts or OpenBao tokens in application containers.
The private operator owns rotation, renewal, revocation and re-rendering.

Set KAI_RUNTIME to an absolute private tmpfs directory outside this repository.
Each application consumes one read-only `<service>.json` file mounted at
`/run/kai.json`. Render a flat JSON object of string values. Use the exact
space-separated keys under KAI_REQUIRED and KAI_OPTIONAL in
[Compose](../compose.homelab.yaml) plus KAI_BROKER_KEYS from the selected
overlay. Unknown keys and missing required values stop launch. The launcher
passes these values to the child process at exec. Keep host process and Docker
access private. Use mode 0400 readable by container UID 65532 for Go and
10001 for Python. Recreate affected containers after file replacement.

- DATABASE_URL uses a URL-encoded scoped login, host postgres and the workload database.
  Knowledge uses POSTGRES_PASSWORD and the public settings in Compose.
- RABBITMQ_URL includes the workload login and vhost, for example
  `amqp://<user>:<encoded-password>@rabbitmq:5672/kai`.
- REDIS_URL selects a named ACL user at redis:6379/0. Supply a separate
  redis.acl readable by the Redis image user at /run/kai.acl. Disable default
  access. Allow the actual run claims, event streams and cancellation channels
  for Chat and Worker only. Test anonymous and administrative denials.
- INTERNAL_SIGNING_KEY must match across trusted callers. Use an independent MCP_GATEWAY_SIGNING_KEY
  across the gateway, Calendar and Agent Management. Give each S3 client only
  its own bucket. LITELLM_API_KEY is for the configured OpenAI endpoint.
- For the optional Sheets connector follow the [Sheets rollout guide](sheets-rollout.md). Its Google web client and keys belong only to Agent Management.
- Follow [Google account linking](../services/svc-identity/GOOGLE.md).
  Use a separate Desktop client. Supply GOOGLE_CLIENT_ID to Identity and
  the native app. If the Desktop client includes GOOGLE_CLIENT_SECRET, provide it privately to the native process only. Render the PEM with JSON newline escapes. GOOGLE_USER_LINKS
  is a JSON-encoded string inside the outer object. Use INITIAL_ORG_ADMIN_EMAIL
  only for first enrollment on an empty workspace. Test denied login and
  preservation of groups, exclusions, consent and user IDs.

## Cutover and verification

In the operator shell export KAI_RUNTIME, GOOGLE_CLIENT_ID and KAI_SESSION_ISSUER
(the exact existing identity_issuer value, or a stable HTTPS issuer for a fresh
workspace). Use the migrated copy only after the restore and drain checks pass.

```sh
make homelab-up
make homelab-check
make homelab-desktop
```

Check all six API probes, then sign in, renew the session, send and stop a chat,
index a document, reopen history and verify artifact downloads. Check the
Machine resources dashboard in Grafana with Compose project kai-homelab.
Compare CPU and memory at idle and under the same workload, including the
incremental usage of shared services. No new scrape job is needed for these
container metrics. A running worker alone does not prove queue delivery.

## Change brokers

Default QUEUE_PROVIDER is rabbitmq. To use JetStream, build with
`make homelab-build QUEUE_PROVIDER=nats`. Render NATS_PASSWORD instead of
RABBITMQ_URL in each queue workload file and supply nats.json and nats-init.json
using the [NATS overlay](../compose.homelab.nats.yaml). Match the five independent
hex passwords to the corresponding clients. Use the image's runtime UID for
the server and 65532 for nats-init.

Before changing credentials or provider, pause intake and drain the active
broker including in-flight jobs. Preserve dead letters. Run `make homelab-down`
with the **old** QUEUE_PROVIDER. This keeps volumes. Install the new runtime
files and export QUEUE_PROVIDER for subsequent up, check and down commands.
Run the same functional tests before resuming intake. Reverse the procedure
to switch back. Neither provider automatically replays the other's backlog.
