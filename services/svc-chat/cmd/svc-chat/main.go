package main

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/libs/platform-queue"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/app"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/backend"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/runstore"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/transport"
	"github.com/gin-gonic/gin"
	"github.com/nats-io/nats.go"
	"github.com/redis/go-redis/v9"
)

func main() {
	gin.SetMode(gin.ReleaseMode)
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, logger); err != nil {
		logger.Error("chat service stopped", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, logger *slog.Logger) error {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		return errors.New("DATABASE_URL is required")
	}
	service, err := configure(logger)
	if err != nil {
		return err
	}
	broker := &transport.Broker{
		WorkerQueue: env("LLM_QUEUE", "llm_queue"), CheckpointQueue: env("CHECKPOINT_QUEUE", "checkpoint_queue"),
	}
	if err := platformqueue.ValidateNames(broker.WorkerQueue, broker.CheckpointQueue); err != nil {
		return err
	}
	client, err := platformqueue.OpenFromEnv("chat", nats.RetryOnFailedConnect(true))
	if err != nil {
		return err
	}
	defer client.Close()
	broker.Client = client
	service.Prepare = broker.Prepare

	streams, err := configureRedis()
	if err != nil {
		return err
	}
	defer streams.Client.Close()
	defer streams.Reader.Close()
	service.Events = streams

	startup, cancel := context.WithTimeout(ctx, 30*time.Second)
	store, err := runstore.Open(startup, dsn)
	cancel()
	if err != nil {
		return err
	}
	defer store.Close()
	service.Runs = store

	pruneCtx, stopPrune := context.WithCancel(ctx)
	pruneDone := make(chan struct{})
	go func() {
		defer close(pruneDone)
		prune(pruneCtx, store, logger)
	}()
	defer func() {
		stopPrune()
		<-pruneDone
	}()
	// Give live relays a cancellation signal on shutdown and allow accepted
	// turns to finish writing and publishing within their separate deadline.
	server := &http.Server{
		Addr:    env("CHAT_ADDR", net.JoinHostPort(os.Getenv("HTTP_HOST"), env("HTTP_PORT", "8000"))),
		Handler: service.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
		BaseContext: func(net.Listener) context.Context { return ctx },
	}
	return serve(ctx, server, logger)
}

func configure(logger *slog.Logger) (*app.Application, error) {
	tokens, err := auth.NewTokenValidator(os.Getenv("OIDC_ISSUER"), os.Getenv("OIDC_CLIENT_ID"), os.Getenv("OIDC_AUDIENCE"), os.Getenv("OIDC_JWKS_URL"))
	if err != nil {
		return nil, err
	}
	identity, err := auth.NewServiceIdentity("svc-chat", os.Getenv("INTERNAL_SIGNING_KEY"))
	if err != nil {
		return nil, err
	}
	resolver, err := auth.NewHTTPResolver(env("IDENTITY_SERVICE_URL", "http://localhost:8003"), identity, auth.DefaultPrincipalTTL)
	if err != nil {
		return nil, err
	}
	platform, err := backend.NewPlatform(identity, env("CONVERSATION_SERVICE_URL", "http://localhost:8001"),
		env("AGENT_SERVICE_URL", "http://localhost:8002"), os.Getenv("KNOWLEDGE_SERVICE_URL"))
	if err != nil {
		return nil, err
	}
	models, err := configureModels(logger)
	if err != nil {
		return nil, err
	}
	var config app.Config
	config.Auth = auth.Authenticator{Tokens: tokens, Identity: identity, Resolver: resolver}
	if config.Origins, err = origins(); err != nil {
		return nil, err
	}
	if config.OwnerTTL, err = duration("RUN_OWNER_TTL_SECONDS", "7200"); err != nil {
		return nil, err
	}
	if config.RelayLimit, err = duration("RELAY_MAX_SECONDS", "2100"); err != nil {
		return nil, err
	}
	if config.Poll, err = duration("POLL_INTERVAL_SECONDS", "2"); err != nil {
		return nil, err
	}
	batch, err := integer("EVENT_READ_BATCH", "100", 10000)
	if err != nil {
		return nil, err
	}
	config.Batch = int64(batch)
	return &app.Application{Config: config, Platform: platform, Models: models, Logger: logger}, nil
}

func configureModels(logger *slog.Logger) (*backend.Models, error) {
	moderate, err := boolean("MODERATION_ENABLED", "true")
	if err != nil {
		return nil, err
	}
	closed, err := boolean("MODERATION_FAIL_CLOSED", "false")
	if err != nil {
		return nil, err
	}
	threshold, err := strconv.ParseFloat(env("MODERATION_JAILBREAK_THRESHOLD", "0.7"), 64)
	if err != nil || math.IsNaN(threshold) || threshold < 0 || threshold > 1 {
		return nil, errors.New("MODERATION_JAILBREAK_THRESHOLD must be between 0 and 1")
	}
	return backend.NewModels(backend.ModelConfig{
		Base: os.Getenv("LITELLM_BASE_URL"), Key: env("LITELLM_API_KEY", os.Getenv("LITELLM_MASTER_KEY")),
		TitleModel: env("TITLE_GEN_MODEL", "gpt-4.1-nano"), ModerationModel: env("MODERATION_MODEL", "omni-moderation-latest"),
		JailbreakModel: env("MODERATION_JAILBREAK_MODEL", "gpt-4o-mini"), Threshold: threshold,
		ModerateInput: moderate, FailClosed: closed, Logger: logger,
	})
}

func configureRedis() (*transport.Streams, error) {
	options, err := redis.ParseURL(env("REDIS_URL", "redis://localhost:6379/0"))
	if err != nil {
		return nil, errors.New("invalid REDIS_URL")
	}
	connections, err := integer("REDIS_MAX_CONNECTIONS", "512", 65535)
	if err != nil {
		return nil, err
	}
	socketTimeout, err := duration("REDIS_SOCKET_TIMEOUT", "30")
	if err != nil {
		return nil, err
	}
	failureTTL, err := duration("EVENT_STREAM_TTL_SECONDS", "3600")
	if err != nil {
		return nil, err
	}
	options.ReadTimeout, options.WriteTimeout = socketTimeout, socketTimeout
	options.ContextTimeoutEnabled = true
	reads := *options
	reads.PoolSize, reads.MaxActiveConns = connections, connections
	reads.MaxRetries = -1
	// Blocking XREAD uses a separate connection pool so Stop and ownership
	// checks can still complete while every relay connection is in use.
	return &transport.Streams{
		Client: redis.NewClient(options), Reader: redis.NewClient(&reads),
		Prefix: env("EVENT_CHANNEL_PREFIX", "llm:events:"), CancelChannel: env("CANCEL_CHANNEL", "llm:cancel"),
		FailureTTL: failureTTL,
	}, nil
}

func prune(ctx context.Context, store *runstore.Store, logger *slog.Logger) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for ctx.Err() == nil {
		cleanup, cancel := context.WithTimeout(ctx, 30*time.Second)
		err := store.Prune(cleanup)
		cancel()
		if err != nil && ctx.Err() == nil {
			logger.Warn("could not remove expired run ownership", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func serve(ctx context.Context, server *http.Server, logger *slog.Logger) error {
	closed := make(chan error, 1)
	go func() {
		logger.Info("serving Chat HTTP", "addr", server.Addr)
		closed <- server.ListenAndServe()
	}()
	select {
	case err := <-closed:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		defer server.Close()
		return server.Shutdown(shutdown)
	}
}
