FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY libs/platform-auth/ libs/platform-auth/
COPY services/svc-identity/ services/svc-identity/
RUN CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags="-s -w" \
    -o /svc-identity ./services/svc-identity/cmd/svc-identity

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /svc-identity /svc-identity
USER 65532:65532
EXPOSE 8003
ENTRYPOINT ["/svc-identity"]
