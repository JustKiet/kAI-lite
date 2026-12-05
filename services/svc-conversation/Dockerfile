FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY libs/platform-auth/ libs/platform-auth/
COPY libs/platform-queue/ libs/platform-queue/
COPY services/svc-conversation/ services/svc-conversation/
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -tags=nomsgpack -trimpath -buildvcs=false -ldflags="-s -w" \
    -o /svc-conversation ./services/svc-conversation/cmd/svc-conversation
RUN mkdir /upload-tmp

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /svc-conversation /svc-conversation
COPY --from=build --chown=65532:65532 /upload-tmp /tmp
USER 65532:65532
EXPOSE 8001
ENTRYPOINT ["/svc-conversation"]
