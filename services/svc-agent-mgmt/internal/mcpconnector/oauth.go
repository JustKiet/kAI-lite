package mcpconnector

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/agentmcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpcredential"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpoauthclient"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/oauthflow"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

const (
	callbackPath       = "/mcp-connectors/oauth/callback"
	clientMetadataPath = "/mcp-connectors/oauth/client-metadata.json"
)

var (
	challengeMetadata = regexp.MustCompile(`(?i)\bresource_metadata="([^"]+)"`)
	challengeScope    = regexp.MustCompile(`(?i)\bscope="([^"]+)"`)
)

type oauthRegistration struct {
	Issuer        string
	Authorization string
	Token         string
	Registration  *string
	ClientID      string
	ClientSecret  []byte
	Scopes        []string
}

type protectedResource struct {
	Resource             string   `json:"resource"`
	AuthorizationServers []string `json:"authorization_servers"`
	Scopes               []string `json:"scopes_supported"`
}

type serverMetadata struct {
	Issuer         string   `json:"issuer"`
	Authorization  string   `json:"authorization_endpoint"`
	Token          string   `json:"token_endpoint"`
	Registration   string   `json:"registration_endpoint"`
	Scopes         []string `json:"scopes_supported"`
	PKCEMethods    []string `json:"code_challenge_methods_supported"`
	ClientMetadata bool     `json:"client_id_metadata_document_supported"`
}

func oauthUpstream(message string) error {
	return httpapi.HTTPError{Status: 502, Message: message}
}

func (c *ConnectorConfig) metadataURL() string {
	if strings.HasPrefix(c.PublicURL, "https://") {
		return c.PublicURL + clientMetadataPath
	}
	return ""
}

func (c *ConnectorConfig) registrationPayload(name string) map[string]any {
	return map[string]any{
		"client_name": name, "redirect_uris": []string{c.PublicURL + callbackPath},
		"grant_types": []string{"authorization_code", "refresh_token"}, "response_types": []string{"code"},
		"token_endpoint_auth_method": "none", "application_type": "web",
	}
}

func (s *Service) clientMetadata(w http.ResponseWriter, r *http.Request) {
	meta := s.cfg.Connectors.metadataURL()
	if meta == "" {
		s.api.Failure(w, r, httpapi.Missing("Client metadata"))
		return
	}
	payload := s.cfg.Connectors.registrationPayload("LLM Platform")
	payload["client_id"] = meta
	httpapi.Respond(w, 200, payload)
}

func (c *ConnectorConfig) requestJSON(ctx context.Context, client *http.Client, method, address, contentType string, data io.Reader, dest any) error {
	u, err := c.policy.parse(address)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), data)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := client.Do(req)
	if err != nil {
		return oauthUpstream("Could not contact the OAuth server")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		return oauthStatus{res.StatusCode}
	}
	dec := json.NewDecoder(io.LimitReader(res.Body, 1<<20))
	if err := dec.Decode(dest); err != nil {
		return oauthUpstream("The OAuth server returned invalid JSON")
	}
	return nil
}

type oauthStatus struct{ status int }

func (e oauthStatus) Error() string { return fmt.Sprintf("OAuth server returned HTTP %d", e.status) }

