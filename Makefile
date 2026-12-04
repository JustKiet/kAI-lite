.PHONY: test svc-identity svc-agent-mgmt

test:
	go test ./...

svc-identity:
	go run ./services/svc-identity/cmd/svc-identity

svc-agent-mgmt:
	go run ./services/svc-agent-mgmt/cmd/svc-agent-mgmt
