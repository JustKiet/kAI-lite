package agent

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	entsql "entgo.io/ent/dialect/sql"
	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpcredential"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpoauthclient"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/oauthflow"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/schema"
	fernet "github.com/fernet/fernet-go"
	"github.com/gin-gonic/gin"
)

type Builtin struct {
	Key, Name, Description, URL string
}

type ConnectorConfig struct {
	Identity      *auth.ServiceIdentity
	PublicURL     string
	ReturnOrigins []string
	Builtins      []Builtin
	ExaKey        string
	policy        outboundPolicy
	key           *fernet.Key
}

func NewConnectorConfig(key, publicURL string, trusted []string) (*ConnectorConfig, error) {
	c := &ConnectorConfig{PublicURL: strings.TrimRight(publicURL, "/")}
	u, err := url.Parse(c.PublicURL)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Fragment != "" || u.RawQuery != "" {
		return nil, errors.New("invalid PUBLIC_BASE_URL")
	}
	for _, host := range trusted {
		c.policy.trusted = append(c.policy.trusted, strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), ".")))
	}
	c.key, err = fernet.DecodeKey(key)
	if err != nil {
		return nil, errors.New("MCP_ENCRYPTION_KEY must be a Fernet key")
	}
	return c, nil
}

func (c *ConnectorConfig) encrypt(secret string) ([]byte, error) {
	if secret == "" {
		return nil, nil
	}
	return fernet.EncryptAndSign([]byte(secret), c.key)
}

func (c *ConnectorConfig) decrypt(secret []byte) (string, error) {
	clear := fernet.VerifyAndDecrypt(secret, 0, []*fernet.Key{c.key})
	if len(clear) == 0 {
		return "", errors.New("connector credential could not be decrypted")
	}
	return string(clear), nil
}

type connectorFields struct {
	Name         *string  `json:"name"`
	URL          *string  `json:"url"`
	Description  *string  `json:"description"`
	Transport    *string  `json:"transport"`
	AuthType     *string  `json:"auth_type"`
	HeaderName   *string  `json:"header_name"`
	HeaderPrefix *string  `json:"header_prefix"`
	Scopes       []string `json:"oauth_scopes"`
}