func (c *ConnectorConfig) discoverOAuth(ctx context.Context, resource *url.URL, transport string) (serverMetadata, []string, error) {
	client := c.policy.client(nil, "", "", false)
	protectedURLs := []string{}
	var challengeScopes []string
	method := http.MethodPost
	var body io.Reader = strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"kAI Desktop","version":"1"}}}`)
	if transport == "sse" {
		method, body = http.MethodGet, nil
	}
	req, err := http.NewRequestWithContext(ctx, method, resource.String(), body)
	if err != nil {
		return serverMetadata{}, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if res, err := client.Do(req); err == nil {
		res.Body.Close()
		challenge := res.Header.Get("WWW-Authenticate")
		if match := challengeMetadata.FindStringSubmatch(challenge); res.StatusCode == 401 && len(match) > 1 {
			protectedURLs = append(protectedURLs, match[1])
		}
		if match := challengeScope.FindStringSubmatch(challenge); len(match) > 1 {
			challengeScopes = strings.Fields(match[1])
		}
	}
	base := origin(resource)
	resourcePath := strings.TrimRight(resource.EscapedPath(), "/")
	if resourcePath != "" {
		protectedURLs = append(protectedURLs, base+"/.well-known/oauth-protected-resource"+resourcePath)
	}
	protectedURLs = append(protectedURLs, base+"/.well-known/oauth-protected-resource")
	var protected protectedResource
	for _, address := range protectedURLs {
		var candidate protectedResource
		if c.requestJSON(ctx, client, http.MethodGet, address, "", nil, &candidate) == nil && len(candidate.AuthorizationServers) > 0 {
			if candidate.Resource != "" && strings.TrimRight(candidate.Resource, "/") != strings.TrimRight(resource.String(), "/") {
				continue
			}
			protected = candidate
			break
		}
	}
	issuers := protected.AuthorizationServers
	if len(issuers) == 0 {
		issuers = []string{resource.String(), base}
	}
	for _, candidate := range issuers {
		issuer, err := c.policy.parse(candidate)
		if err != nil {
			continue
		}
		root, path := origin(issuer), strings.TrimRight(issuer.EscapedPath(), "/")
		queryURLs := []string{root + "/.well-known/oauth-authorization-server" + path, root + "/.well-known/openid-configuration" + path, root + path + "/.well-known/openid-configuration"}
		for _, address := range slices.Compact(queryURLs) {
			var meta serverMetadata
			if c.requestJSON(ctx, client, http.MethodGet, address, "", nil, &meta) != nil || strings.TrimRight(meta.Issuer, "/") != strings.TrimRight(candidate, "/") ||
				meta.Authorization == "" || meta.Token == "" {
				continue
			}
			if len(meta.PKCEMethods) > 0 && !slices.Contains(meta.PKCEMethods, "S256") {
				return serverMetadata{}, nil, oauthUpstream("The OAuth server does not support S256 PKCE")
			}
			for _, endpoint := range []string{meta.Authorization, meta.Token, meta.Registration} {
				if endpoint != "" {
					if _, err := c.policy.check(ctx, endpoint); err != nil {
						return serverMetadata{}, nil, oauthUpstream("The OAuth server advertised a disallowed endpoint")
					}
				}
			}
			if len(challengeScopes) == 0 {
				challengeScopes = protected.Scopes
			}
			if len(challengeScopes) == 0 {
				challengeScopes = meta.Scopes
			}
			return meta, challengeScopes, nil
		}
	}
	return serverMetadata{}, nil, oauthUpstream("Could not discover the connector's OAuth authorization server")
}

func getOAuthClient(ctx context.Context, db *ent.Client, id string) (oauthRegistration, error) {
	row, err := db.MCPOAuthClient.Query().Where(mcpoauthclient.McpConnectorIDEQ(id)).
		Order(ent.Desc(mcpoauthclient.FieldUpdatedAt), ent.Asc(mcpoauthclient.FieldID)).First(ctx)
	if err != nil {
		return oauthRegistration{}, err
	}
	return oauthRegistration{
		Issuer: row.Issuer, Authorization: row.AuthorizationEndpoint, Token: row.TokenEndpoint,
		Registration: row.RegistrationEndpoint, ClientID: row.ClientID, ClientSecret: row.ClientSecretEncrypted, Scopes: row.ScopesSupported,
	}, nil
}

func (c *ConnectorConfig) registerOAuth(ctx context.Context, db *ent.Client, conn connector) (oauthRegistration, error) {
	record, err := getOAuthClient(ctx, db, conn.ID)
	if !ent.IsNotFound(err) {
		return record, err
	}
	resource, err := c.policy.check(ctx, common.Value(conn.URL))
	if err != nil {
		return record, err
	}
	meta, scopes, err := c.discoverOAuth(ctx, resource, common.Value(conn.Transport))
	if err != nil {
		return record, err
	}
	record = oauthRegistration{Issuer: meta.Issuer, Authorization: meta.Authorization, Token: meta.Token, Scopes: scopes}
	if meta.Registration != "" {
		record.Registration = &meta.Registration
	}
	if meta.ClientMetadata {
		record.ClientID = c.metadataURL()
	}
	if record.ClientID == "" && meta.Registration != "" {
		payload := c.registrationPayload("LLM Platform (" + common.Value(conn.Name) + ")")
		requested := conn.Scopes
		if len(requested) == 0 {
			requested = scopes
		}
		if len(requested) > 0 {
			payload["scope"] = strings.Join(requested, " ")
		}
		data, err := json.Marshal(payload)
		if err != nil {
			return record, err
		}
		var result struct {
			ID     string `json:"client_id"`
			Secret string `json:"client_secret"`
		}
		if err := c.requestJSON(ctx, c.policy.client(nil, "", "", false), http.MethodPost, meta.Registration, "application/json", bytes.NewReader(data), &result); err != nil {
			return record, oauthUpstream("OAuth client registration failed")
		}
		record.ClientID = result.ID
		record.ClientSecret, err = c.encrypt(result.Secret)
		if err != nil {
			return record, err
		}
	}
	if record.ClientID == "" || len(record.ClientID) > 255 {
		return record, oauthUpstream("The OAuth server did not provide a usable client registration")
	}
	metadata, err := json.Marshal(meta)
	if err != nil {
		return record, err
	}
	now := common.UTC()
	create := db.MCPOAuthClient.Create().SetID(common.UID()).SetMcpConnectorID(conn.ID).
		SetIssuer(record.Issuer).SetAuthorizationEndpoint(record.Authorization).SetTokenEndpoint(record.Token).
		SetNillableRegistrationEndpoint(record.Registration).SetClientID(record.ClientID).
		SetServerMetadata(metadata).SetCreatedAt(now).SetUpdatedAt(now)
	if record.ClientSecret != nil {
		create.SetClientSecretEncrypted(record.ClientSecret)
	}
	if scopes != nil {
		create.SetScopesSupported(scopes)
	}
	return record, create.Exec(ctx)
}

type oauthFlow struct {
	UserID      string   `json:"user_id"`
	ConnectorID string   `json:"connector_id"`
	Resource    string   `json:"resource"`
	Issuer      string   `json:"issuer"`
	ClientID    string   `json:"client_id"`
	Verifier    []byte   `json:"verifier"`
	Scopes      []string `json:"scopes"`
	ReturnTo    string   `json:"return_to"`
}

func opaqueToken() string {
	var raw [32]byte
	_, _ = rand.Read(raw[:])
	return base64.RawURLEncoding.EncodeToString(raw[:])
}

func (s *Service) startOAuth(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	cfg := s.cfg.Connectors
	returnTo := r.URL.Query().Get("return_to")
	if len(returnTo) > 500 {
		return httpapi.Invalid("return_to is too long")
	}
	var authorizationURL string
	err := withTx(s, ctx, func(tx *ent.Client) error {
		id := r.PathValue("connector_id")
		if _, err := tx.MCPConnector.Query().Where(mcpconnector.IDEQ(id)).ForUpdate().OnlyID(ctx); err != nil {
			if ent.IsNotFound(err) {
				return httpapi.Missing("Connector")
			}
			return err
		}
		conn, err := s.requireConnector(ctx, tx, id, p, false)
		if err != nil {
			return err
		}
		if conn.Builtin || common.Value(conn.AuthType) != "oauth2" {
			return httpapi.Conflict("This connector does not use OAuth")
		}
		record, err := cfg.registerOAuth(ctx, tx, conn)
		if err != nil {
			return err
		}
		endpoint, err := cfg.policy.check(ctx, record.Authorization)
		if err != nil {
			return oauthUpstream("OAuth authorization endpoint is not permitted")
		}
		verifier, state := opaqueToken(), opaqueToken()
		encrypted, err := cfg.encrypt(verifier)
		if err != nil {
			return err
		}
		scopes := conn.Scopes
		if len(scopes) == 0 {
			scopes = record.Scopes
		}
		flow := oauthFlow{p.UserID, conn.ID, common.Value(conn.URL), record.Issuer, record.ClientID, encrypted, scopes, returnTo}
		data, err := json.Marshal(flow)
		if err != nil {
			return err
		}
		now := common.UTC()
		if _, err := tx.OAuthFlow.Delete().Where(oauthflow.ExpiresAtLT(now)).Exec(ctx); err != nil {
			return err
		}
		if err := tx.OAuthFlow.Create().SetID(state).SetConnectorID(conn.ID).SetExpiresAt(now.Add(10 * time.Minute)).SetFlow(data).Exec(ctx); err != nil {
			return err
		}
		sum := sha256.Sum256([]byte(verifier))
		q := endpoint.Query()
		q.Set("response_type", "code")
		q.Set("client_id", record.ClientID)
		q.Set("redirect_uri", cfg.PublicURL+callbackPath)
		q.Set("state", state)
		q.Set("code_challenge", base64.RawURLEncoding.EncodeToString(sum[:]))
		q.Set("code_challenge_method", "S256")
		q.Set("resource", flow.Resource)
		if len(scopes) > 0 {
			q.Set("scope", strings.Join(scopes, " "))
		}
		endpoint.RawQuery = q.Encode()
		authorizationURL = endpoint.String()
		return nil
	})
	if err == nil {
		httpapi.Respond(w, 200, map[string]string{"authorize_url": authorizationURL})
	}
	return err
}

func (s *Service) oauthCallback(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	state := q.Get("state")
	if len(state) != 43 {
		s.oauthPage(w, r, "error", "This authorization link is not valid.", "")
		return
	}
	flow, err := s.consumeOAuthFlow(ctx, state)
	if err != nil || flow.UserID == "" || (q.Has("iss") && q.Get("iss") != flow.Issuer) {
		s.oauthPage(w, r, "error", "This authorization link is invalid or has expired.", "")
		return
	}
	if q.Get("error") != "" {
		s.oauthPage(w, r, "denied", "The authorization server denied access.", flow.ReturnTo)
		return
	}
	if code := q.Get("code"); code == "" || len(code) > 8192 {
		s.oauthPage(w, r, "error", "No valid authorization code was returned.", flow.ReturnTo)
		return
	}
	if err := s.finishOAuth(ctx, flow, q.Get("code")); err != nil {
		s.oauthPage(w, r, "error", "Could not finish authorizing the connector. Start the flow again.", flow.ReturnTo)
		return
	}
	s.oauthPage(w, r, "connected", "You can close this window and return to the app.", flow.ReturnTo)
}

func (s *Service) oauthPage(w http.ResponseWriter, r *http.Request, status, detail, returnTo string) {
	if u, err := url.Parse(returnTo); err == nil && u.User == nil && slices.Contains(s.cfg.Connectors.ReturnOrigins, origin(u)) {
		q := u.Query()
		q.Set("mcp_auth", status)
		if status != "connected" {
			q.Set("detail", detail)
		}
		u.RawQuery = q.Encode()
		http.Redirect(w, r, u.String(), http.StatusSeeOther)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'")
	title := "Connection failed"
	if status == "connected" {
		title = "Connected"
	} else {
		w.WriteHeader(http.StatusBadRequest)
		if status == "denied" {
			title = "Access was denied"
		}
	}
	fmt.Fprintf(w, "<!doctype html><html><head><meta charset=utf-8><title>%s</title></head><body><h1>%s</h1><p>%s</p></body></html>", title, title, html.EscapeString(detail))
}

func (s *Service) consumeOAuthFlow(ctx context.Context, state string) (oauthFlow, error) {
	var row *ent.OAuthFlow
	err := withTx(s, ctx, func(tx *ent.Client) error {
		var err error
		row, err = tx.OAuthFlow.Query().Where(oauthflow.IDEQ(state)).ForUpdate().Only(ctx)
		if err != nil {
			return err
		}
		return tx.OAuthFlow.DeleteOneID(state).Exec(ctx)
	})
	if err != nil {
		return oauthFlow{}, err
	}
	// Commit consumption before examining the callback or contacting the provider.
	if !row.ExpiresAt.After(common.UTC()) {
		return oauthFlow{}, errors.New("OAuth state expired")
	}
	var flow oauthFlow
	err = json.Unmarshal(row.Flow, &flow)
	return flow, err
}

func (s *Service) finishOAuth(ctx context.Context, flow oauthFlow, code string) error {
	p, err := s.api.Auth.Resolver.ByUserID(ctx, flow.UserID)
	if err != nil {
		return err
	}
	cfg := s.cfg.Connectors
	return withTx(s, ctx, func(tx *ent.Client) error {
		id := flow.ConnectorID
		if _, err := tx.MCPConnector.Query().Where(mcpconnector.IDEQ(id)).ForShare().OnlyID(ctx); err != nil {
			return err
		}
		conn, err := s.requireConnector(ctx, tx, id, p, false)
		if err != nil {
			return err
		}
		if conn.Builtin || common.Value(conn.AuthType) != "oauth2" || common.Value(conn.URL) != flow.Resource {
			return httpapi.Conflict("Connector settings changed during authorization")
		}
		record, err := getOAuthClient(ctx, tx, id)
		if err != nil {
			return err
		}
		if record.Issuer != flow.Issuer || record.ClientID != flow.ClientID {
			return httpapi.Conflict("Connector registration changed during authorization")
		}
		verifier, err := cfg.decrypt(flow.Verifier)
		if err != nil {
			return err
		}
		tokens, err := cfg.exchange(ctx, record, url.Values{
			"grant_type": {"authorization_code"}, "code": {code}, "code_verifier": {verifier},
			"redirect_uri": {cfg.PublicURL + callbackPath}, "resource": {flow.Resource},
		})
		if err != nil {
			return err
		}
		return cfg.storeTokens(ctx, tx, id, flow.UserID, tokens, flow.Scopes, false)
	})
}

type tokens struct {
	Access  string          `json:"access_token"`
	Refresh string          `json:"refresh_token"`
	Expires json.RawMessage `json:"expires_in"`
	Scopes  *string         `json:"scope"`
}

func (c *ConnectorConfig) exchange(ctx context.Context, record oauthRegistration, form url.Values) (tokens, error) {
	form.Set("client_id", record.ClientID)
	if len(record.ClientSecret) > 0 {
		secret, err := c.decrypt(record.ClientSecret)
		if err != nil {
			return tokens{}, err
		}
		form.Set("client_secret", secret)
	}
	var result tokens
	err := c.requestJSON(ctx, c.policy.client(nil, "", "", false), http.MethodPost, record.Token, "application/x-www-form-urlencoded", strings.NewReader(form.Encode()), &result)
	if err != nil {
		return result, err
	}
	if result.Access == "" || !validHeaderValue(result.Access) {
		return result, oauthUpstream("The OAuth server returned an invalid access token")
	}
	return result, nil
}

func (c *ConnectorConfig) storeTokens(ctx context.Context, db *ent.Client, id, user string, token tokens, scopes []string, preserveRefresh bool) error {
	access, err := c.encrypt(token.Access)
	if err != nil {
		return err
	}
	refresh, err := c.encrypt(token.Refresh)
	if err != nil {
		return err
	}
	now := common.UTC()
	var expires *time.Time
	seconds, err := strconv.ParseFloat(strings.Trim(string(token.Expires), `"`), 64)
	if err == nil && seconds >= 0 && seconds < 315360000 {
		expires = ptr(now.Add(time.Duration(seconds * float64(time.Second))))
	}
	if token.Scopes != nil {
		scopes = strings.Fields(*token.Scopes)
	}
	create := db.MCPCredential.Create().SetID(common.UID()).SetMcpConnectorID(id).SetUserID(user).
		SetAccessTokenEncrypted(access).SetNillableTokenExpiresAt(expires).
		SetIsActive(true).SetStatus("ok").SetCreatedAt(now).SetUpdatedAt(now).SetLastUsedAt(now)
	if refresh != nil {
		create.SetRefreshTokenEncrypted(refresh)
	}
	if scopes != nil {
		create.SetGrantedScopes(scopes)
	}
	return create.OnConflictColumns(mcpcredential.FieldMcpConnectorID, mcpcredential.FieldUserID).
		Update(func(u *ent.MCPCredentialUpsert) {
			u.SetAccessTokenEncrypted(access).SetIsActive(true).SetStatus("ok").ClearLastError().SetUpdatedAt(now).SetLastUsedAt(now)
			if refresh != nil {
				u.SetRefreshTokenEncrypted(refresh)
			} else if !preserveRefresh {
				u.ClearRefreshTokenEncrypted()
			}
			if expires == nil {
				u.ClearTokenExpiresAt()
			} else {
				u.SetTokenExpiresAt(*expires)
			}
			if scopes == nil {
				u.ClearGrantedScopes()
			} else {
				u.UpdateGrantedScopes()
			}
		}).Exec(ctx)
}

