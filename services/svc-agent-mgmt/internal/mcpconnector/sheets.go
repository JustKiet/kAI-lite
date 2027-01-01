package mcpconnector

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"

	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	fernet "github.com/fernet/fernet-go"
)

const sheetsCallback = "/mcp-connectors/oauth/sheets/callback"
const sheetsScope = "https://www.googleapis.com/auth/spreadsheets.readonly"
const requestedScopes = "openid email " + sheetsScope
const sheetTool = "read_range"

type sheetsConfig struct {
	ClientID, ClientSecret, Callback, KeyID string
}
type Sheets struct {
	composioKey string
	sheetsConfig
	db     *sql.DB
	keys   map[string]*fernet.Key
	client *http.Client
	verify func(context.Context, string) (auth.GoogleIdentity, error)
}

// A local browser can return directly to the existing loopback-only listener.
// Keep HTTP restricted to that exact endpoint, including its port and path.
func validSheetsCallback(raw string) bool {
	if raw == "http://127.0.0.1:8002"+sheetsCallback {
		return true
	}
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil &&
		raw == "https://"+u.Host+sheetsCallback
}

func NewSheets(db *sql.DB, config, ring, legacy, composioKey string) (*Sheets, error) {
	if config == "" {
		return nil, nil
	}
	invalid := errors.New("invalid Sheets OAuth configuration")
	g := &Sheets{
		composioKey: strings.TrimSpace(composioKey),
		db:          db, keys: make(map[string]*fernet.Key),
		client: &http.Client{
			Timeout: 5 * time.Second, Transport: &http.Transport{},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	var keys map[string]string
	if json.Unmarshal([]byte(config), &g.sheetsConfig) != nil || json.Unmarshal([]byte(ring), &keys) != nil {
		return nil, invalid
	}
	if !validSheetsCallback(g.Callback) || strings.TrimSpace(g.ClientSecret) == "" || g.KeyID == "" {
		return nil, invalid
	}
	old, _ := fernet.DecodeKey(legacy)
	for id, value := range keys {
		k, err := fernet.DecodeKey(value)
		if err != nil || old != nil && *k == *old {
			return nil, invalid
		}
		g.keys[id] = k
	}
	if g.keys[g.KeyID] == nil {
		return nil, invalid
	}
	v, err := auth.NewGoogleValidator(g.ClientID)
	if err != nil {
		return nil, invalid
	}
	g.verify = v.Validate
	return g, nil
}

// Scope each operation to the verified kAI principal. Never mutate the shared service.
type userSheets struct {
	*Sheets
	owner string
}

func (g *Sheets) forUser(user string) userSheets { return userSheets{Sheets: g, owner: user} }
func (g *Sheets) allowed(user string) bool       { return g != nil && user != "" }

func randomHandle() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func digest(v string) string {
	d := sha256.Sum256([]byte(v))
	return base64.RawURLEncoding.EncodeToString(d[:])
}

type sheetBinding struct {
	Owner, Connector, ID, Phase, Policy string
}
type sheetGrant struct {
	ViaComposio bool
	sheetBinding
	Verifier, Nonce, State, Subject, Label, Scope, Access, Refresh string
	Expires                                                        time.Time
}

func (g userSheets) binding(connector, id, phase string) sheetBinding {
	policy := []string{"google-sheets-user-v1", g.ClientID, g.Callback, requestedScopes}
	return sheetBinding{g.owner, connector, id, phase, digest(strings.Join(policy, "\n"))}
}

func (g *Sheets) seal(grant sheetGrant) ([]byte, error) {
	b, err := json.Marshal(grant)
	if err != nil {
		return nil, err
	}
	return fernet.EncryptAndSign(b, g.keys[g.KeyID])
}

func (g *Sheets) unseal(b sheetBinding, key string, data []byte) (sheetGrant, error) {
	var grant sheetGrant
	if k := g.keys[key]; k == nil || json.Unmarshal(fernet.VerifyAndDecrypt(data, 0, []*fernet.Key{k}), &grant) != nil || grant.sheetBinding != b {
		return sheetGrant{}, httpapi.Forbidden()
	}
	return grant, nil
}

type sheetStart struct {
	AuthorizeURL string `json:"authorize_url"`
	Handle       string `json:"handle"`
}

func (g userSheets) start(ctx context.Context, c string) (*sheetStart, error) {
	g.cleanup(ctx)
	state, handle := randomHandle(), randomHandle()
	grant := sheetGrant{sheetBinding: g.binding(c, digest(handle), "pending"), Verifier: randomHandle(), Nonce: randomHandle(), State: digest(state)}
	data, err := g.seal(grant)
	if err != nil {
		return nil, err
	}
	_, err = g.db.ExecContext(ctx, `INSERT INTO sheets_links(owner_id,connector_id,link_id,state_digest,phase,deadline,key_id,ciphertext)
 VALUES($1,$2,$3,$4,'pending',now()+interval '10 minutes',$5,$6)`, g.owner, c, grant.ID, grant.State, g.KeyID, data)
	if err != nil {
		return nil, err
	}
	q := url.Values{
		"client_id":             {g.ClientID},
		"redirect_uri":          {g.Callback},
		"response_type":         {"code"},
		"scope":                 {requestedScopes},
		"state":                 {state},
		"nonce":                 {grant.Nonce},
		"code_challenge":        {digest(grant.Verifier)},
		"code_challenge_method": {"S256"},
		"access_type":           {"offline"},
		"prompt":                {"consent select_account"},
	}
	return &sheetStart{AuthorizeURL: "https://accounts.google.com/o/oauth2/v2/auth?" + q.Encode(), Handle: handle}, nil
}

// Consume state before contacting Google. Disconnect can delete the pending row
// while the exchange is in progress, so activation never uses an upsert.
func (service *Sheets) exchange(ctx context.Context, state, code string) error {
	var owner, c, id, key string
	var data []byte
	err := service.db.QueryRowContext(ctx, `UPDATE sheets_links SET state_digest=NULL
 WHERE state_digest=$1 AND phase='pending' AND deadline>now()
 RETURNING owner_id,connector_id,link_id,key_id,ciphertext`, digest(state)).Scan(&owner, &c, &id, &key, &data)
	if err != nil {
		return err
	}
	g := service.forUser(owner)
	grant, err := g.unseal(g.binding(c, id, "pending"), key, data)
	if err != nil || grant.State != digest(state) || code == "" {
		return httpapi.Forbidden()
	}
	tokens, err := g.tokens(ctx, url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {g.Callback}, "code_verifier": {grant.Verifier}})
	if err != nil {
		return err
	}
	user, err := g.verify(ctx, tokens.ID)
	if err != nil || user.Issuer != auth.GoogleIssuer || user.Nonce != grant.Nonce || user.Subject == "" || !user.Verified || !validScope(tokens.Scope) || tokens.Refresh == "" {
		return httpapi.Forbidden()
	}
	name, domain, ok := strings.Cut(user.Email, "@")
	if !ok || name == "" || domain == "" {
		return httpapi.Forbidden()
	}
	confirmed := sheetGrant{
		sheetBinding: g.binding(c, id, "confirm"),
		Subject:      user.Subject, Label: string([]rune(name)[0]) + "***@" + domain,
		Scope: tokens.Scope, Access: tokens.Access, Refresh: tokens.Refresh,
		Expires: time.Now().Add(time.Duration(tokens.Lifetime) * time.Second),
	}
	data, err = g.seal(confirmed)
	if err != nil {
		return err
	}
	result, err := g.db.ExecContext(ctx, `UPDATE sheets_links SET phase='confirm',key_id=$1,ciphertext=$2
 WHERE link_id=$3 AND owner_id=$4 AND connector_id=$5 AND phase='pending' AND deadline>now()`, g.KeyID, data, id, g.owner, c)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n != 1 {
		return httpapi.Forbidden()
	}
	return nil
}

func (s *Service) googleCallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'")
	q := r.URL.Query()
	if len(q["state"]) != 1 || len(q["code"]) != 1 || q.Has("error") || s.cfg.Connectors.Sheets.exchange(r.Context(), q.Get("state"), q.Get("code")) != nil {
		http.Error(w, "Could not link Google Sheets. Return to kAI and try again.", 400)
		return
	}
	w.Write([]byte("Return to kAI to confirm your Google account. You can close this window."))
}

