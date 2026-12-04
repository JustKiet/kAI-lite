FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY libs/platform-auth/ libs/platform-auth/
COPY services/svc-identity/ services/svc-identity/
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -tags=nomsgpack -trimpath -buildvcs=false -ldflags="-s -w" \
    -o /svc-identity ./services/svc-identity/cmd/svc-identity

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /svc-identity /svc-identity
USER 65532:65532
EXPOSE 8003
ENTRYPOINT ["/svc-identity"]