type credentialScope struct {
	agentID string
	url     string
}

func (s *Service) credentialGrant(ctx context.Context, id string, p auth.PrincipalRecord, force bool, scope *credentialScope) (credentialHeader, error) {
	cfg := s.cfg.Connectors
	requested := common.UTC()
	var grant credentialHeader
	var needsReconnect bool
	err := withTx(s, ctx, func(tx *ent.Client) error {
		row, err := tx.MCPConnector.Query().Where(mcpconnector.IDEQ(id)).ForShare().Only(ctx)
		if ent.IsNotFound(err) || (err == nil && (row.IsBuiltin || row.AuthType == "none")) {
			return httpapi.Missing("Credential")
		}
		if err != nil {
			return err
		}
		conn := connectorFromRow(row)
		target, err := cfg.resolveTarget(ctx, row.URL)
		if err != nil {
			return httpapi.Conflict("Connector address is not permitted")
		}
		if scope != nil {
			if target.String() != scope.url {
				return httpapi.Conflict("Connector address has changed")
			}
			_, err := tx.AgentMCPConnector.Query().Where(
				agentmcpconnector.AgentConfigIDEQ(scope.agentID), agentmcpconnector.McpConnectorIDEQ(id),
			).ForShare().Only(ctx)
			if ent.IsNotFound(err) {
				return httpapi.Missing("Connector attachment")
			}
			if err != nil {
				return err
			}
		}
		cred, err := tx.MCPCredential.Query().
			Where(mcpcredential.McpConnectorIDEQ(id), mcpcredential.UserIDEQ(p.UserID)).ForUpdate().Only(ctx)
		if ent.IsNotFound(err) || (err == nil && !cred.IsActive) {
			return httpapi.Conflict("Not connected")
		}
		if err != nil {
			return err
		}
		var secret string
		name, prefix := conn.headers()
		if common.Value(conn.AuthType) == "header" {
			if len(cred.SecretEncrypted) == 0 {
				return httpapi.Conflict("Not connected")
			}
			secret, err = cfg.decrypt(cred.SecretEncrypted)
		} else {
			name, prefix = "Authorization", "Bearer "
			if len(cred.AccessTokenEncrypted) == 0 {
				return httpapi.Conflict("Not connected")
			}
			expiring := cred.TokenExpiresAt != nil && time.Until(*cred.TokenExpiresAt) < time.Minute
			if expiring || (force && (cred.LastUsedAt == nil || cred.LastUsedAt.Before(requested))) {
				secret, err = cfg.refreshOAuth(ctx, tx, conn, p.UserID, cred.RefreshTokenEncrypted, cred.GrantedScopes)
				if err != nil {
					return err
				}
				if secret == "" {
					needsReconnect = true
					return nil
				}
			} else {
				secret, err = cfg.decrypt(cred.AccessTokenEncrypted)
			}
		}
		if err != nil {
			return err
		}
		if !validHeaderValue(prefix+secret) || !headerToken.MatchString(name) || slices.Contains(reservedHeaders, strings.ToLower(name)) {
			return httpapi.Conflict("Stored connector header is invalid")
		}
		grant = credentialHeader{Name: name, Value: prefix + secret, secret: secret}
		return nil
	})
	if err == nil && needsReconnect {
		err = httpapi.Conflict("The connection expired. Reconnect the connector.")
	}
	return grant, err
}

