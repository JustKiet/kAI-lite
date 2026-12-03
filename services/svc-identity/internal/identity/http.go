package identity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"unicode/utf8"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/lib/pq"
)

type Config struct {
	InitialAdminEmail string
	ConsentVersion    string
	AuditKey          string
	Accounts          *Accounts
}

type server struct {
	store
	auth   auth.Authenticator
	config Config
	log    *slog.Logger
}

type object map[string]any

type response struct {
	status int
	body   any
}

func ok(body any) response      { return response{http.StatusOK, body} }
func created(body any) response { return response{http.StatusCreated, body} }
func noContent() response       { return response{http.StatusNoContent, nil} }

type handler func(*http.Request) (response, error)
type userHandler func(*http.Request, queries, auth.Principal) (response, error)

type httpError struct {
	status int
	detail any
}

func (e httpError) Error() string  { return http.StatusText(e.status) }
func bad(message string) error     { return httpError{400, message} }
func invalid(message string) error { return httpError{422, message} }

func NewHandler(db *sql.DB, tokens *auth.TokenValidator, signer *auth.ServiceIdentity, config Config, logger *slog.Logger) http.Handler {
	if config.ConsentVersion == "" {
		config.ConsentVersion = "v1"
	}
	config.InitialAdminEmail = strings.ToLower(strings.TrimSpace(config.InitialAdminEmail))
	s := &server{store{db}, auth.Authenticator{Tokens: tokens, Identity: signer, Resolver: principalResolver{db}}, config, logger}
	mux := http.NewServeMux()
	s.register(mux, "GET /health", s.health)
	s.register(mux, "POST /me/sync", s.sync)
	s.register(mux, "GET /me", s.user("", s.me))
	s.register(mux, "PUT /me", s.mutation("", s.updateMe))
	s.register(mux, "GET /me/scopes", s.user("", s.scopes))
	s.register(mux, "GET /users/me/settings", s.user("", s.settings))
	s.register(mux, "PATCH /users/me/settings", s.mutation("", s.updateSettings))
	s.register(mux, "GET /users/me/preferences", s.user("", s.preferences))
	s.register(mux, "PUT /users/me/preferences", s.mutation("", s.updatePreferences))
	s.register(mux, "DELETE /users/me/preferences", s.mutation("", s.revokePreferences))
	s.register(mux, "POST /users/me/consent", s.mutation("", s.grantConsent))

	s.register(mux, "GET /org", s.user(memberOnly, s.organization))
	s.register(mux, "PATCH /org", s.mutation(auth.OrgAdmin, s.renameOrg))
	s.register(mux, "GET /org/groups", s.user(memberOnly, s.groups))
	s.register(mux, "POST /org/groups", s.mutation(auth.OrgAdmin, s.createGroup))
	s.register(mux, "PATCH /org/groups/{group_id}", s.mutation(auth.GroupAdmin, s.updateGroup))
	s.register(mux, "DELETE /org/groups/{group_id}", s.mutation(auth.OrgAdmin, s.deleteGroup))
	s.register(mux, "GET /org/members", s.user(memberOnly, s.orgMembers))
	s.register(mux, "PATCH /org/members/{user_id}", s.mutation(auth.OrgAdmin, s.changeOrgRole))
	s.register(mux, "DELETE /org/members/{user_id}", s.setMemberStatus(false))
	s.register(mux, "POST /org/members/{user_id}/reactivate", s.setMemberStatus(true))
	s.register(mux, "GET /org/groups/{group_id}/members", s.user(memberOnly, s.groupMembers))
	s.register(mux, "POST /org/groups/{group_id}/members", s.mutation(auth.GroupAdmin, s.addGroupMember))
	s.register(mux, "PATCH /org/groups/{group_id}/members/{user_id}", s.mutation(auth.GroupAdmin, s.changeGroupRole))
	s.register(mux, "DELETE /org/groups/{group_id}/members/{user_id}", s.mutation(auth.GroupAdmin, s.removeGroupMember))
	s.register(mux, "GET /org/invitations", s.user(auth.OrgAdmin, s.invitations))
	s.register(mux, "POST /org/invitations", s.createInvitation)
	s.register(mux, "DELETE /org/invitations/{invitation_id}", s.revokeInvitation)

	s.register(mux, "GET /internal/principals/by-sub/{sub}", s.service(s.bySubject))
	s.register(mux, "GET /internal/principals/{user_id}", s.service(s.byUserID))
	s.register(mux, "GET /internal/users/{user_id}/context", s.service(s.userContext))
	return mux
}

func (s *server) health(r *http.Request) (response, error) {
	if err := s.db.PingContext(r.Context()); err != nil {
		return response{}, httpError{503, "Identity database unavailable"}
	}
	return ok(object{"status": "ok"}), nil
}

func (s *server) register(mux *http.ServeMux, pattern string, h handler) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
		w.Header().Set("Cache-Control", "no-store")
		result, err := h(r)
		if err != nil {
			result = s.failure(r, err)
		}
		if result.status == http.StatusUnauthorized {
			w.Header().Set("WWW-Authenticate", "Bearer")
		}
		if result.body == nil {
			w.WriteHeader(result.status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(result.status)
		if err := json.NewEncoder(w).Encode(result.body); err != nil {
			s.log.Debug("write identity response", "error", err)
		}
	})
}

