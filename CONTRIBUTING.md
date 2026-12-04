# Contributing

## Development setup

- Install Go 1.25 or later.
- Copy `.env.example` to `.env` when a local service stack needs configuration. Keep local credentials out of commits.
- Follow the service setup guides in `docs/identity.md` and `docs/agent.md` when working on those services.

## Changes

1. Create a short-lived branch from `main`.
2. Keep each pull request focused and explain the reason for the change.
3. Update documentation and `.env.example` when behavior or configuration changes.
4. Open a pull request to `main` and resolve review conversations before merging.

## Before opening a pull request

Run the checks used by CI:

```sh
go test ./...
go vet ./...
go build ./...
```

Format Go files with `gofmt`. The CI workflow checks formatting and runs the commands above.
