.PHONY: test svc-identity svc-agent-mgmt svc-conversation

test:
	go test ./...

svc-identity:
	go run ./services/svc-identity/cmd/svc-identity

svc-agent-mgmt:
	go run ./services/svc-agent-mgmt/cmd/svc-agent-mgmt

svc-conversation:
	go run ./services/svc-conversation/cmd/svc-conversation
