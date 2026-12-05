package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-calendar/internal/calendar"
	"github.com/gin-gonic/gin"
)

const desktopOrigins = "http://localhost:1420,tauri://localhost,http://tauri.localhost"

func main() {
	gin.SetMode(gin.ReleaseMode)
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if err := run(logger); err != nil {
		logger.Error("calendar service stopped", "error", err)
		os.Exit(1)
	}
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func allowedOrigins() ([]string, error) {
	raw := strings.TrimSpace(env("CORS_ALLOW_ORIGINS", desktopOrigins))
	if strings.HasPrefix(raw, "[") {
		var values []string
		if err := json.Unmarshal([]byte(raw), &values); err != nil {
			return nil, errors.New("CORS_ALLOW_ORIGINS must be a comma-separated list or JSON array")
		}
		return values, nil
	}
	var values []string
	for item := range strings.SplitSeq(raw, ",") {
		if item = strings.TrimSpace(item); item != "" {
			values = append(values, item)
		}
	}
	return values, nil
}

func run(logger *slog.Logger) error {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		return errors.New("DATABASE_URL is required")
	}
	origins, err := allowedOrigins()
	if err != nil {
		return err
	}
	tokens, err := auth.NewTokenValidator(os.Getenv("OIDC_ISSUER"), os.Getenv("OIDC_CLIENT_ID"), os.Getenv("OIDC_AUDIENCE"), os.Getenv("OIDC_JWKS_URL"))
	if err != nil {
		return err
	}
	identity, err := auth.NewServiceIdentity("svc-calendar", os.Getenv("INTERNAL_SIGNING_KEY"))
	if err != nil {
		return err
	}
	resolver, err := auth.NewHTTPResolver(env("IDENTITY_SERVICE_URL", "http://localhost:8003"), identity, auth.DefaultPrincipalTTL)
	if err != nil {
		return err
	}
	var gateway *auth.ServiceIdentity
	if key := os.Getenv("MCP_GATEWAY_SIGNING_KEY"); key != "" {
		if key == os.Getenv("INTERNAL_SIGNING_KEY") {
			return errors.New("MCP_GATEWAY_SIGNING_KEY must be independent of INTERNAL_SIGNING_KEY")
		}
		gateway, err = auth.NewServiceIdentity("svc-mcp-gateway", key)
		if err != nil {
			return err
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	startup, cancel := context.WithTimeout(ctx, 30*time.Second)
	service, err := calendar.Open(startup, dsn, os.Getenv("CALENDAR_ENCRYPTION_KEY"), logger)
	cancel()
	if err != nil {
		return err
	}
	defer service.Close()
	handler := service.Handler(auth.Authenticator{Tokens: tokens, Identity: identity, Resolver: resolver}, origins, gateway)
	server := &http.Server{
		Addr: env("CALENDAR_ADDR", ":8005"), Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 15 * time.Second, WriteTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
	}
	listen := make(chan error, 1)
	go func() {
		logger.Info("calendar service listening", "address", server.Addr)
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
