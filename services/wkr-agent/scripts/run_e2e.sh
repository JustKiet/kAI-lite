#!/usr/bin/env bash
# Run against a disposable NATS account with provisioned JetStream queues and Redis using the worker's settings.
set -euo pipefail

cd "$(dirname "$0")/.."
query="${1:-Hello from the worker smoke test}"
run_id="smoke-$(date +%s)-$$"
log=$(mktemp)

export USE_MOCK_AGENT=true
export USE_MOCK_HISTORY=true USE_PUBSUB_EVENTS=false USE_SANDBOX=false
export INTERNAL_SIGNING_KEY="${INTERNAL_SIGNING_KEY:-local-smoke-only-no-service-authentication}"

worker_pid=
cleanup() {
    if [[ -n "$worker_pid" ]]; then
        kill "$worker_pid" 2>/dev/null || true
        wait "$worker_pid" 2>/dev/null || true
    fi
}
trap cleanup EXIT

uv sync --locked
.venv/bin/python -m agent_worker.main >"$log" 2>&1 &
worker_pid=$!
for _ in $(seq 1 60); do
    grep -q 'Waiting for messages' "$log" && break
    kill -0 "$worker_pid" 2>/dev/null || break
    sleep 0.5
done
if ! grep -q 'Waiting for messages' "$log"; then
    echo "Worker did not become ready. See $log" >&2
    exit 1
fi

echo "Worker log: $log"
.venv/bin/python scripts/publish_query.py "$run_id" "$query"
.venv/bin/python scripts/redis_echo_client.py "$run_id"
