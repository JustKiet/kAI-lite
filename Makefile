.PHONY: test test-worker svc-identity svc-agent-mgmt svc-conversation svc-chat svc-calendar wkr-agent

test:
	go test ./...

test-worker:
	uv --directory services/wkr-agent run --locked --extra sandbox pytest -q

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

wkr-agent:
	uv --directory services/wkr-agent run --locked python -m agent_worker.main
