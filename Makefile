.PHONY: test svc-identity svc-agent-mgmt svc-conversation svc-chat svc-calendar

test:
	go test ./...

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