func (s *server) failure(r *http.Request, err error) response {
	var supplied httpError
	var pg *pq.Error
	status, detail := http.StatusInternalServerError, any("Identity service error")
	switch {
	case errors.As(err, &supplied):
		status, detail = supplied.status, supplied.detail
	case errors.Is(err, auth.ErrUnauthenticated):
		status, detail = 401, object{"code": "UNAUTHENTICATED", "message": "Invalid or missing credentials"}
	case errors.Is(err, auth.ErrNotFound) && !strings.HasPrefix(r.URL.Path, "/internal/"):
		status, detail = 401, object{"code": "SYNC_REQUIRED", "message": "Call POST /me/sync first"}
	case errors.Is(err, auth.ErrNotFound), errors.Is(err, sql.ErrNoRows):
		status, detail = 404, "Identity record not found"
	case errors.Is(err, auth.ErrDeactivated):
		status = 403
		if strings.HasPrefix(r.URL.Path, "/internal/") {
			status = 410
		}
		detail = object{"code": "ACCOUNT_DEACTIVATED", "message": "An organization admin removed this account from the organization."}
	case errors.Is(err, auth.ErrLookup):
		status, detail = 503, "Identity lookup unavailable"
	case errors.As(err, &pg) && pg.Code == "23505":
		status, detail = 400, "An identity record with these values already exists"
	}
	if status >= 500 {
		s.log.Error("identity request failed", "route", r.Pattern, "status", status, "error", err)
	}
	return response{status, object{"detail": detail}}
}

const memberOnly = "organization member"

func checkRole(r *http.Request, p auth.Principal, role string) error {
	if role != "" && p.OrganizationID == nil {
		return httpError{403, "Organization membership required"}
	}
	if role == auth.OrgAdmin && !p.IsOrgAdmin() {
		return httpError{403, "Organization admin role required"}
	}
	if role == auth.GroupAdmin && !p.IsOrgAdmin() && !p.IsGroupAdmin(r.PathValue("group_id")) {
		return httpError{403, "Group admin role required"}
	}
	return nil
}

func (s *server) user(role string, h userHandler) handler {
	return func(r *http.Request) (response, error) {
		p, err := s.auth.Principal(r)
		if err != nil {
			return response{}, err
		}
		if err := checkRole(r, p, role); err != nil {
			return response{}, err
		}
		return h(r, s.db, p)
	}
}

func (s *server) mutation(role string, h userHandler) handler {
	return func(r *http.Request) (response, error) {
		tx, p, err := s.beginAuthorized(r, role)
		if err != nil {
			return response{}, err
		}
		defer tx.Rollback()
		result, err := h(r, tx, p)
		if err != nil {
			return response{}, err
		}
		if err := tx.Commit(); err != nil {
			return response{}, err
		}
		if role != "" {
			s.auditOrg(r, p.UserID, "")
		}
		return result, nil
	}
}

func (s *server) auditOrg(r *http.Request, actor, invitationID string) {
	if invitationID == "" {
		invitationID = r.PathValue("invitation_id")
	}
	s.log.Info("organization changed", "route", r.Pattern, "actor", actor,
		"user_id", r.PathValue("user_id"), "group_id", r.PathValue("group_id"), "invitation_id", invitationID)
}

func (s *server) beginAuthorized(r *http.Request, role string) (*sql.Tx, auth.Principal, error) {
	// Verify credentials before taking a database lock. Resolve permissions
	// inside the transaction, after acquiring the lock.
	var p auth.Principal
	var id string
	column := "u.subject"
	if len(r.Header.Values("Authorization")) != 0 {
		claims, err := s.auth.TokenClaims(r)
		if err != nil {
			return nil, p, err
		}
		id, p.Via = claims.Subject, "user"
	} else {
		claims, err := s.auth.Service(r)
		if err != nil || claims.UserID == nil {
			return nil, p, auth.ErrUnauthenticated
		}
		id, column, p.Via, p.Service = *claims.UserID, "u.id", "service", claims.Service
	}

	ctx := r.Context()
	var tx *sql.Tx
	var err error
	if role == "" {
		tx, err = s.db.BeginTx(ctx, nil)
	} else {
		tx, err = s.membershipTx(ctx)
	}
	if err != nil {
		return nil, p, err
	}
	success := false
	defer func() {
		if !success {
			tx.Rollback()
		}
	}()
	if role == "" {
		var userID string
		err = tx.QueryRowContext(ctx, "SELECT id FROM users u WHERE "+column+"=$1 FOR UPDATE", id).Scan(&userID)
		if errors.Is(err, sql.ErrNoRows) {
			err = auth.ErrNotFound
		}
		if err != nil {
			return nil, p, err
		}
	}
	p.PrincipalRecord, err = (principalResolver{tx}).principal(ctx, column, id)
	if err != nil {
		return nil, p, err
	}
	if err := checkRole(r, p, role); err != nil {
		return nil, p, err
	}
	success = true
	return tx, p, nil
}

func (s *server) service(h handler) handler {
	return func(r *http.Request) (response, error) {
		if _, err := s.auth.Service(r); err != nil {
			return response{}, err
		}
		return h(r)
	}
}

func (s *server) bySubject(r *http.Request) (response, error) {
	record, err := s.auth.Resolver.BySubject(r.Context(), r.PathValue("sub"))
	return ok(record), err
}

func (s *server) byUserID(r *http.Request) (response, error) {
	record, err := s.auth.Resolver.ByUserID(r.Context(), r.PathValue("user_id"))
	return ok(record), err
}

func decode[T any](r *http.Request, dst *T, strict bool) error {
	d := json.NewDecoder(r.Body)
	if strict {
		d.DisallowUnknownFields()
	}
	// Decode through a pointer to distinguish JSON null from an empty object.
	target := dst
	if err := d.Decode(&target); err != nil || target == nil || d.Decode(new(any)) != io.EOF {
		return invalid("Expected a valid JSON object")
	}
	return nil
}

func validName(name string) bool {
	return strings.TrimSpace(name) != "" && utf8.RuneCountInString(name) <= 255
}

func requiredRow(ctx context.Context, q queries, statement string, args ...any) error {
	result, err := q.ExecContext(ctx, statement, args...)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}
