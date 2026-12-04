package mcpconnector

import (
	"context"
	"sync"
	"time"

	platformauth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/gin-gonic/gin"
)

type Config struct {
	Connectors *ConnectorConfig
}

type Service struct {
	db           *ent.Client
	api          *httpapi.API
	cfg          Config
	builtinMu    sync.Mutex
	builtinRetry map[string]time.Time
}

func New(db *ent.Client, api *httpapi.API, cfg Config) *Service {
	return &Service{db: db, api: api, cfg: cfg, builtinRetry: make(map[string]time.Time)}
}

func (s *Service) RegisterRoutes(router *gin.Engine) {
	register := httpapi.Register
	secure := s.api.Secure
	register(router, "GET", "/mcp-connectors", secure(s.listConnectors))
	register(router, "POST", "/mcp-connectors", secure(s.createConnector))
	register(router, "POST", "/mcp-connectors/probe", secure(s.probeConnector))
	register(router, "GET", "/mcp-connectors/:connector_id", secure(s.getConnector))
	register(router, "PATCH", "/mcp-connectors/:connector_id", secure(s.updateConnector))
	register(router, "DELETE", "/mcp-connectors/:connector_id", secure(s.deleteConnector))
	register(router, "PUT", "/mcp-connectors/:connector_id/credential", secure(s.putCredential))
	register(router, "DELETE", "/mcp-connectors/:connector_id/credential", secure(s.deleteCredential))
	register(router, "POST", "/mcp-connectors/:connector_id/test", secure(s.testConnector))
	register(router, "GET", "/mcp-connectors/oauth/client-metadata.json", s.clientMetadata)
	register(router, "GET", "/mcp-connectors/oauth/callback", s.oauthCallback)
	register(router, "POST", "/mcp-connectors/:connector_id/oauth/start", secure(s.startOAuth))
	register(router, "GET", "/agents/:agent_id/connectors", secure(s.listAgentConnectors))
	register(router, "PUT", "/agents/:agent_id/connectors/:connector_id", secure(s.attachConnector))
	register(router, "DELETE", "/agents/:agent_id/connectors/:connector_id", secure(s.detachConnector))
	register(router, "GET", "/internal/agents/:agent_id/toolset", secure(s.toolset))
	register(router, "POST", "/internal/connectors/:connector_id/credential", secure(s.issueCredential))
	if s.cfg.Connectors.ExaKey != "" {
		router.Any("/mcp/exa", gin.WrapH(s.api.Auth.MCPIdentity(s.exaHandler())))
	}
}

func (s *Service) CopyAgentConnectors(ctx context.Context, db *ent.Client, from, to string, p platformauth.PrincipalRecord) error {
	return s.copyConnectors(ctx, db, from, to, p)
}

func withTx(s *Service, ctx context.Context, fn func(*ent.Client) error) error {
	return httpapi.WithTx(ctx, s.db, fn)
}
