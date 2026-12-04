package app

import (
	"context"
	"log/slog"
	"net/http"

	platformauth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/agent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/catalog"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/skill"
	"github.com/gin-gonic/gin"
)

type Config struct {
	Auth        platformauth.Authenticator
	Origins     []string
	Storage     *skill.Storage
	Catalog     *catalog.Catalog
	Connectors  *mcpconnector.ConnectorConfig
	UploadLimit int64
}

type Application struct {
	api        *httpapi.API
	agents     *agent.Service
	skills     *skill.Service
	connectors *mcpconnector.Service
	catalog    *catalog.Catalog
}

func New(db *ent.Client, cfg Config, logger *slog.Logger) *Application {
	api := &httpapi.API{Auth: cfg.Auth, Origins: cfg.Origins, Logger: logger}
	connectors := mcpconnector.New(db, api, mcpconnector.Config{Connectors: cfg.Connectors})
	skills := skill.New(db, api, skill.Config{Storage: cfg.Storage, UploadLimit: cfg.UploadLimit})
	agents := agent.New(db, api, cfg.Catalog, connectors)
	return &Application{api: api, agents: agents, skills: skills, connectors: connectors, catalog: cfg.Catalog}
}

func (a *Application) Handler() http.Handler {
	router := gin.New()
	router.RedirectTrailingSlash = false
	router.HandleMethodNotAllowed = true
	router.UseEscapedPath = true
	router.UnescapePathValues = false
	_ = router.SetTrustedProxies(nil)
	router.NoRoute(func(c *gin.Context) { http.NotFound(c.Writer, c.Request) })
	router.NoMethod(func(c *gin.Context) {
		http.Error(c.Writer, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
	})
	router.Use(a.api.CORS)
	httpapi.Register(router, http.MethodGet, "/health", func(w http.ResponseWriter, _ *http.Request) {
		httpapi.Respond(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	httpapi.Register(router, http.MethodGet, "/models", a.catalog.Serve)
	a.agents.RegisterRoutes(router)
	a.skills.RegisterRoutes(router)
	a.connectors.RegisterRoutes(router)
	return router
}

func (a *Application) RunBlobCleanup(ctx context.Context) {
	a.skills.RunBlobCleanup(ctx)
}