type connector struct {
	Scope
	connectorFields
	ID         string     `json:"id"`
	OwnerID    string     `json:"owner_user_id"`
	Slug       string     `json:"slug"`
	Builtin    bool       `json:"is_builtin"`
	BuiltinKey *string    `json:"builtin_key"`
	Tools      []toolInfo `json:"tools_cache"`
	Fetched    *time.Time `json:"tools_fetched_at"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
}

type toolInfo = schema.MCPTool

func connectorFromRow(row *ent.MCPConnector) connector {
	return connector{
		Scope: Scope{Visibility: row.Visibility, OrganizationID: row.OrganizationID, GroupID: row.GroupID},
		connectorFields: connectorFields{
			Name: &row.Name, URL: &row.URL, Description: row.Description, Transport: &row.Transport,
			AuthType: &row.AuthType, HeaderName: row.HeaderName, HeaderPrefix: row.HeaderPrefix, Scopes: row.OauthScopes,
		},
		ID: row.ID, OwnerID: row.OwnerUserID, Slug: row.Slug, Builtin: row.IsBuiltin, BuiltinKey: row.BuiltinKey,
		Tools: row.ToolsCache, Fetched: row.ToolsFetchedAt, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

type credential struct {
	HasSecret bool
	HasAccess bool
	Hint      *string
	Active    bool
	Status    string
	Error     *string
	Checked   *time.Time
	Updated   time.Time
}

func (c connector) headers() (string, string) {
	name := value(c.HeaderName)
	if name == "" {
		name = "Authorization"
	}
	if c.HeaderPrefix != nil {
		return name, *c.HeaderPrefix
	}
	return name, "Bearer "
}

func (c connector) authStatus(cred credential) string {
	switch {
	case c.Builtin || value(c.AuthType) == "none":
		return "not_required"
	case !cred.Active && cred.Error != nil:
		return "error"
	case !cred.Active || !(cred.HasSecret || cred.HasAccess):
		return "needs_auth"
	case cred.Status == "unauthorized":
		return "expired"
	case cred.Status == "unreachable" || cred.Status == "error":
		return "error"
	default:
		return "connected"
	}
}

func (c connector) response(p auth.PrincipalRecord, cred credential) map[string]any {
	tools := c.Tools
	if tools == nil {
		tools = []toolInfo{}
	}
	return map[string]any{
		"id": c.ID, "owner_user_id": c.OwnerID, "name": c.Name, "slug": c.Slug,
		"description": c.Description, "url": c.URL, "transport": c.Transport, "auth_type": c.AuthType,
		"header_name": c.HeaderName, "header_prefix": c.HeaderPrefix, "oauth_scopes": c.Scopes,
		"is_builtin": c.Builtin, "builtin_key": c.BuiltinKey, "visibility": c.Visibility, "organization_id": c.OrganizationID, "group_id": c.GroupID,
		"can_manage": !c.Builtin && auth.CanManage(c.Scope.resource(c.OwnerID), p), "requires_credential": !c.Builtin && value(c.AuthType) != "none",
		"has_credential": cred.HasSecret || cred.HasAccess, "secret_hint": cred.Hint, "auth_status": c.authStatus(cred),
		"last_error": cred.Error, "last_checked_at": cred.Checked, "tools": tools, "tools_fetched_at": c.Fetched,
		"created_at": c.CreatedAt, "updated_at": c.UpdatedAt,
	}
}

func credentialFor(ctx context.Context, db *ent.Client, id, user string) (credential, error) {
	row, err := db.MCPCredential.Query().Where(mcpcredential.McpConnectorIDEQ(id), mcpcredential.UserIDEQ(user)).
		Select(mcpcredential.FieldSecretEncrypted, mcpcredential.FieldAccessTokenEncrypted, mcpcredential.FieldSecretHint,
			mcpcredential.FieldIsActive, mcpcredential.FieldStatus, mcpcredential.FieldLastError,
			mcpcredential.FieldLastCheckedAt, mcpcredential.FieldUpdatedAt).Only(ctx)
	if ent.IsNotFound(err) {
		return credential{}, nil
	}
	if err != nil {
		return credential{}, err
	}
	return credential{
		HasSecret: row.SecretEncrypted != nil, HasAccess: row.AccessTokenEncrypted != nil, Hint: row.SecretHint,
		Active: row.IsActive, Status: row.Status, Error: row.LastError, Checked: row.LastCheckedAt, Updated: row.UpdatedAt,
	}, nil
}

func (s *Service) connectorRoutes(router *gin.Engine) {
	register(router, http.MethodGet, "/mcp-connectors", s.secure(s.listConnectors))
	register(router, http.MethodPost, "/mcp-connectors", s.secure(s.createConnector))
	register(router, http.MethodPost, "/mcp-connectors/probe", s.secure(s.probeConnector))
	register(router, http.MethodGet, "/mcp-connectors/:connector_id", s.secure(s.getConnector))
	register(router, http.MethodPatch, "/mcp-connectors/:connector_id", s.secure(s.updateConnector))
	register(router, http.MethodDelete, "/mcp-connectors/:connector_id", s.secure(s.deleteConnector))
	register(router, http.MethodPut, "/mcp-connectors/:connector_id/credential", s.secure(s.putCredential))
	register(router, http.MethodDelete, "/mcp-connectors/:connector_id/credential", s.secure(s.deleteCredential))
	register(router, http.MethodPost, "/mcp-connectors/:connector_id/test", s.secure(s.testConnector))
	register(router, http.MethodGet, "/mcp-connectors/oauth/client-metadata.json", s.clientMetadata)
	register(router, http.MethodGet, "/mcp-connectors/oauth/callback", s.oauthCallback)
	register(router, http.MethodPost, "/mcp-connectors/:connector_id/oauth/start", s.secure(s.startOAuth))
	register(router, http.MethodGet, "/agents/:agent_id/connectors", s.secure(s.listAgentConnectors))
	register(router, http.MethodPut, "/agents/:agent_id/connectors/:connector_id", s.secure(s.attachConnector))
	register(router, http.MethodDelete, "/agents/:agent_id/connectors/:connector_id", s.secure(s.detachConnector))
	register(router, http.MethodGet, "/internal/agents/:agent_id/toolset", s.secure(s.toolset))
	register(router, http.MethodPost, "/internal/connectors/:connector_id/credential", s.secure(s.issueCredential))
	if s.cfg.Connectors.ExaKey != "" {
		router.Any("/mcp/exa", gin.WrapH(s.cfg.Auth.MCPIdentity(s.exaHandler())))
	}
}

func (s *Service) builtinURL(c connector) string {
	for _, b := range s.cfg.Connectors.Builtins {
		if b.Key == value(c.BuiltinKey) {
			return b.URL
		}
	}
	return ""
}

func (s *Service) requireConnector(ctx context.Context, db *ent.Client, id string, p auth.PrincipalRecord, manage bool) (connector, error) {
	query := db.MCPConnector.Query().Where(mcpconnector.IDEQ(id))
	if manage {
		query.ForUpdate()
	}
	row, err := query.Only(ctx)
	if ent.IsNotFound(err) {
		return connector{}, missing("Connector")
	}
	if err != nil {
		return connector{}, err
	}
	c := connectorFromRow(row)
	if c.Builtin {
		if c.OwnerID != p.UserID || s.builtinURL(c) == "" {
			return c, missing("Connector")
		}
		if manage {
			return c, conflict("Built-in connectors cannot be changed")
		}
	}
	if !auth.CanSee(c.Scope.resource(c.OwnerID), p) {
		return c, missing("Connector")
	}
	if manage && !auth.CanManage(c.Scope.resource(c.OwnerID), p) {
		return c, forbidden()
	}
	return c, nil
}

func (s *Service) ensureBuiltins(ctx context.Context, p auth.PrincipalRecord) error {
	for _, b := range s.cfg.Connectors.Builtins {
		now := utc()
		table := entsql.Table(mcpconnector.Table)
		err := s.db.MCPConnector.Create().
			SetID(uid()).SetOwnerUserID(p.UserID).SetName(b.Name).SetSlug(b.Key).SetDescription(b.Description).
			SetURL(b.URL).SetTransport("streamable_http").SetAuthType("none").SetIsBuiltin(true).SetBuiltinKey(b.Key).
			SetVisibility(auth.Personal).SetCreatedAt(now).SetUpdatedAt(now).
			OnConflict(
				entsql.ConflictColumns(mcpconnector.FieldOwnerUserID, mcpconnector.FieldSlug),
				entsql.UpdateWhere(entsql.And(entsql.EQ(table.C(mcpconnector.FieldIsBuiltin), true), entsql.NEQ(table.C(mcpconnector.FieldURL), b.URL))),
			).Update(func(u *ent.MCPConnectorUpsert) {
			u.SetURL(b.URL).ClearToolsCache().ClearToolsFetchedAt().SetUpdatedAt(now)
		}).Exec(ctx)
		// A skipped conflict has no row for Ent's RETURNING clause.
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	return nil
}

func (s *Service) listConnectors(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	if err := s.ensureBuiltins(ctx, p); err != nil {
		return err
	}
	scopes := mcpconnector.Or(
		mcpconnector.And(mcpconnector.VisibilityEQ(auth.Personal), mcpconnector.OwnerUserIDEQ(p.UserID)),
		mcpconnector.And(mcpconnector.VisibilityEQ(auth.Group), mcpconnector.GroupIDIn(p.GroupIDs()...)),
	)
	if orgID := value(p.OrganizationID); orgID != "" {
		scopes = mcpconnector.Or(scopes, mcpconnector.And(mcpconnector.VisibilityEQ(auth.Org), mcpconnector.OrganizationIDEQ(orgID)))
	}
	rows, err := s.db.MCPConnector.Query().Where(scopes).Order(ent.Desc(mcpconnector.FieldIsBuiltin), ent.Asc(mcpconnector.FieldName), ent.Asc(mcpconnector.FieldID)).All(ctx)
	if err != nil {
		return err
	}
	result := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		c := connectorFromRow(row)
		if c.Builtin {
			if s.builtinURL(c) == "" {
				continue
			}
			if (c.Fetched == nil || time.Since(*c.Fetched) > time.Hour) && s.shouldProbeBuiltin(s.builtinURL(c)) {
				probe := s.inspectConnector(ctx, c, p.UserID, "")
				s.noteBuiltinProbe(s.builtinURL(c), probe.OK)
				if probe.OK {
					if err := s.recordProbe(ctx, &c, p.UserID, probe); err != nil {
						return err
					}
				}
			}
		}
		cred, err := credentialFor(ctx, s.db, c.ID, p.UserID)
		if err != nil {
			return err
		}
		result = append(result, c.response(p, cred))
	}
	respond(w, 200, result)
	return nil
}

func (s *Service) getConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	c, err := s.requireConnector(r.Context(), s.db, r.PathValue("connector_id"), p, false)
	if err != nil {
		return err
	}
	return s.sendConnector(w, r, c, p, 200)
}

func (s *Service) sendConnector(w http.ResponseWriter, r *http.Request, c connector, p auth.PrincipalRecord, status int) error {
	cr, err := credentialFor(r.Context(), s.db, c.ID, p.UserID)
	if err == nil {
		respond(w, status, c.response(p, cr))
	}
	return err
}

var slugReplace = regexp.MustCompile(`[^a-z0-9-]+`)

func suggestSlug(raw string) string {
	slug := strings.Trim(slugReplace.ReplaceAllString(strings.ToLower(raw), "-"), "-")
	if len(slug) > 64 {
		slug = strings.TrimRight(slug[:64], "-")
	}
	if !resourceSlug.MatchString(slug) {
		return ""
	}
	return slug
}

func (s *Service) validateConnector(ctx context.Context, c *connectorFields) error {
	if c.URL == nil {
		return invalid("Connector URL is required")
	}
	u, err := s.cfg.Connectors.policy.check(ctx, *c.URL)
	if err != nil {
		return err
	}
	address := u.String()
	c.URL = &address
	if c.Transport == nil {
		c.Transport = ptr("streamable_http")
	}
	if c.AuthType == nil {
		c.AuthType = ptr("none")
	}
	if !slices.Contains([]string{"streamable_http", "sse"}, *c.Transport) || !slices.Contains([]string{"none", "header", "oauth2"}, *c.AuthType) {
		return invalid("Unsupported connector transport or auth_type")
	}
	if c.HeaderName != nil && (len(*c.HeaderName) > 64 || !headerToken.MatchString(*c.HeaderName) ||
		slices.Contains(reservedHeaders, strings.ToLower(*c.HeaderName))) {
		return invalid("Connector header name is reserved or invalid")
	}
	if c.HeaderPrefix != nil && (len(*c.HeaderPrefix) > 32 || !validHeaderValue(*c.HeaderPrefix)) {
		return invalid("Connector header prefix is invalid")
	}
	return nil
}

func ptr[T any](v T) *T { return &v }

func (s *Service) createConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		Scope
		connectorFields
		Slug   string `json:"slug"`
		Secret string `json:"secret"`
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	if input.Name == nil || value(input.Name) == "" || utf8.RuneCountInString(value(input.Name)) > 255 {
		return invalid("A connector name of up to 255 characters is required")
	}
	if err := s.validateConnector(r.Context(), &input.connectorFields); err != nil {
		return err
	}
	if input.Secret != "" && (value(input.AuthType) != "header" || len(input.Secret) > 8192 || !validHeaderValue(input.Secret)) {
		return invalid("Invalid connector secret")
	}
	slug := input.Slug
	if slug == "" {
		slug = suggestSlug(*input.Name)
		if slug == "" {
			u, _ := url.Parse(*input.URL)
			slug = suggestConnectorHost(u)
		}
	}
	if !resourceSlug.MatchString(slug) {
		return invalid("A valid connector slug is required")
	}
	scope, err := resolveScope(input.Scope, p)
	if err != nil {
		return err
	}
	ctx := r.Context()
	now := utc()
	c := connector{Scope: scope, connectorFields: input.connectorFields, ID: uid(), OwnerID: p.UserID, Slug: slug, CreatedAt: now, UpdatedAt: now}
	if err := withTx(s, ctx, func(tx *ent.Client) error {
		create := tx.MCPConnector.Create().
			SetID(c.ID).SetOwnerUserID(c.OwnerID).SetName(*c.Name).SetSlug(c.Slug).SetURL(*c.URL).
			SetTransport(*c.Transport).SetAuthType(*c.AuthType).SetNillableDescription(c.Description).
			SetNillableHeaderName(c.HeaderName).SetNillableHeaderPrefix(c.HeaderPrefix).
			SetVisibility(c.Visibility).SetNillableOrganizationID(c.OrganizationID).SetNillableGroupID(c.GroupID).
			SetCreatedAt(c.CreatedAt).SetUpdatedAt(c.UpdatedAt)
		if c.Scopes != nil {
			create.SetOauthScopes(c.Scopes)
		}
		if err := create.Exec(ctx); err != nil {
			return err
		}
		if input.Secret != "" {
			return s.storeSecret(ctx, tx, c.ID, p.UserID, input.Secret)
		}
		return nil
	}); err != nil {
		return err
	}
	if value(c.AuthType) == "none" || input.Secret != "" {
		probe := s.inspectConnector(ctx, c, p.UserID, input.Secret)
		if err := s.recordProbe(ctx, &c, p.UserID, probe); err != nil {
			return err
		}
	}
	return s.sendConnector(w, r, c, p, 201)
}

func merge[T any](old **T, next *T) {
	if next != nil {
		*old = next
	}
}

func (s *Service) updateConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		connectorFields
		Visibility     *string `json:"visibility"`
		OrganizationID *string `json:"organization_id"`
		GroupID        *string `json:"group_id"`
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	ctx := r.Context()
	var c connector
	var moved bool
	err := withTx(s, ctx, func(tx *ent.Client) error {
		var err error
		c, err = s.requireConnector(ctx, tx, r.PathValue("connector_id"), p, true)
		if err != nil {
			return err
		}
		oldURL, oldTransport, oldAuth := value(c.URL), value(c.Transport), value(c.AuthType)
		oldName, oldPrefix := c.headers()
		merge(&c.Name, input.Name)
		merge(&c.Description, input.Description)
		merge(&c.URL, input.URL)
		merge(&c.Transport, input.Transport)
		merge(&c.AuthType, input.AuthType)
		merge(&c.HeaderName, input.HeaderName)
		merge(&c.HeaderPrefix, input.HeaderPrefix)
		if input.Scopes != nil {
			c.Scopes = input.Scopes
		}
		if value(c.Name) == "" || utf8.RuneCountInString(value(c.Name)) > 255 {
			return invalid("A connector name of up to 255 characters is required")
		}
		if err := s.validateConnector(ctx, &c.connectorFields); err != nil {
			return err
		}
		if input.Visibility != nil || input.OrganizationID != nil || input.GroupID != nil {
			scope := c.Scope
			if input.Visibility != nil {
				scope.Visibility = *input.Visibility
			}
			merge(&scope.OrganizationID, input.OrganizationID)
			merge(&scope.GroupID, input.GroupID)
			scope, err = resolveScope(scope, p)
			if err != nil {
				return err
			}
			c.Scope = scope
		}
		c.UpdatedAt = utc()
		moved = oldURL != value(c.URL) || oldTransport != value(c.Transport)
		name, prefix := c.headers()
		credentialsChanged := oldURL != value(c.URL) || oldAuth != value(c.AuthType) || name != oldName || prefix != oldPrefix
		if moved {
			c.Tools, c.Fetched = nil, nil
		}
		if credentialsChanged {
			if _, err := tx.MCPCredential.Delete().Where(mcpcredential.McpConnectorIDEQ(c.ID)).Exec(ctx); err != nil {
				return err
			}
			if _, err := tx.OAuthFlow.Delete().Where(oauthflow.ConnectorIDEQ(c.ID)).Exec(ctx); err != nil {
				return err
			}
			if _, err := tx.MCPOAuthClient.Delete().Where(mcpoauthclient.McpConnectorIDEQ(c.ID)).Exec(ctx); err != nil {
				return err
			}
		}
		update := tx.MCPConnector.UpdateOneID(c.ID).
			SetName(*c.Name).SetNillableDescription(c.Description).SetURL(*c.URL).
			SetTransport(*c.Transport).SetAuthType(*c.AuthType).
			SetNillableHeaderName(c.HeaderName).SetNillableHeaderPrefix(c.HeaderPrefix).
			SetVisibility(c.Visibility).SetUpdatedAt(c.UpdatedAt)
		if input.Scopes != nil {
			update.SetOauthScopes(c.Scopes)
		}
		if c.OrganizationID == nil {
			update.ClearOrganizationID()
		} else {
			update.SetOrganizationID(*c.OrganizationID)
		}
		if c.GroupID == nil {
			update.ClearGroupID()
		} else {
			update.SetGroupID(*c.GroupID)
		}
		if moved {
			update.ClearToolsCache().ClearToolsFetchedAt()
		}
		return update.Exec(ctx)
	})
	if err != nil {
		return err
	}
	if moved && value(c.AuthType) == "none" {
		if err := s.recordProbe(ctx, &c, p.UserID, s.inspectConnector(ctx, c, p.UserID, "")); err != nil {
			return err
		}
	}
	return s.sendConnector(w, r, c, p, 200)
}

func (s *Service) deleteConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	err := withTx(s, ctx, func(tx *ent.Client) error {
		c, err := s.requireConnector(ctx, tx, r.PathValue("connector_id"), p, true)
		if err != nil {
			return err
		}
		return tx.MCPConnector.DeleteOneID(c.ID).Exec(ctx)
	})
	if err == nil {
		respond(w, 204, nil)
	}
	return err
}

func (s *Service) storeSecret(ctx context.Context, db *ent.Client, id, user, secret string) error {
	enc, err := s.cfg.Connectors.encrypt(secret)
	if err != nil {
		return err
	}
	var hint *string
	runes := []rune(secret)
	if len(runes) > 4 {
		hint = ptr(string(runes[len(runes)-4:]))
	}
	now := utc()
	return db.MCPCredential.Create().
		SetID(uid()).SetMcpConnectorID(id).SetUserID(user).SetSecretEncrypted(enc).
		SetNillableSecretHint(hint).SetIsActive(true).SetStatus("unknown").SetCreatedAt(now).SetUpdatedAt(now).
		OnConflictColumns(mcpcredential.FieldMcpConnectorID, mcpcredential.FieldUserID).
		Update(func(u *ent.MCPCredentialUpsert) {
			u.SetSecretEncrypted(enc).SetStatus("unknown").SetIsActive(true).ClearLastError().ClearLastCheckedAt().SetUpdatedAt(now)
			if hint == nil {
				u.ClearSecretHint()
			} else {
				u.SetSecretHint(*hint)
			}
		}).Exec(ctx)
}

func (s *Service) putCredential(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		Secret string `json:"secret"`
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	if input.Secret == "" || len(input.Secret) > 8192 || !validHeaderValue(input.Secret) {
		return invalid("A valid connector secret is required")
	}
	ctx := r.Context()
	var c connector
	err := withTx(s, ctx, func(tx *ent.Client) error {
		id := r.PathValue("connector_id")
		_, err := tx.MCPConnector.Query().Where(mcpconnector.IDEQ(id)).ForShare().OnlyID(ctx)
		if ent.IsNotFound(err) {
			return missing("Connector")
		}
		if err != nil {
			return err
		}
		c, err = s.requireConnector(ctx, tx, id, p, false)
		if err != nil {
			return err
		}
		if value(c.AuthType) != "header" {
			return conflict("This connector does not use a static secret")
		}
		return s.storeSecret(ctx, tx, c.ID, p.UserID, input.Secret)
	})
	if err != nil {
		return err
	}
	if err := s.recordProbe(ctx, &c, p.UserID, s.inspectConnector(ctx, c, p.UserID, input.Secret)); err != nil {
		return err
	}
	return s.sendConnector(w, r, c, p, 200)
}

func (s *Service) deleteCredential(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	c, err := s.requireConnector(ctx, s.db, r.PathValue("connector_id"), p, false)
	if err != nil {
		return err
	}
	_, err = s.db.MCPCredential.Delete().Where(mcpcredential.McpConnectorIDEQ(c.ID), mcpcredential.UserIDEQ(p.UserID)).Exec(ctx)
	if err == nil {
		respond(w, 204, nil)
	}
	return err
}
