package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/artifact"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	"github.com/gin-gonic/gin"
)

type DocumentCleanup interface {
	DeleteScope(context.Context, string, string, string) error
}

type SandboxCleanup interface {
	DeleteSandbox(context.Context, string, string, string) error
}

type Config struct {
	Auth            auth.Authenticator
	Origins         []string
	HistoryLimit    int
	UploadLimit     int64
	ActiveRunWindow time.Duration
	Documents       DocumentCleanup
	Sandboxes       SandboxCleanup
}

type Application struct {
	store     *data.Store
	artifacts *artifact.Service
	config    Config
	logger    *slog.Logger
}

func New(store *data.Store, artifacts *artifact.Service, config Config, logger *slog.Logger) *Application {
	return &Application{store: store, artifacts: artifacts, config: config, logger: logger}
}

func (a *Application) Handler() http.Handler {
	router := gin.New()
	router.HandleMethodNotAllowed = true
	router.RedirectTrailingSlash = false
	_ = router.SetTrustedProxies(nil)
	router.Use(gin.Recovery(), a.cors)
	router.GET("/health", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"status": "ok"}) })
	user := router.Group("", a.authenticate(false))
	user.GET("/conversations", a.listConversations)
	user.POST("/conversations", a.createConversation)
	user.GET("/conversations/:id", a.getConversation)
	user.PATCH("/conversations/:id", a.updateConversation)
	user.DELETE("/conversations/:id", a.deleteConversation)
	user.GET("/conversations/:id/messages", a.listMessages)
	user.POST("/conversations/:id/messages", a.createMessage)
	user.GET("/conversations/:id/messages/rich", a.listRichMessages)
	user.GET("/conversations/:id/turns/settled", a.turnsSettled)
	user.POST("/conversations/:id/truncate", a.truncate)
	user.GET("/projects", a.listProjects)
	user.POST("/projects", a.createProject)
	user.GET("/projects/:id", a.getProject)
	user.PATCH("/projects/:id", a.updateProject)
	user.DELETE("/projects/:id", a.deleteProject)
	user.POST("/blobs", a.uploadBlob)
	user.POST("/blobs/upload-url", a.reserveBlob)
	user.POST("/blobs/:id/confirm", a.confirmBlob)
	internal := router.Group("/internal", a.authenticate(true))
	internal.GET("/scopes/:scope_type/:id/access", a.scopeAccess)
	internal.GET("/conversations/:id/sandbox", a.getSandbox)
	internal.PUT("/conversations/:id/sandbox", a.setSandbox)
	return router
}

func (a *Application) cors(c *gin.Context) {
	origin := c.GetHeader("Origin")
	if origin != "" {
		c.Writer.Header().Add("Vary", "Origin")
		if slices.Contains(a.config.Origins, origin) {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Credentials", "true")
		}
	}
	if c.Request.Method == http.MethodOptions && c.GetHeader("Access-Control-Request-Method") != "" {
		if !slices.Contains(a.config.Origins, origin) {
			c.AbortWithStatus(http.StatusBadRequest)
			return
		}
		c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		c.Header("Access-Control-Allow-Headers", c.GetHeader("Access-Control-Request-Headers"))
		c.Header("Access-Control-Max-Age", "600")
		c.AbortWithStatus(http.StatusOK)
		return
	}
	c.Next()
}

func (a *Application) authenticate(internal bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		p, err := a.config.Auth.Principal(c.Request)
		if err != nil {
			a.fail(c, err)
			c.Abort()
			return
		}
		if internal && p.Via != "service" {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"detail": "Service identity required"})
			return
		}
		if internal {
			c.Header("Cache-Control", "no-store")
		}
		c.Set("principal", p)
		c.Next()
	}
}

func principal(c *gin.Context) auth.Principal {
	return c.MustGet("principal").(auth.Principal)
}

func decode[T any](c *gin.Context, result *T) bool {
	decoder := json.NewDecoder(c.Request.Body)
	value := result
	if err := decoder.Decode(&value); err != nil || value == nil {
		invalid(c, "body", "Expected a JSON object")
		return false
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		invalid(c, "body", "Expected one JSON object")
		return false
	}
	return true
}

func invalid(c *gin.Context, location, message string) {
	c.JSON(http.StatusUnprocessableEntity, gin.H{"detail": []gin.H{{
		"loc": []string{location}, "msg": message, "type": "value_error",
	}}})
}

func (a *Application) respond(c *gin.Context, status int, result any, err error) {
	if err != nil {
		a.fail(c, err)
		return
	}
	if status == http.StatusNoContent {
		c.Status(status)
		return
	}
	c.JSON(status, result)
}

func (a *Application) fail(c *gin.Context, err error) {
	status, detail := http.StatusInternalServerError, "Conversation service request failed"
	var code string
	switch {
	case errors.Is(err, auth.ErrUnauthenticated):
		status, code, detail = http.StatusUnauthorized, "UNAUTHENTICATED", "Valid credentials are required"
	case errors.Is(err, auth.ErrDeactivated):
		status, code, detail = http.StatusForbidden, "ACCOUNT_DEACTIVATED", "An organization admin removed this account from the organization."
	case errors.Is(err, auth.ErrNotFound):
		status, code, detail = http.StatusUnauthorized, "SYNC_REQUIRED", "User not provisioned. Call POST /me/sync first."
	case errors.Is(err, auth.ErrLookup):
		status, detail = http.StatusServiceUnavailable, "Identity service unavailable"
	case errors.Is(err, data.ErrNotFound):
		status, detail = http.StatusNotFound, err.Error()
	case errors.Is(err, data.ErrForbidden):
		status, detail = http.StatusForbidden, err.Error()
	case errors.Is(err, data.ErrConflict):
		status, detail = http.StatusConflict, err.Error()
	default:
		a.logger.Error("conversation request failed", "route", c.FullPath(), "error", err)
	}
	if status == http.StatusUnauthorized {
		c.Header("WWW-Authenticate", "Bearer")
	}
	if code != "" {
		c.JSON(status, gin.H{"detail": gin.H{"code": code, "message": detail}})
		return
	}
	c.JSON(status, gin.H{"detail": detail})
}
