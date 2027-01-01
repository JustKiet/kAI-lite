package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/app"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/catalog"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/database"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/skill"
	"github.com/gin-gonic/gin"
)

const desktopOrigins = "http://localhost:1420,tauri://localhost,http://tauri.localhost"

func main() {
	gin.SetMode(gin.ReleaseMode)
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if err := run(logger); err != nil {
		logger.Error("agent service stopped", "error", err)
		os.Exit(1)
	}
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func csv(value string) []string {
	items := []string{}
	for v := range strings.SplitSeq(value, ",") {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			items = append(items, trimmed)
		}
	}
	return items
}

func run(logger *slog.Logger) error {
	stop, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	tokens, err := auth.NewTokenValidator(os.Getenv("OIDC_ISSUER"), os.Getenv("OIDC_CLIENT_ID"), os.Getenv("OIDC_AUDIENCE"), os.Getenv("OIDC_JWKS_URL"))
	if err != nil {
		return err
	}
	signer, err := auth.NewServiceIdentity("svc-agent-mgmt", os.Getenv("INTERNAL_SIGNING_KEY"))
	if err != nil {
		return err
	}
	resolver, err := auth.NewHTTPResolver(env("IDENTITY_SERVICE_URL", "http://localhost:8003"), signer, auth.DefaultPrincipalTTL)
	if err != nil {
		return err
	}
	storage, err := skill.NewStorage(env("S3_ENDPOINT", "http://localhost:8333"), os.Getenv("S3_PUBLIC_ENDPOINT"),
		os.Getenv("S3_WORKER_ENDPOINT"), env("S3_BUCKET_NAME", "agent-skills"), env("S3_REGION", "us-east-1"), os.Getenv("S3_ACCESS_KEY"), os.Getenv("S3_SECRET_KEY"))
	if err != nil {
		return err
	}
	connectors, err := mcpconnector.NewConnectorConfig(os.Getenv("MCP_ENCRYPTION_KEY"), env("PUBLIC_BASE_URL", "http://localhost:8002"), csv(os.Getenv("MCP_INTERNAL_HOST_ALLOWLIST")))
	if err != nil {
		return err
	}
	connectors.Gateway, err = mcpconnector.NewGatewayConfig(os.Getenv("MCP_GATEWAY_URL"), os.Getenv("MCP_GATEWAY_SIGNING_KEY"), os.Getenv("INTERNAL_SIGNING_KEY"))
	if err != nil {
		return err
	}
	connectors.ReturnOrigins = csv(env("OAUTH_RETURN_ORIGINS", desktopOrigins))
	uploadLimit, err := strconv.ParseInt(env("SKILL_UPLOAD_BYTES_LIMIT", "52428800"), 10, 64)
	if err != nil || uploadLimit <= 0 || uploadLimit > 100<<20 {
		return errors.New("SKILL_UPLOAD_BYTES_LIMIT must be between 1 and 104857600")
	}
	refresh, err := strconv.Atoi(env("MODEL_CATALOG_REFRESH_SECONDS", "300"))
	if err != nil || refresh <= 0 || refresh > 86400 {
		return errors.New("MODEL_CATALOG_REFRESH_SECONDS must be between 1 and 86400")
	}
	startup, cancel := context.WithTimeout(stop, 45*time.Second)
	defer cancel()
	if os.Getenv("DATABASE_URL") == "" {
		return errors.New("DATABASE_URL is required")
	}
	db, pool, err := database.OpenWithPool(startup, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close()
	connectors.Market = mcpconnector.NewMarketplace(pool, os.Getenv("COMPOSIO_API_KEY"))
	connectors.Sheets, err = mcpconnector.NewSheets(pool, os.Getenv("SHEETS_OAUTH"), os.Getenv("SHEETS_KEYS"), os.Getenv("MCP_ENCRYPTION_KEY"), os.Getenv("COMPOSIO_API_KEY"))
	if err != nil {
		logger.Warn("Sheets disabled due to invalid OAuth configuration")
	}
	if connectors.Sheets != nil {
		go connectors.Sheets.Run(stop)
	}
	if err := waitForStorage(startup, storage); err != nil {
		return err
	}
	origins := csv(env("CORS_ALLOW_ORIGINS", desktopOrigins))
	if err := storage.ConfigureBucketCORS(startup, origins); err != nil {
		logger.Warn("could not configure skill bucket CORS", "error", err)
	}

	modelCatalog := catalog.NewCatalog(env("MODEL_CATALOG_FALLBACK_DEFAULT_ID", "gpt-4o-mini"))
	if path := os.Getenv("MODEL_CATALOG_FILE"); path != "" {
		if err := modelCatalog.LoadFile(path); err != nil {
			return fmt.Errorf("MODEL_CATALOG_FILE: %w", err)
		}
	} else {
		go modelCatalog.Run(stop, os.Getenv("LITELLM_BASE_URL"), os.Getenv("LITELLM_MASTER_KEY"), time.Duration(refresh)*time.Second, logger)
	}
	service := app.New(db, app.Config{
		Auth:    auth.Authenticator{Tokens: tokens, Identity: signer, Resolver: resolver},
		Storage: storage, Catalog: modelCatalog, Connectors: connectors, UploadLimit: uploadLimit,
		Origins: origins,
	}, logger)
	go service.RunBlobCleanup(stop)
	server := &http.Server{
		Addr: env("AGENT_ADDR", ":8002"), Handler: service.Handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 2 * time.Minute, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 32 << 10,
	}
	listen := make(chan error, 1)
	go func() {
		logger.Info("agent service listening", "address", server.Addr)
		listen <- server.ListenAndServe()
	}()
	select {
	case err := <-listen:
		return err
	case <-stop.Done():
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			return err
		}
		if err := <-listen; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}

func waitForStorage(ctx context.Context, storage *skill.Storage) error {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		probe, cancel := context.WithTimeout(ctx, 3*time.Second)
		err := storage.EnsureBucket(probe)
		cancel()
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("could not initialize the configured S3 bucket: %w", err)
		case <-ticker.C:
		}
	}
}