func (s *Service) sheetAccount(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	g := s.cfg.Connectors.Sheets.forUser(p.UserID)
	if !g.allowed(p.UserID) || r.Header.Get("Authorization") == "" {
		return httpapi.Forbidden()
	}
	c, err := s.requireConnector(r.Context(), s.db, r.PathValue("connector_id"), p, false)
	if err != nil || !c.Builtin || common.Value(c.BuiltinKey) != "sheets" {
		return httpapi.Forbidden()
	}
	w.Header().Set("Cache-Control", "no-store")
	var input struct{ Action, Handle, Confirmation string }
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	var response any
	if input.Action == "start" {
		response, err = g.start(r.Context(), c.ID)
	} else {
		response, err = g.account(r.Context(), c.ID, input.Action, input.Handle, input.Confirmation)
	}
	switch input.Action {
	case "start", "confirm", "confirm_composio", "disconnect":
		slog.Info("Sheets account", "action", input.Action, "owner", p.UserID, "connector", c.ID, "success", err == nil)
	}
	if err == nil {
		httpapi.Respond(w, 200, response)
	}
	return err
}

type sheetStatus struct {
	ComposioConfirmation string `json:"composio_confirmation,omitempty"`
	ViaComposio          bool   `json:"via_composio,omitempty"`
	Phase                string `json:"phase"`
	Label                string `json:"label,omitempty"`
	Confirmation         string `json:"confirmation,omitempty"`
}

