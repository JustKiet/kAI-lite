FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY libs/platform-queue/*.go libs/platform-queue/
COPY infra/nats/init/main.go infra/nats/init/
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags="-s -w" -o /nats-init ./infra/nats/init

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /nats-init /nats-init
USER 65532:65532
ENTRYPOINT ["/nats-init"]
