package mcpconnector

import (
	"context"
	"net/http"

	platformauth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/gin-gonic/gin"
)

type Config struct {
	Connectors *ConnectorConfig
}

type Service struct {
	db  *ent.Client
	api *httpapi.API
	cfg Config
}

func New(db *ent.Client, api *httpapi.API, cfg Config) *Service {
	return &Service{db: db, api: api, cfg: cfg}
}

func (s *Service) RegisterRoutes(router *gin.Engine) {
	register := httpapi.Register
	secure := s.api.Secure
	register(router, "GET", "/mcp-connectors/marketplace/catalog", secure(s.catalog))
	register(router, "GET", "/mcp-connectors/marketplace/preview/:toolkit", secure(s.previewToolkit))
	register(router, "POST", "/mcp-connectors/marketplace/install/:toolkit", secure(s.install))
	register(router, "POST", "/mcp-connectors/:connector_id/composio", secure(s.marketAccount))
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
	if s.cfg.Connectors.Sheets != nil {
		register(router, "GET", sheetsCallback, s.googleCallback)
		register(router, "POST", "/mcp-connectors/:connector_id/sheets", secure(s.sheetAccount))
	}
	if gateway := s.cfg.Connectors.Gateway; gateway != nil {
		api := *s.api
		api.Auth.Identity = gateway.identity
		gatewayOnly := func(fn httpapi.Action) http.HandlerFunc {
			handle := api.Secure(fn)
			return func(w http.ResponseWriter, r *http.Request) {
				claims, err := api.Auth.Service(r)
				if err != nil || claims.Service != "svc-mcp-gateway" {
					api.Failure(w, r, platformauth.ErrUnauthenticated)
					return
				}
				handle(w, r)
			}
		}
		register(router, "GET", "/internal/mcp-gateway/agents/:agent_id/toolset", gatewayOnly(s.toolset))
		register(router, "POST", "/internal/mcp-gateway/agents/:agent_id/connectors/:connector_id/credential", gatewayOnly(s.issueGatewayCredential))
		register(router, "POST", "/internal/mcp-gateway/agents/:agent_id/connectors/:connector_id/composio", gatewayOnly(s.executeMarket))
		if s.cfg.Connectors.Sheets != nil {
			register(router, "POST", "/internal/mcp-gateway/agents/:agent_id/connectors/:connector_id/sheets/read-range", gatewayOnly(s.readSheet))
		}
	}
}

func (s *Service) CopyAgentConnectors(ctx context.Context, db *ent.Client, from, to string, p platformauth.PrincipalRecord) error {
	return s.copyConnectors(ctx, db, from, to, p)
}

func withTx(s *Service, ctx context.Context, fn func(*ent.Client) error) error {
	return httpapi.WithTx(ctx, s.db, fn)
}
