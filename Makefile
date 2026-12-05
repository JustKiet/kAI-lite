.PHONY: test test-worker test-knowledge test-mcp-gateway svc-identity svc-agent-mgmt svc-conversation svc-chat svc-calendar svc-knowledge wkr-agent

test:
	go test ./...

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
