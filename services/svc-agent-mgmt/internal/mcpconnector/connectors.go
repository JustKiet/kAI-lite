package mcpconnector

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
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/access"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	fernet "github.com/fernet/fernet-go"
)

type ConnectorConfig struct {
	Market        *Marketplace
	Sheets        *Sheets
	Gateway       *GatewayConfig
	PublicURL     string
	ReturnOrigins []string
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
	access.Scope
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
		Scope: access.Scope{Visibility: row.Visibility, OrganizationID: row.OrganizationID, GroupID: row.GroupID},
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
	name := common.Value(c.HeaderName)
	if name == "" {
		name = "Authorization"
	}
	if c.HeaderPrefix != nil {
		return name, *c.HeaderPrefix
	}
	return name, "Bearer "
}

func (c connector) authStatus(cred credential) string {
	if c.market() && common.Value(c.AuthType) != "none" {
		if cred.Active {
			return "connected"
		}
		return "needs_auth"
	}
	switch {
	case c.Builtin || common.Value(c.AuthType) == "none":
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
		"can_manage": !c.Builtin && auth.CanManage(c.Scope.Resource(c.OwnerID), p), "requires_credential": !c.Builtin && common.Value(c.AuthType) != "none",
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

func (s *Service) requireConnector(ctx context.Context, db *ent.Client, id string, p auth.PrincipalRecord, manage bool) (connector, error) {
	query := db.MCPConnector.Query().Where(mcpconnector.IDEQ(id))
	if manage {
		query.ForUpdate()
	}
	row, err := query.Only(ctx)
	if ent.IsNotFound(err) {
		return connector{}, httpapi.Missing("Connector")
	}
	if err != nil {
		return connector{}, err
	}
	c := connectorFromRow(row)
	if c.Builtin {
		if (common.Value(c.BuiltinKey) == "sheets" && !s.cfg.Connectors.Sheets.allowed(p.UserID)) || c.OwnerID != p.UserID || common.Value(c.BuiltinKey) == "" {
			return c, httpapi.Missing("Connector")
		}
		if manage {
			return c, httpapi.Conflict("Built-in connectors cannot be changed")
		}
		if c.market() {
			return c, nil
		}
		if catalog, err := s.cfg.Connectors.Gateway.builtins(ctx, p.UserID); err == nil {
			item, enabled := catalog[*c.BuiltinKey]
			if !enabled {
				return c, httpapi.Missing("Connector")
			}
			c.URL, c.Tools = ptr(s.cfg.Connectors.Gateway.toolURL()), item.Tools
		}
	}
	if !auth.CanSee(c.Scope.Resource(c.OwnerID), p) {
		return c, httpapi.Missing("Connector")
	}
	if manage && !auth.CanManage(c.Scope.Resource(c.OwnerID), p) {
		return c, httpapi.Forbidden()
	}
	return c, nil
}

func (s *Service) ensureBuiltins(ctx context.Context, p auth.PrincipalRecord, catalog map[string]builtin) error {
	for _, b := range catalog {
		now := common.UTC()
		address := s.cfg.Connectors.Gateway.toolURL()
		table := entsql.Table(mcpconnector.Table)
		err := s.db.MCPConnector.Create().
			SetID(common.UID()).SetOwnerUserID(p.UserID).SetName(b.Name).SetSlug(b.Key).SetDescription(b.Description).
			SetURL(address).SetTransport("streamable_http").SetAuthType("none").SetIsBuiltin(true).SetBuiltinKey(b.Key).
			SetToolsCache(b.Tools).SetToolsFetchedAt(now).
			SetVisibility(auth.Personal).SetCreatedAt(now).SetUpdatedAt(now).
			OnConflict(
				entsql.ConflictColumns(mcpconnector.FieldOwnerUserID, mcpconnector.FieldSlug),
				entsql.UpdateWhere(entsql.And(entsql.EQ(table.C(mcpconnector.FieldIsBuiltin), true), entsql.NEQ(table.C(mcpconnector.FieldURL), address))),
			).Update(func(u *ent.MCPConnectorUpsert) {
			u.UpdateURL().UpdateToolsCache().UpdateToolsFetchedAt().UpdateUpdatedAt()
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
	catalog, catalogErr := s.cfg.Connectors.Gateway.builtins(ctx, p.UserID)
	if !s.cfg.Connectors.Sheets.allowed(p.UserID) {
		delete(catalog, "sheets")
	}
	if catalogErr == nil {
		if err := s.ensureBuiltins(ctx, p, catalog); err != nil {
			return err
		}
	}
	scopes := mcpconnector.Or(
		mcpconnector.And(mcpconnector.VisibilityEQ(auth.Personal), mcpconnector.OwnerUserIDEQ(p.UserID)),
		mcpconnector.And(mcpconnector.VisibilityEQ(auth.Group), mcpconnector.GroupIDIn(p.GroupIDs()...)),
	)
	if orgID := common.Value(p.OrganizationID); orgID != "" {
		scopes = mcpconnector.Or(scopes, mcpconnector.And(mcpconnector.VisibilityEQ(auth.Org), mcpconnector.OrganizationIDEQ(orgID)))
	}
	rows, err := s.db.MCPConnector.Query().Where(scopes).Order(ent.Desc(mcpconnector.FieldIsBuiltin), ent.Asc(mcpconnector.FieldName), ent.Asc(mcpconnector.FieldID)).All(ctx)
	if err != nil {
		return err
	}
	result := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		c := connectorFromRow(row)
		if c.Builtin && common.Value(c.BuiltinKey) == "sheets" && !s.cfg.Connectors.Sheets.allowed(p.UserID) {
			continue
		}
		if c.Builtin && !c.market() && catalogErr == nil {
			item, enabled := catalog[common.Value(c.BuiltinKey)]
			if !enabled {
				continue
			}
			c.Tools = item.Tools
		}
		cred, err := credentialFor(ctx, s.db, c.ID, p.UserID)
		if err != nil {
			return err
		}
		result = append(result, c.response(p, cred))
	}
	httpapi.Respond(w, 200, result)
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
		httpapi.Respond(w, status, c.response(p, cr))
	}
	return err
}

var slugReplace = regexp.MustCompile(`[^a-z0-9-]+`)

func suggestSlug(raw string) string {
	slug := strings.Trim(slugReplace.ReplaceAllString(strings.ToLower(raw), "-"), "-")
	if len(slug) > 64 {
		slug = strings.TrimRight(slug[:64], "-")
	}
	if !common.ValidResourceSlug(slug) {
		return ""
	}
	return slug
}

func (s *Service) validateConnector(ctx context.Context, c *connectorFields) error {
	if c.URL == nil {
		return httpapi.Invalid("Connector URL is required")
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
		return httpapi.Invalid("Unsupported connector transport or auth_type")
	}
	if c.HeaderName != nil && (len(*c.HeaderName) > 64 || !headerToken.MatchString(*c.HeaderName) ||
		slices.Contains(reservedHeaders, strings.ToLower(*c.HeaderName))) {
		return httpapi.Invalid("Connector header name is reserved or invalid")
	}
	if c.HeaderPrefix != nil && (len(*c.HeaderPrefix) > 32 || !validHeaderValue(*c.HeaderPrefix)) {
		return httpapi.Invalid("Connector header prefix is invalid")
	}
	return nil
}

func ptr[T any](v T) *T { return &v }

func (s *Service) createConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		access.Scope
		connectorFields
		Slug   string `json:"slug"`
		Secret string `json:"secret"`
	}
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	if input.Name == nil || common.Value(input.Name) == "" || utf8.RuneCountInString(common.Value(input.Name)) > 255 {
		return httpapi.Invalid("A connector name of up to 255 characters is required")
	}
	if err := s.validateConnector(r.Context(), &input.connectorFields); err != nil {
		return err
	}
	if input.Secret != "" && (common.Value(input.AuthType) != "header" || len(input.Secret) > 8192 || !validHeaderValue(input.Secret)) {
		return httpapi.Invalid("Invalid connector secret")
	}
	slug := input.Slug
	if slug == "" {
		slug = suggestSlug(*input.Name)
		if slug == "" {
			u, _ := url.Parse(*input.URL)
			slug = suggestConnectorHost(u)
		}
	}
	if !common.ValidResourceSlug(slug) {
		return httpapi.Invalid("A valid connector slug is required")
	}
	scope, err := access.ResolveScope(input.Scope, p)
	if err != nil {
		return err
	}
	ctx := r.Context()
	now := common.UTC()
	c := connector{Scope: scope, connectorFields: input.connectorFields, ID: common.UID(), OwnerID: p.UserID, Slug: slug, CreatedAt: now, UpdatedAt: now}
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
	if common.Value(c.AuthType) == "none" || input.Secret != "" {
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
	if err := httpapi.Decode(w, r, &input); err != nil {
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
		oldURL, oldTransport, oldAuth := common.Value(c.URL), common.Value(c.Transport), common.Value(c.AuthType)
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
		if common.Value(c.Name) == "" || utf8.RuneCountInString(common.Value(c.Name)) > 255 {
			return httpapi.Invalid("A connector name of up to 255 characters is required")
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
			scope, err = access.ResolveScope(scope, p)
			if err != nil {
				return err
			}
			c.Scope = scope
		}
		c.UpdatedAt = common.UTC()
		moved = oldURL != common.Value(c.URL) || oldTransport != common.Value(c.Transport)
		name, prefix := c.headers()
		credentialsChanged := oldURL != common.Value(c.URL) || oldAuth != common.Value(c.AuthType) || name != oldName || prefix != oldPrefix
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
	if moved && common.Value(c.AuthType) == "none" {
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
		httpapi.Respond(w, 204, nil)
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
	now := common.UTC()
	return db.MCPCredential.Create().
		SetID(common.UID()).SetMcpConnectorID(id).SetUserID(user).SetSecretEncrypted(enc).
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
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	if input.Secret == "" || len(input.Secret) > 8192 || !validHeaderValue(input.Secret) {
		return httpapi.Invalid("A valid connector secret is required")
	}
	ctx := r.Context()
	var c connector
	err := withTx(s, ctx, func(tx *ent.Client) error {
		id := r.PathValue("connector_id")
		_, err := tx.MCPConnector.Query().Where(mcpconnector.IDEQ(id)).ForShare().OnlyID(ctx)
		if ent.IsNotFound(err) {
			return httpapi.Missing("Connector")
		}
		if err != nil {
			return err
		}
		c, err = s.requireConnector(ctx, tx, id, p, false)
		if err != nil {
			return err
		}
		if common.Value(c.AuthType) != "header" {
			return httpapi.Conflict("This connector does not use a static secret")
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
	if c.market() {
		return httpapi.Forbidden()
	}
	_, err = s.db.MCPCredential.Delete().Where(mcpcredential.McpConnectorIDEQ(c.ID), mcpcredential.UserIDEQ(p.UserID)).Exec(ctx)
	if err == nil {
		httpapi.Respond(w, 204, nil)
	}
	return err
}
