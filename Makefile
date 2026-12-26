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
