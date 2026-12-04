package agent

import (
	"context"

	platformauth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/catalog"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/gin-gonic/gin"
)

type ConnectorCopier interface {
	CopyAgentConnectors(context.Context, *ent.Client, string, string, platformauth.PrincipalRecord) error
}

type Service struct {
	db              *ent.Client
	api             *httpapi.API
	catalog         *catalog.Catalog
	connectorCopier ConnectorCopier
}

func New(db *ent.Client, api *httpapi.API, modelCatalog *catalog.Catalog, connectorCopier ConnectorCopier) *Service {
	return &Service{db: db, api: api, catalog: modelCatalog, connectorCopier: connectorCopier}
}

func (s *Service) RegisterRoutes(router *gin.Engine) {
	register := httpapi.Register
	secure := s.api.Secure
	register(router, "GET", "/agents", secure(s.listAgents))
	register(router, "POST", "/agents", secure(s.createAgent))
	register(router, "GET", "/agents/:agent_id", secure(s.getAgent))
	register(router, "PATCH", "/agents/:agent_id", secure(s.updateAgent))
	register(router, "DELETE", "/agents/:agent_id", secure(s.deleteAgent))
	register(router, "POST", "/agents/:agent_id/duplicate", secure(s.duplicateAgent))
}

func RequireAccess(ctx context.Context, db *ent.Client, id string, p platformauth.PrincipalRecord, write bool) error {
	_, err := requireAgent(ctx, db, id, p, write)
	return err
}

func Require(ctx context.Context, db *ent.Client, id string, p platformauth.PrincipalRecord, write bool) (Record, error) {
	return requireAgent(ctx, db, id, p, write)
}

func withTx(s *Service, ctx context.Context, fn func(*ent.Client) error) error {
	return httpapi.WithTx(ctx, s.db, fn)
}
