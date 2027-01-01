package mcpconnector

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

var providerFailure = httpapi.HTTPError{Status: 502, Message: "Google Sheets unavailable"}
var rejectedGrant = errors.New("Google authorization expired")

type googleTokens struct {
	ID       string `json:"id_token"`
	Access   string `json:"access_token"`
	Refresh  string `json:"refresh_token"`
	Lifetime int64  `json:"expires_in"`
	Scope    string `json:"scope"`
	Error    string `json:"error"`
}

func validScope(scope string) bool {
	fields := strings.Fields(scope)
	for _, field := range fields {
		switch field {
		case sheetsScope, "email", "openid", "https://www.googleapis.com/auth/userinfo.email":
		default:
			return false
		}
	}
	return slices.Contains(fields, sheetsScope)
}

func (g *Sheets) post(ctx context.Context, path string, form url.Values) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, "POST", "https://oauth2.googleapis.com/"+path, strings.NewReader(form.Encode()))
	if err != nil {
		return 0, nil, providerFailure
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := g.client.Do(req)
	if err != nil {
		return 0, nil, providerFailure
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 65537))
	if err != nil || len(body) > 65536 {
		return 0, nil, providerFailure
	}
	return resp.StatusCode, body, nil
}

func (g *Sheets) tokens(ctx context.Context, form url.Values) (googleTokens, error) {
	form.Set("client_id", g.ClientID)
	form.Set("client_secret", g.ClientSecret)
	status, b, err := g.post(ctx, "token", form)
	var tokens googleTokens
	if err != nil || json.Unmarshal(b, &tokens) != nil {
		return googleTokens{}, providerFailure
	}
	if status == 400 && tokens.Error == "invalid_grant" {
		return googleTokens{}, rejectedGrant
	}
	if status != 200 || tokens.Error != "" || tokens.Access == "" || tokens.Lifetime <= 0 || tokens.Lifetime > 86400 {
		return googleTokens{}, providerFailure
	}
	return tokens, nil
}

type sheetAccess struct {
	token       string
	viaComposio bool
}

// The row lock serializes refresh across replicas. Commit rotation even if the
// subsequent read fails. Reuse a token already refreshed by another caller.
func (g userSheets) access(ctx context.Context, c, previous string) (sheetAccess, error) {
	tx, err := g.db.BeginTx(ctx, nil)
	if err != nil {
		return sheetAccess{}, err
	}
	defer tx.Rollback()
	grant, err := g.lock(ctx, tx, c)
	if err != nil || grant.Phase != "active" || !validScope(grant.Scope) {
		return sheetAccess{}, httpapi.Forbidden()
	}
	if grant.Expires.After(time.Now().Add(time.Minute)) && grant.Access != previous {
		return sheetAccess{grant.Access, grant.ViaComposio}, nil
	}
	t, err := g.tokens(ctx, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {grant.Refresh}})
	if errors.Is(err, rejectedGrant) || err == nil && t.Scope != "" && !validScope(t.Scope) {
		grant.Phase = "expired"
		grant.Access = ""
	} else if err != nil {
		return sheetAccess{}, err
	} else {
		grant.Access = t.Access
		grant.Expires = time.Now().Add(time.Duration(t.Lifetime) * time.Second)
		if t.Refresh != "" {
			grant.Refresh = t.Refresh
		}
		if t.Scope != "" {
			grant.Scope = t.Scope
		}
	}
	if err = g.save(ctx, tx, grant); err != nil {
		return sheetAccess{}, err
	}
	if err = tx.Commit(); err != nil {
		return sheetAccess{}, err
	}
	if grant.Phase != "active" {
		return sheetAccess{}, httpapi.Forbidden()
	}
	return sheetAccess{grant.Access, grant.ViaComposio}, nil
}

func (g userSheets) values(ctx context.Context, c string, target sheetTarget) ([][]string, error) {
	address := "https://sheets.googleapis.com/v4/spreadsheets/" + target.ID + "/values/" + url.PathEscape(target.a1()) + "?valueRenderOption=FORMATTED_VALUE"
	var access sheetAccess
	for attempt := 0; attempt < 2; attempt++ {
		var err error
		access, err = g.access(ctx, c, access.token)
		if err != nil {
			return nil, err
		}
		if access.viaComposio {
			return g.composioValues(ctx, target, access.token)
		}
		req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
		if err != nil {
			return nil, providerFailure
		}
		req.Header.Set("Authorization", "Bearer "+access.token)
		resp, err := g.client.Do(req)
		if err != nil {
			return nil, providerFailure
		}
		if resp.StatusCode == 401 {
			resp.Body.Close()
			continue
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 32769))
		resp.Body.Close()
		var result struct {
			Values [][]string `json:"values"`
		}
		if err != nil || resp.StatusCode != 200 || len(body) > 32768 || json.Unmarshal(body, &result) != nil {
			return nil, providerFailure
		}
		if result.Values == nil {
			return [][]string{}, nil
		}
		return result.Values, nil
	}
	return nil, providerFailure
}

func (g *Sheets) remove(ctx context.Context, grant sheetGrant) error {
	// Do not let a delayed retry revoke a newer connection after re-linking.
	tx, err := g.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var present bool
	err = tx.QueryRowContext(ctx, "SELECT true FROM sheets_links WHERE link_id=$1 AND phase='revoking' FOR UPDATE", grant.ID).Scan(&present)
	if err != nil {
		return err
	}
	if grant.Refresh != "" {
		status, body, err := g.post(ctx, "revoke", url.Values{"token": {grant.Refresh}})
		var problem googleTokens
		if err != nil || status != 200 && !(status == 400 && json.Unmarshal(body, &problem) == nil && problem.Error == "invalid_token") {
			return providerFailure
		}
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM sheets_links WHERE link_id=$1 AND phase='revoking'", grant.ID)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (g *Sheets) Run(ctx context.Context) {
	timer := time.NewTicker(time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			g.cleanup(ctx)
		}
	}
}

func (g *Sheets) cleanup(ctx context.Context) {
	_, _ = g.db.ExecContext(ctx, "DELETE FROM sheets_requests WHERE expires_at<=now()")
	tx, err := g.db.BeginTx(ctx, nil)
	if err != nil {
		return
	}
	defer tx.Rollback()
	var owner, id, c, phase, key string
	var data []byte
	var discard bool
	err = tx.QueryRowContext(ctx, `SELECT owner_id,link_id,connector_id,phase,key_id,ciphertext,deadline+interval '1 hour'<now()
 FROM sheets_links WHERE (phase='revoking' OR (phase IN ('pending','confirm') AND deadline<=now())) ORDER BY deadline LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(&owner, &id, &c, &phase, &key, &data, &discard)
	if err != nil {
		return
	}
	user := g.forUser(owner)
	grant, err := g.unseal(user.binding(c, id, phase), key, data)
	if err != nil {
		return
	}
	if discard || phase == "pending" {
		if _, err = tx.ExecContext(ctx, "DELETE FROM sheets_links WHERE link_id=$1", id); err == nil {
			_ = tx.Commit()
		}
		return
	}
	grant.Phase = "revoking"
	if user.save(ctx, tx, grant) == nil && tx.Commit() == nil {
		_ = g.remove(ctx, grant)
	}
}
