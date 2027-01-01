package mcpconnector

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

// toolsetLinks already checked access to the agent. Its attachment selects a
// capability, never a credential. Even on a shared agent use the caller's own row.
func (s *Service) sheetConnector(ctx context.Context, p auth.PrincipalRecord, id, c string, links []connectorLink) (string, bool) {
	if !s.cfg.Connectors.Sheets.allowed(p.UserID) || id == defaultAgentID {
		return "", false
	}
	matched := false
	for _, link := range links {
		item := link.Connector
		if item.Slug != "sheets" {
			continue
		}
		if matched || item.ID != c || !item.Builtin || common.Value(item.BuiltinKey) != "sheets" || len(link.Tools) != 1 || link.Tools[0] != sheetTool {
			return "", false
		}
		matched = true
	}
	if !matched {
		return "", false
	}
	row, err := s.db.MCPConnector.Query().Where(mcpconnector.OwnerUserIDEQ(p.UserID), mcpconnector.IsBuiltinEQ(true), mcpconnector.BuiltinKeyEQ("sheets"), mcpconnector.SlugEQ("sheets")).Only(ctx)
	if err != nil {
		return "", false
	}
	return row.ID, true
}

type sheetTarget struct {
	ID   string `json:"sheet"`
	Tab  string `json:"tab"`
	Area string `json:"range"`
}

var sheetID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

// Extract just the document ID. User input never sets the destination host.
func (target *sheetTarget) validate() bool {
	if !sheetID.MatchString(target.ID) {
		u, err := url.Parse(target.ID)
		if err != nil || u.Scheme != "https" || u.Host != "docs.google.com" || u.User != nil || !strings.HasPrefix(u.Path, "/spreadsheets/d/") {
			return false
		}
		id, _, _ := strings.Cut(strings.TrimPrefix(u.Path, "/spreadsheets/d/"), "/")
		if !sheetID.MatchString(id) {
			return false
		}
		target.ID = id
	}
	return validArea(target.Area) && utf8.RuneCountInString(target.Tab) <= 100 && strings.IndexFunc(target.Tab, unicode.IsControl) < 0 && !strings.ContainsAny(target.Tab, "[]:*?/\\")
}

func (target sheetTarget) a1() string {
	if target.Tab == "" {
		return target.Area
	}
	return "'" + strings.ReplaceAll(target.Tab, "'", "''") + "'!" + target.Area
}

var sheetArea = regexp.MustCompile(`^([A-Z]{1,3})([1-9][0-9]{0,6}):([A-Z]{1,3})([1-9][0-9]{0,6})$`)

func validArea(area string) bool {
	m := sheetArea.FindStringSubmatch(area)
	if m == nil {
		return false
	}
	column := func(s string) int {
		n := 0
		for _, r := range s {
			n = n*26 + int(r-'A'+1)
		}
		return n
	}
	top, _ := strconv.Atoi(m[2])
	bottom, _ := strconv.Atoi(m[4])
	width := column(m[3]) - column(m[1]) + 1
	return width > 0 && bottom >= top && int64(width)*int64(bottom-top+1) <= 500
}

func (g *GatewayConfig) verifyRead(r *http.Request, body []byte) bool {
	stamp, nonce := r.Header.Get("X-Sheets-Time"), r.Header.Get("X-Sheets-Nonce")
	ts, err := strconv.ParseInt(stamp, 10, 64)
	now := time.Now().Unix()
	if err != nil || ts < now-30 || ts > now+5 || len(nonce) != 32 || r.URL.RawQuery != "" {
		return false
	}
	sig, err := hex.DecodeString(r.Header.Get("X-Sheets-Signature"))
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, g.signingKey)
	io.WriteString(mac, strings.Join([]string{"kai.sheets.v1", r.Method, r.URL.EscapedPath(), r.Header.Get(auth.IdentityHeader), stamp, nonce, ""}, "\n"))
	mac.Write(body)
	return hmac.Equal(sig, mac.Sum(nil))
}

func (s *Service) readSheet(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) (failure error) {
	ctx := r.Context()
	id, c := r.PathValue("agent_id"), r.PathValue("connector_id")
	g := s.cfg.Connectors.Sheets
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1024))
	if err != nil || !g.allowed(p.UserID) || !s.cfg.Connectors.Gateway.verifyRead(r, body) {
		return httpapi.Forbidden()
	}
	nonce := r.Header.Get("X-Sheets-Nonce")
	defer func() {
		slog.Info("Sheets read", "request", nonce, "user", p.UserID, "agent", id, "connector", c, "allowed", failure == nil)
	}()
	if _, err = g.db.ExecContext(ctx, `INSERT INTO sheets_requests VALUES($1,now()+interval '1 minute')`, nonce); err != nil {
		return httpapi.Forbidden()
	}
	var args sheetTarget
	d := json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	if d.Decode(&args) != nil || d.Decode(new(any)) != io.EOF || !args.validate() {
		return httpapi.Invalid("Provide a Google Sheets URL or ID, optional tab, and A1 rectangle of up to 500 cells")
	}
	links, err := s.toolsetLinks(ctx, id, p)
	if err != nil {
		return httpapi.Forbidden()
	}
	personal, allowed := s.sheetConnector(ctx, p, id, c, links)
	if !allowed {
		return httpapi.Forbidden()
	}
	values, err := g.forUser(p.UserID).values(ctx, personal, args)
	if err != nil {
		return err
	}
	httpapi.Respond(w, 200, map[string]any{"values": values})
	return nil
}
