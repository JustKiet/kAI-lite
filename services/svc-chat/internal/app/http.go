package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/google/uuid"
)

type Config struct {
	Auth       auth.Authenticator
	Origins    []string
	OwnerTTL   time.Duration
	RelayLimit time.Duration
	Poll       time.Duration
	Batch      int64
}

type Application struct {
	Config
	Platform Platform
	Models   Models
	Runs     Runs
	Events   Events
	Prepare  func(context.Context) (Dispatch, error)
	Logger   *slog.Logger
}

func (a *Application) Handler() http.Handler {
	router := gin.New()
	router.RedirectTrailingSlash = false
	router.HandleMethodNotAllowed = true
	_ = router.SetTrustedProxies(nil)
	router.Use(gin.Recovery(), a.cors)
	router.GET("/health", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"status": "ok"}) })
	chat := router.Group("/chat", a.authenticate)
	chat.POST("/query", a.query)
	chat.GET("/runs/:run_id/stream", a.resume)
	chat.POST("/runs/:run_id/cancel", a.cancel)
	return router
}

func (a *Application) cors(c *gin.Context) {
	origin := c.GetHeader("Origin")
	allowed := origin != "" && slices.Contains(a.Origins, origin)
	if origin != "" {
		c.Writer.Header().Add("Vary", "Origin")
	}
	if allowed {
		c.Header("Access-Control-Allow-Origin", origin)
		c.Header("Access-Control-Allow-Credentials", "true")
	}
	if c.Request.Method == http.MethodOptions && c.GetHeader("Access-Control-Request-Method") != "" {
		if !allowed {
			c.AbortWithStatus(http.StatusBadRequest)
			return
		}
		c.Header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		c.Header("Access-Control-Allow-Headers", c.GetHeader("Access-Control-Request-Headers"))
		c.Header("Access-Control-Max-Age", "600")
		c.AbortWithStatus(http.StatusOK)
		return
	}
	c.Next()
}

func (a *Application) authenticate(c *gin.Context) {
	p, err := a.Auth.Principal(c.Request)
	if err == nil && p.UserID != "" {
		c.Set("user_id", p.UserID)
		c.Next()
		return
	}
	switch {
	case errors.Is(err, auth.ErrLookup):
		detail(c, http.StatusServiceUnavailable, "Identity service unavailable")
	case errors.Is(err, auth.ErrDeactivated):
		detail(c, http.StatusForbidden, gin.H{"code": "ACCOUNT_DEACTIVATED", "message": "An organization admin removed this account from the organization."})
	case errors.Is(err, auth.ErrNotFound):
		c.Header("WWW-Authenticate", "Bearer")
		detail(c, http.StatusUnauthorized, gin.H{"code": "SYNC_REQUIRED", "message": "User not provisioned. Call POST /me/sync first."})
	default:
		c.Header("WWW-Authenticate", "Bearer")
		detail(c, http.StatusUnauthorized, gin.H{"code": "UNAUTHENTICATED", "message": "Valid credentials are required"})
	}
	c.Abort()
}

func detail(c *gin.Context, status int, value any) {
	c.JSON(status, gin.H{"detail": value})
}

func invalid(c *gin.Context, location, field, message string) {
	detail(c, http.StatusUnprocessableEntity, []gin.H{
		{"loc": []string{location, field}, "msg": message, "type": "value_error"},
	})
}

func decodeQuery(c *gin.Context) *Query {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
	decoder := json.NewDecoder(c.Request.Body)
	decoder.UseNumber()
	var query *Query
	if err := decoder.Decode(&query); err != nil || query == nil || decoder.Decode(new(any)) != io.EOF {
		invalid(c, "body", "query", "Expected a single JSON object")
		return nil
	}
	if err := binding.Validator.ValidateStruct(query); err != nil {
		invalid(c, "body", "query", "Invalid chat query fields")
		return nil
	}
	for _, field := range []*string{query.ConversationID, query.AgentID, query.ProjectID} {
		if field != nil && (*field == "." || *field == ".." || strings.ContainsAny(*field, "/\\\r\n")) {
			invalid(c, "body", "query", "Invalid resource identifier")
			return nil
		}
	}
	return query
}

func (a *Application) ownsRun(c *gin.Context) (string, bool) {
	id := c.Param("run_id")
	run, err := uuid.Parse(id)
	if err != nil || run.String() != id {
		detail(c, http.StatusNotFound, "Run not found")
		return "", false
	}
	ctx := c.Request.Context()
	owner, found, err := a.Runs.Lookup(ctx, run)
	if err == nil && !found {
		owner, err = a.Events.LegacyOwner(ctx, id)
	}
	if err != nil {
		a.Logger.Warn("could not check run ownership", "run_id", id, "error", err)
		detail(c, http.StatusServiceUnavailable, "Run ownership unavailable")
		return "", false
	}
	if owner != c.GetString("user_id") {
		detail(c, http.StatusNotFound, "Run not found")
		return "", false
	}
	return id, true
}

func (a *Application) cancel(c *gin.Context) {
	run, ok := a.ownsRun(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 5*time.Second)
	defer cancel()
	if err := a.Events.Cancel(ctx, run); err != nil {
		a.Logger.Warn("could not signal cancellation", "run_id", run, "error", err)
	}
	c.JSON(http.StatusAccepted, nil)
}