func (c *ConnectorConfig) refreshOAuth(ctx context.Context, db *ent.Client, conn connector, user string, sealed []byte, scopes []string) (string, error) {
	invalidate := func() (string, error) {
		err := db.MCPCredential.Update().Where(mcpcredential.McpConnectorIDEQ(conn.ID), mcpcredential.UserIDEQ(user)).
			SetIsActive(false).SetStatus("unauthorized").
			SetLastError("OAuth refresh failed. Reconnect the connector.").SetUpdatedAt(common.UTC()).Exec(ctx)
		return "", err
	}
	if len(sealed) == 0 {
		return invalidate()
	}
	record, err := getOAuthClient(ctx, db, conn.ID)
	if ent.IsNotFound(err) {
		return invalidate()
	}
	if err != nil {
		return "", err
	}
	refresh, err := c.decrypt(sealed)
	if err != nil {
		return "", err
	}
	data, err := c.exchange(ctx, record, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}, "resource": {common.Value(conn.URL)}})
	if err != nil {
		var status oauthStatus
		if errors.As(err, &status) && (status.status == 400 || status.status == 401 || status.status == 403) {
			return invalidate()
		}
		return "", oauthUpstream("OAuth refresh is temporarily unavailable")
	}
	return data.Access, c.storeTokens(ctx, db, conn.ID, user, data, scopes, true)
}
