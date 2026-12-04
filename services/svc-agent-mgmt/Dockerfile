FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY libs/platform-auth/ libs/platform-auth/
COPY services/svc-agent-mgmt/ services/svc-agent-mgmt/
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -tags=nomsgpack -trimpath -buildvcs=false -ldflags="-s -w" \
    -o /svc-agent-mgmt ./services/svc-agent-mgmt/cmd/svc-agent-mgmt

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /svc-agent-mgmt /svc-agent-mgmt
USER 65532:65532
EXPOSE 8002
ENTRYPOINT ["/svc-agent-mgmt"]
