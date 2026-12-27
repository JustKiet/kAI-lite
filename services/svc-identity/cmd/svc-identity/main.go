package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
	_ "time/tzdata"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/identity"
	"github.com/gin-gonic/gin"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if err := run(logger); err != nil {
		logger.Error("identity service stopped", "error", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	gin.SetMode(gin.ReleaseMode)
	issuer := os.Getenv("OIDC_ISSUER")
	signingKey := os.Getenv("INTERNAL_SIGNING_KEY")
	tokens, sessions, err := identity.ConfigureSessions(identity.SessionConfig{
		Issuer: issuer, ClientID: os.Getenv("OIDC_CLIENT_ID"), Audience: os.Getenv("OIDC_AUDIENCE"), JWKS: os.Getenv("OIDC_JWKS_URL"),
		GoogleClientID: os.Getenv("GOOGLE_CLIENT_ID"), PrivateKey: os.Getenv("KAI_SESSION_PRIVATE_KEY"),
		Links: os.Getenv("GOOGLE_USER_LINKS"), LegacyJWKS: os.Getenv("GOOGLE_LINK_JWKS_URL"),
	})
	if err != nil {
		return err
	}
	signer, err := auth.NewServiceIdentity("svc-identity", signingKey)
	if err != nil {
		return err
	}
	config := identity.Config{
		Sessions:          sessions,
		InitialAdminEmail: os.Getenv("INITIAL_ORG_ADMIN_EMAIL"),
		ConsentVersion:    os.Getenv("CONSENT_VERSION"),
		AuditKey:          signingKey,
	}
	if len(config.ConsentVersion) > 16 {
		return errors.New("CONSENT_VERSION must be at most 16 characters")
	}
	bootstrap := identity.Bootstrap{
		Issuer: issuer, Name: os.Getenv("INITIAL_ORG_NAME"),
		Slug: os.Getenv("INITIAL_ORG_SLUG"), Groups: os.Getenv("INITIAL_GROUPS"),
	}
	startup, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := identity.Open(startup, os.Getenv("DATABASE_URL"), bootstrap)
	if err != nil {
		return err
	}
	defer db.Close()

	addr := os.Getenv("IDENTITY_ADDR")
	if addr == "" {
		addr = ":8003"
	}
	app := &http.Server{
		Addr: addr, Handler: identity.NewHandler(db, tokens, signer, config, logger),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
	}

	stop, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	listen := make(chan error, 1)
	go func() {
		logger.Info("identity service listening", "address", addr)
		listen <- app.ListenAndServe()
	}()
	select {
	case err := <-listen:
		return err
	case <-stop.Done():
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		if err := app.Shutdown(ctx); err != nil {
			return err
		}
		if err := <-listen; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}
