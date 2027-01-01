package mcpconnector

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
)

type GatewayConfig struct {
	signingKey []byte
	url        string
	identity   *auth.ServiceIdentity
	client     *http.Client
}

func NewGatewayConfig(address, key, platformKey string) (*GatewayConfig, error) {
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") ||
		u.User != nil || u.Fragment != "" || u.RawQuery != "" {
		return nil, errors.New("MCP_GATEWAY_URL must be an HTTP or HTTPS service URL")
	}
	if key == platformKey {
		return nil, errors.New("MCP_GATEWAY_SIGNING_KEY must be independent of INTERNAL_SIGNING_KEY")
	}
	identity, err := auth.NewServiceIdentity("svc-agent-mgmt", key)
	if err != nil {
		return nil, errors.New("MCP_GATEWAY_SIGNING_KEY must be at least 32 bytes")
	}
	return &GatewayConfig{
		signingKey: []byte(key), url: strings.TrimRight(u.String(), "/"), identity: identity,
		client: &http.Client{
			Transport: &http.Transport{}, Timeout: 15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

type builtin struct {
	Key         string     `json:"key"`
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Tools       []toolInfo `json:"tools"`
}

func (g *GatewayConfig) toolURL() string { return g.url + "/mcp" }

// verifyRequest checks the gateway's signature over the method, path, acting
// identity, time, nonce and body. The caller must still reject reused nonces.
func (g *GatewayConfig) verifyRequest(r *http.Request, body []byte) bool {
	stamp, nonce := r.Header.Get("X-Gateway-Time"), r.Header.Get("X-Gateway-Nonce")
	ts, err := strconv.ParseInt(stamp, 10, 64)
	now := time.Now().Unix()
	if err != nil || ts < now-30 || ts > now+5 || len(nonce) != 32 || r.URL.RawQuery != "" {
		return false
	}
	sig, err := hex.DecodeString(r.Header.Get("X-Gateway-Signature"))
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, g.signingKey)
	io.WriteString(mac, strings.Join([]string{"kai.gateway.v1", r.Method, r.URL.EscapedPath(), r.Header.Get(auth.IdentityHeader), stamp, nonce, ""}, "\n"))
	mac.Write(body)
	return hmac.Equal(sig, mac.Sum(nil))
}

func (g *GatewayConfig) request(ctx context.Context, method, path, user string, input any, result any) error {
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return err
		}
		body = bytes.NewReader(data)
	}
	request, err := http.NewRequestWithContext(ctx, method, g.url+path, body)
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set(auth.IdentityHeader, g.identity.Mint(user))
	response, err := g.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return errors.New("MCP gateway rejected the request")
	}
	return json.NewDecoder(io.LimitReader(response.Body, 4<<20)).Decode(result)
}

func (g *GatewayConfig) builtins(ctx context.Context, user string) (map[string]builtin, error) {
	if g == nil {
		return nil, errors.New("MCP gateway is not configured")
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var result struct {
		Builtins []builtin `json:"builtins"`
	}
	if err := g.request(ctx, http.MethodGet, "/internal/builtins", user, nil, &result); err != nil {
		return nil, err
	}
	byKey := make(map[string]builtin, len(result.Builtins))
	for _, item := range result.Builtins {
		byKey[item.Key] = item
	}
	return byKey, nil
}

type gatewayInspection struct {
	OK          bool       `json:"ok"`
	Initialized bool       `json:"initialized"`
	Status      int        `json:"status_code"`
	Challenge   string     `json:"challenge"`
	Server      *string    `json:"server_name"`
	Tools       []toolInfo `json:"tools"`
}

func (g *GatewayConfig) inspect(ctx context.Context, c connector, user, address, name, value string) (gatewayInspection, error) {
	input := struct {
		URL        string            `json:"url"`
		Transport  string            `json:"transport"`
		BuiltinKey string            `json:"builtin_key,omitempty"`
		Credential *credentialHeader `json:"credential,omitempty"`
	}{URL: address, Transport: common.Value(c.Transport)}
	if c.Builtin {
		input.BuiltinKey = common.Value(c.BuiltinKey)
		if input.BuiltinKey == "" {
			return gatewayInspection{}, errors.New("Missing built-in connector key")
		}
	}
	if name != "" && !c.Builtin {
		input.Credential = &credentialHeader{Name: name, Value: value}
	}
	var result gatewayInspection
	err := g.request(ctx, http.MethodPost, "/internal/inspect", user, input, &result)
	return result, err
}
