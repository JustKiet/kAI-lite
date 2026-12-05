package mcpconnector

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/gin-gonic/gin"
)

type gatewayTestResolver struct{}

func (gatewayTestResolver) ByUserID(_ context.Context, userID string) (auth.PrincipalRecord, error) {
	return auth.PrincipalRecord{UserID: userID}, nil
}

func (gatewayTestResolver) BySubject(context.Context, string) (auth.PrincipalRecord, error) {
	return auth.PrincipalRecord{}, auth.ErrNotFound
}

func TestGatewayCredentialRouteRequiresIndependentServiceIdentity(t *testing.T) {
	platformKey, gatewayKey := strings.Repeat("p", 32), strings.Repeat("g", 32)
	config, err := NewGatewayConfig("http://svc-mcp-gateway:8006", gatewayKey, platformKey)
	if err != nil {
		t.Fatal(err)
	}
	platform, err := auth.NewServiceIdentity("svc-mcp-gateway", platformKey)
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := auth.NewServiceIdentity("svc-mcp-gateway", gatewayKey)
	if err != nil {
		t.Fatal(err)
	}
	api := &httpapi.API{Auth: auth.Authenticator{Identity: platform, Resolver: gatewayTestResolver{}}}
	router := gin.New()
	New(nil, api, Config{Connectors: &ConnectorConfig{Gateway: config}}).RegisterRoutes(router)
	const path = "/internal/mcp-gateway/agents/agent-1/connectors/connector-1/credential"
	for _, tc := range []struct {
		name, path, token string
		status            int
	}{
		{"shared platform key", path, platform.Mint("user"), http.StatusUnauthorized},
		{"wrong service", path, config.identity.Mint("user"), http.StatusUnauthorized},
		{"gateway reaches request validation", path, gateway.Mint("user"), http.StatusUnprocessableEntity},
		{"legacy grant disabled", "/internal/connectors/connector-1/credential", platform.Mint("user"), http.StatusNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader("{}"))
			request.Header.Set(auth.IdentityHeader, tc.token)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != tc.status {
				t.Fatalf("status = %d, want %d", response.Code, tc.status)
			}
		})
	}
}
