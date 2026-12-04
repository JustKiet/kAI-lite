package skill

import (
	"context"

	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/gin-gonic/gin"
)

type Config struct {
	Storage     *Storage
	UploadLimit int64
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
	register(router, "GET", "/skills", secure(s.listSkills))
	register(router, "POST", "/skills", secure(s.createSkill))
	register(router, "POST", "/skills/upload-url", secure(s.uploadURL))
	register(router, "POST", "/skills/confirm-upload", secure(s.confirmUpload))
	register(router, "GET", "/skills/:skill_id", secure(s.getSkill))
	register(router, "GET", "/skills/:skill_id/files", secure(s.skillFiles))
	register(router, "GET", "/skills/:skill_id/files/*path", secure(s.skillFileURL))
	register(router, "PATCH", "/skills/:skill_id", secure(s.updateSkill))
	register(router, "DELETE", "/skills/:skill_id", secure(s.deleteSkill))
	register(router, "GET", "/agents/:agent_id/skills", secure(s.agentSkills))
	register(router, "GET", "/agents/:agent_id/skills/bundle", secure(s.skillBundle))
	register(router, "POST", "/agents/:agent_id/skills/:skill_id", secure(s.enableSkill))
	register(router, "DELETE", "/agents/:agent_id/skills/:skill_id", secure(s.disableSkill))
}

func withTx(s *Service, ctx context.Context, fn func(*ent.Client) error) error {
	return httpapi.WithTx(ctx, s.db, fn)
}
