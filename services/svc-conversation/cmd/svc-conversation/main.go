package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/app"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/artifact"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/queue"
	"github.com/gin-gonic/gin"
)

const desktopOrigins = "http://localhost:1420,tauri://localhost,http://tauri.localhost"

func main() {
	gin.SetMode(gin.ReleaseMode)
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if err := run(logger); err != nil {
		logger.Error("conversation service stopped", "error", err)
		os.Exit(1)
	}
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func integer(name, fallback string, maximum int) (int, error) {
	value, err := strconv.Atoi(env(name, fallback))
	if err != nil || value < 1 || value > maximum {
		return 0, fmt.Errorf("%s must be between 1 and %d", name, maximum)
	}
	return value, nil
}

func origins() []string {
	var origins []string
	for value := range strings.SplitSeq(env("CORS_ALLOW_ORIGINS", desktopOrigins), ",") {
		if origin := strings.TrimSpace(value); origin != "" {
			origins = append(origins, origin)
		}
	}
	return origins
}

func amqpURL() string {
	if address := os.Getenv("CONVERSATION_AMQP_URL"); address != "" {
		return address
	}
	address := url.URL{
		Scheme: "amqp",
		Host:   net.JoinHostPort(env("QUEUE_HOST", "localhost"), env("QUEUE_PORT", "5672")),
		User:   url.UserPassword(env("QUEUE_USER", "guest"), env("QUEUE_PASSWORD", "guest")),
		Path:   "/" + env("QUEUE_VHOST", "/"),
	}
	return address.String()
}

func run(logger *slog.Logger) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	mode := env("CONVERSATION_MODE", "all")
	if mode != "all" && mode != "api" && mode != "consumer" {
		return errors.New("CONVERSATION_MODE must be all, api, or consumer")
	}
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		return errors.New("DATABASE_URL is required")
	}
	prefetch, err := integer("CHECKPOINT_PREFETCH", "16", 65535)
	if err != nil {
		return err
	}
	broker := &queue.Broker{
		URL: amqpURL(), Logger: logger, Prefetch: prefetch,
		CheckpointQueue: env("CHECKPOINT_QUEUE", "checkpoint_queue"),
		SandboxQueue:    env("SANDBOX_CLEANUP_QUEUE", "sandbox_cleanup_queue"),
	}
	if err := broker.Validate(); err != nil {
		return err
	}
	startup, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	store, err := data.Open(startup, dsn)
	if err != nil {
		return err
	}
	defer store.Close()
	if mode == "consumer" {
		cancel()
		broker.Run(ctx, store)
		return nil
	}
	service, err := newApplication(startup, store, broker, logger)
	if err != nil {
		return err
	}
	cancel()
	if mode == "all" {
		workerCtx, stopWorker := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() {
			defer close(done)
			broker.Run(workerCtx, store)
		}()
		defer func() {
			stopWorker()
			<-done
		}()
	}
	server := &http.Server{
		Addr: env("CONVERSATION_ADDR", ":8001"), Handler: service.Handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 3 * time.Minute, WriteTimeout: 4 * time.Minute,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
	}
	return serve(ctx, server, logger)
}

func newApplication(ctx context.Context, store *data.Store, broker *queue.Broker, logger *slog.Logger) (*app.Application, error) {
	tokens, err := auth.NewTokenValidator(os.Getenv("OIDC_ISSUER"), os.Getenv("OIDC_CLIENT_ID"), os.Getenv("OIDC_AUDIENCE"), os.Getenv("OIDC_JWKS_URL"))
	if err != nil {
		return nil, err
	}
	identity, err := auth.NewServiceIdentity("svc-conversation", os.Getenv("INTERNAL_SIGNING_KEY"))
	if err != nil {
		return nil, err
	}
	resolver, err := auth.NewHTTPResolver(env("IDENTITY_SERVICE_URL", "http://localhost:8003"), identity, auth.DefaultPrincipalTTL)
	if err != nil {
		return nil, err
	}
	historyLimit, err := integer("HISTORY_MAX_LIMIT", "500", 2147483647)
	if err != nil {
		return nil, err
	}
	uploadLimit, err := integer("CONVERSATION_UPLOAD_BYTES_LIMIT", "209715200", 2147483647)
	if err != nil {
		return nil, err
	}
	activeRunWindow, err := integer("ACTIVE_RUN_WINDOW_SECONDS", "2400", 2147483647)
	if err != nil {
		return nil, err
	}
	config := app.Config{
		Auth:    auth.Authenticator{Tokens: tokens, Identity: identity, Resolver: resolver},
		Origins: origins(), HistoryLimit: historyLimit, UploadLimit: int64(uploadLimit),
		ActiveRunWindow: time.Duration(activeRunWindow) * time.Second, Sandboxes: broker,
	}
	if base := os.Getenv("KNOWLEDGE_SERVICE_URL"); base != "" {
		config.Documents, err = app.NewKnowledgeClient(base, identity)
		if err != nil {
			return nil, err
		}
	}
	storage, err := artifact.NewStorage(artifact.Config{
		Endpoint: env("S3_ENDPOINT", "http://localhost:8333"), PublicEndpoint: os.Getenv("S3_PUBLIC_ENDPOINT"),
		WorkerEndpoint: os.Getenv("S3_WORKER_ENDPOINT"), Bucket: env("CONVERSATION_S3_BUCKET_NAME", "conversation-artifacts"),
		Region: env("S3_REGION", "us-east-1"), Key: os.Getenv("S3_ACCESS_KEY"), Secret: os.Getenv("S3_SECRET_KEY"),
	})
	if err != nil {
		return nil, err
	}
	for attempt := time.NewTicker(time.Second); ; {
		probe, cancel := context.WithTimeout(ctx, 4*time.Second)
		err := storage.EnsureBucket(probe, config.Origins, logger)
		cancel()
		if err == nil {
			attempt.Stop()
			break
		}
		select {
		case <-ctx.Done():
			attempt.Stop()
			return nil, fmt.Errorf("initialize artifact bucket: %w", err)
		case <-attempt.C:
		}
	}
	return app.New(store, artifact.New(store.Ent.BlobMetadata, storage), config, logger), nil
}

func serve(ctx context.Context, server *http.Server, logger *slog.Logger) error {
	listen := make(chan error, 1)
	go func() {
		logger.Info("conversation service listening", "address", server.Addr)
		listen <- server.ListenAndServe()
	}()
	select {
	case err := <-listen:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			return err
		}
		if err := <-listen; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}
