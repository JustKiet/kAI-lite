FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY libs/platform-auth/ libs/platform-auth/
COPY libs/platform-queue/ libs/platform-queue/
COPY services/svc-chat/ services/svc-chat/
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -tags=nomsgpack -trimpath -buildvcs=false -ldflags="-s -w" \
    -o /svc-chat ./services/svc-chat/cmd/svc-chat

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /svc-chat /svc-chat
USER 65532:65532
EXPOSE 8000
ENTRYPOINT ["/svc-chat"]