func (g userSheets) account(ctx context.Context, c, action, handle, confirmation string) (sheetStatus, error) {
	tx, err := g.db.BeginTx(ctx, nil)
	if err != nil {
		return sheetStatus{}, err
	}
	defer tx.Rollback()
	grant, err := g.lock(ctx, tx, c)
	if errors.Is(err, sql.ErrNoRows) && action == "status" {
		return sheetStatus{Phase: "disconnected"}, nil
	}
	if err != nil {
		return sheetStatus{}, err
	}
	status := sheetStatus{Phase: grant.Phase}
	switch action {
	case "status":
		if grant.Phase == "active" {
			status.Label = grant.Label
			status.ViaComposio = grant.ViaComposio
		}
		if grant.Phase == "confirm" && digest(handle) == grant.ID {
			status.Label = grant.Label
			status.Confirmation = digest(grant.ID + "." + grant.Subject)
			if g.composioKey != "" {
				status.ComposioConfirmation = digest("composio." + grant.ID + "." + grant.Subject)
			}
		}
		return status, nil
	case "confirm", "confirm_composio":
		expected := digest(grant.ID + "." + grant.Subject)
		if action == "confirm_composio" {
			if g.composioKey == "" {
				return sheetStatus{}, httpapi.Forbidden()
			}
			grant.ViaComposio = true
			expected = digest("composio." + grant.ID + "." + grant.Subject)
		}
		if grant.Phase != "confirm" || digest(handle) != grant.ID || confirmation != expected {
			return sheetStatus{}, httpapi.Forbidden()
		}
		grant.Phase = "active"
		if err = g.save(ctx, tx, grant); err != nil {
			return sheetStatus{}, err
		}
		status = sheetStatus{Phase: "active", Label: grant.Label, ViaComposio: grant.ViaComposio}
	case "disconnect":
		grant.Phase = "revoking"
		if err = g.save(ctx, tx, grant); err != nil {
			return sheetStatus{}, err
		}
		if err = tx.Commit(); err != nil {
			return sheetStatus{}, err
		}
		if err = g.remove(ctx, grant); err != nil {
			return sheetStatus{Phase: "revoking"}, nil
		}
		return sheetStatus{Phase: "disconnected"}, nil
	default:
		return sheetStatus{}, httpapi.Invalid("Invalid action")
	}
	return status, tx.Commit()
}

func (g userSheets) lock(ctx context.Context, tx *sql.Tx, c string) (sheetGrant, error) {
	var id, phase, key string
	var data []byte
	err := tx.QueryRowContext(ctx, `SELECT link_id,phase,key_id,ciphertext FROM sheets_links
 WHERE owner_id=$1 AND connector_id=$2 AND (phase NOT IN ('pending','confirm') OR deadline>now()) FOR UPDATE`, g.owner, c).Scan(&id, &phase, &key, &data)
	if err != nil {
		return sheetGrant{}, err
	}
	return g.unseal(g.binding(c, id, phase), key, data)
}

func (g userSheets) save(ctx context.Context, tx *sql.Tx, grant sheetGrant) error {
	data, err := g.seal(grant)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE sheets_links SET phase=$1,key_id=$2,ciphertext=$3,state_digest=NULL,
 deadline=CASE WHEN $1='revoking' AND phase<>'revoking' THEN now() ELSE deadline END
 WHERE owner_id=$4 AND connector_id=$5 AND link_id=$6`, grant.Phase, g.KeyID, data, g.owner, grant.Connector, grant.ID)
	return err
}
