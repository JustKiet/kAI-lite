.PHONY: test svc-identity

test:
	go test ./...

svc-identity:
	go run ./services/svc-identity/cmd/svc-identity
