.PHONY: env up start stop down status trust-browser desktop desktop-dev desktop-build test test-worker test-knowledge test-mcp-gateway svc-identity svc-agent-mgmt svc-conversation svc-chat svc-calendar svc-knowledge wkr-agent

STACK_COMPOSE := docker compose \
	-f compose.yaml \
	-f compose.agent.yaml \
	-f compose.conversation.yaml \
	-f compose.chat.yaml \
	-f compose.worker.yaml \
	-f compose.knowledge.yaml \
	-f compose.calendar.yaml

test:
	go test ./...

env:
	python3 scripts/local-env.py env

up: env
	python3 scripts/local-env.py openai
	$(STACK_COMPOSE) up -d --build --wait

start: env
	python3 scripts/local-env.py openai
	$(STACK_COMPOSE) up -d --no-build --wait

status:
	$(STACK_COMPOSE) ps --all

trust-browser: env
	python3 scripts/local-env.py trust-browser

desktop-build:
	npm --prefix apps/desktop ci
	npm --prefix apps/desktop run tauri -- build --debug --no-bundle

desktop: env
	test -x apps/desktop/src-tauri/target/debug/kai-desktop || $(MAKE) desktop-build
	python3 scripts/local-env.py desktop

desktop-dev: env
	test -x apps/desktop/node_modules/.bin/tauri || npm --prefix apps/desktop ci
	python3 scripts/local-env.py desktop-dev

stop:
	$(STACK_COMPOSE) stop

down:
	$(STACK_COMPOSE) down

test-worker:
	uv --directory services/wkr-agent run --locked --extra sandbox pytest -q

test-knowledge:
	uv --directory services/svc-knowledge run --locked pytest -q

test-mcp-gateway:
	uv --directory services/svc-mcp-gateway run --locked pytest -q

svc-identity:
	go run ./services/svc-identity/cmd/svc-identity

svc-agent-mgmt:
	go run ./services/svc-agent-mgmt/cmd/svc-agent-mgmt

svc-conversation:
	go run ./services/svc-conversation/cmd/svc-conversation

svc-chat:
	go run ./services/svc-chat/cmd/svc-chat

svc-calendar:
	go run ./services/svc-calendar/cmd/svc-calendar

svc-knowledge:
	uv --directory services/svc-knowledge run --locked alembic upgrade head
	uv --directory services/svc-knowledge run --locked python -m knowledge_service.main

wkr-agent:
	uv --directory services/wkr-agent run --locked python -m agent_worker.main

# Separate project and explicit files keep hosted operations away from standalone data.
QUEUE_PROVIDER ?= rabbitmq
HOMELAB = docker compose --env-file /dev/null -p kai-homelab -f compose.homelab.yaml -f compose.homelab.$(QUEUE_PROVIDER).yaml

.PHONY: homelab-validate homelab-build homelab-up homelab-check homelab-down homelab-desktop homelab-provider
homelab-provider:
	@case "$$QUEUE_PROVIDER" in rabbitmq|nats) ;; *) echo "Choose rabbitmq or nats" >&2; exit 1 ;; esac
homelab-provider homelab-check: export QUEUE_PROVIDER := $(QUEUE_PROVIDER)

homelab-validate:
	go test ./infra/homelab/launch
	python3 -m unittest discover -s infra/homelab/migration
	python3 infra/homelab/check.py

build/kai-launch: infra/homelab/launch/main.go go.mod
	CGO_ENABLED=0 GOOS=linux go build -trimpath -o $@ ./infra/homelab/launch

homelab-build: homelab-provider build/kai-launch
	KAI_RUNTIME=/run/kai-build-only KAI_SESSION_ISSUER=https://build.invalid $(HOMELAB) build

homelab-up: homelab-provider build/kai-launch
	$(HOMELAB) up -d --no-build --wait --wait-timeout 240

# Refresh existing images only after both freshly mounted runtime files pass validation.
.PHONY: homelab-sheets-refresh
homelab-sheets-refresh: homelab-provider build/kai-launch
	$(HOMELAB) run --rm --no-deps -T \
	  -e KAI_REQUIRED="DATABASE_URL INTERNAL_SIGNING_KEY S3_ACCESS_KEY S3_SECRET_KEY MCP_ENCRYPTION_KEY MCP_GATEWAY_SIGNING_KEY SHEETS_OAUTH SHEETS_KEYS" \
	  svc-agent-mgmt /kai-launch --probe http://svc-agent-mgmt:8002/health
	$(HOMELAB) run --rm --no-deps -T \
	  -e KAI_REQUIRED="INTERNAL_SIGNING_KEY MCP_GATEWAY_SIGNING_KEY SHEETS_ENABLED" \
	  svc-mcp-gateway /kai-launch --probe http://svc-agent-mgmt:8002/health
	$(HOMELAB) up -d --no-build --no-deps --force-recreate --wait --wait-timeout 240 svc-agent-mgmt svc-mcp-gateway
	@status=$$(curl --noproxy '*' --max-time 5 -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8002/mcp-connectors/oauth/sheets/callback) && \
	  echo "Sheets callback returned HTTP $$status (expected 400 without OAuth parameters)" && test "$$status" = 400

homelab-check: homelab-provider
	python3 infra/homelab/check.py --running

homelab-down: homelab-provider
	$(HOMELAB) down

homelab-desktop:
	@test -n "$$GOOGLE_CLIENT_ID" || (echo "Set GOOGLE_CLIENT_ID" >&2; exit 1)
	apps/desktop/src-tauri/target/debug/kai-desktop

.PHONY: homelab-smoke
homelab-smoke: homelab-provider build/kai-launch
	QUEUE_PROVIDER=$(QUEUE_PROVIDER) /usr/bin/python3 infra/homelab/smoke.py
