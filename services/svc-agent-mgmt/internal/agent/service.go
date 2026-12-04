package agent

import (
	"context"
	"crypto/rand"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/gin-gonic/gin"
	"github.com/lib/pq"
)

//go:embed schema.sql
var schemaDDL string

type Config struct {
	Auth        auth.Authenticator
	Storage     *Storage
	Catalog     *Catalog
	Connectors  *ConnectorConfig
	UploadLimit int64
	Origins     []string
}

type Service struct {
	db           *ent.Client
	cfg          Config
	log          *slog.Logger
	builtinMu    sync.Mutex
	builtinRetry map[string]time.Time
}

func Open(ctx context.Context, dsn string) (*ent.Client, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, errors.New("invalid agent database configuration")
	}
	db.SetMaxOpenConns(12)
	db.SetMaxIdleConns(4)
	tx, err := db.BeginTx(ctx, nil)
	if err == nil {
		defer tx.Rollback()
		_, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(809331201)")
		if err == nil {
			_, err = tx.ExecContext(ctx, schemaDDL)
		}
		if err == nil {
			err = tx.Commit()
		}
	}
	if err != nil {
		db.Close()
		return nil, err
	}
	return ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db))), nil
}

func New(db *ent.Client, cfg Config, logger *slog.Logger) *Service {
	return &Service{db: db, cfg: cfg, log: logger, builtinRetry: make(map[string]time.Time)}
}

type httpError struct {
	status  int
	message string
}

func (e httpError) Error() string { return e.message }

func invalid(message string) error  { return httpError{http.StatusUnprocessableEntity, message} }
func missing(kind string) error     { return httpError{http.StatusNotFound, kind + " not found"} }
func bad(message string) error      { return httpError{http.StatusBadRequest, message} }
func forbidden() error              { return httpError{http.StatusForbidden, "Access denied"} }
func conflict(message string) error { return httpError{http.StatusConflict, message} }

func respond(w http.ResponseWriter, status int, data any) {
	if status == http.StatusNoContent {
		w.WriteHeader(status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func (s *Service) failure(w http.ResponseWriter, r *http.Request, err error) {
	var problem httpError
	switch {
	case errors.As(err, &problem):
	case errors.Is(err, auth.ErrUnauthenticated):
		problem = httpError{401, "Valid credentials are required"}
	case errors.Is(err, auth.ErrDeactivated):
		problem = httpError{403, "Account deactivated"}
	case errors.Is(err, auth.ErrNotFound):
		problem = httpError{404, "Account not provisioned"}
	case errors.Is(err, auth.ErrLookup):
		problem = httpError{503, "Identity service unavailable"}
	case isDuplicate(err):
		problem = httpError{409, "A resource with those details already exists"}
	default:
		s.log.Error("agent request failed", "route", r.Pattern, "error_type", fmt.Sprintf("%T", err))
		problem = httpError{500, "Agent service request failed"}
	}
	respond(w, problem.status, map[string]string{"detail": problem.message})
}

func isDuplicate(err error) bool {
	var pg *pq.Error
	return errors.As(err, &pg) && pg.Code == "23505"
}

type action func(http.ResponseWriter, *http.Request, auth.PrincipalRecord) error

func (s *Service) secure(fn action) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := s.cfg.Auth.Principal(r)
		if err == nil && strings.HasPrefix(r.URL.Path, "/internal/") {
			if p.Via != "service" {
				err = httpError{403, "Service identity required"}
			} else {
				w.Header().Set("Cache-Control", "no-store")
			}
		}
		if err == nil {
			err = fn(w, r, p.PrincipalRecord)
		}
		if err != nil {
			s.failure(w, r, err)
		}
	}
}

func (s *Service) Handler() http.Handler {
	router := gin.New()
	router.RedirectTrailingSlash = false
	router.HandleMethodNotAllowed = true
	router.UseEscapedPath = true
	router.UnescapePathValues = false
	_ = router.SetTrustedProxies(nil)
	router.NoRoute(func(c *gin.Context) { http.NotFound(c.Writer, c.Request) })
	router.NoMethod(func(c *gin.Context) {
		http.Error(c.Writer, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
	})
	router.Use(s.cors)
	register(router, http.MethodGet, "/health", func(w http.ResponseWriter, _ *http.Request) {
		respond(w, 200, map[string]string{"status": "ok"})
	})
	register(router, http.MethodGet, "/models", s.cfg.Catalog.serve)
	s.agentRoutes(router)
	s.skillRoutes(router)
	s.connectorRoutes(router)
	return router
}

func register(router *gin.Engine, method, path string, handle http.HandlerFunc) {
	handler := func(c *gin.Context) {
		r := c.Request
		r.Pattern = method + " " + c.FullPath()
		for _, param := range c.Params {
			raw := param.Value
			if param.Key == "path" {
				raw = strings.TrimPrefix(raw, "/")
			}
			value, err := url.PathUnescape(raw)
			if err != nil {
				http.NotFound(c.Writer, r)
				return
			}
			r.SetPathValue(param.Key, value)
		}
		handle(c.Writer, r)
	}
	router.Handle(method, path, handler)
	if method == http.MethodGet {
		router.HEAD(path, handler)
	}
}

func (s *Service) cors(c *gin.Context) {
	if origin := c.Request.Header.Get("Origin"); origin != "" {
		h := c.Writer.Header()
		h.Add("Vary", "Origin")
		if slices.Contains(s.cfg.Origins, origin) {
			h.Set("Access-Control-Allow-Origin", origin)
			h.Set("Access-Control-Allow-Credentials", "true")
			h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			if c.Request.Method == http.MethodOptions {
				c.AbortWithStatus(http.StatusNoContent)
				return
			}
		}
	}
	c.Next()
}

func decode(w http.ResponseWriter, r *http.Request, dest any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	if err := d.Decode(dest); err != nil {
		return invalid("Invalid request body")
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return invalid("Invalid request body")
	}
	return nil
}

func withTx(s *Service, ctx context.Context, fn func(*ent.Client) error) error {
	tx, err := s.db.Tx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx.Client()); err != nil {
		return err
	}
	return tx.Commit()
}

func uid() string {
	var id [16]byte
	_, _ = rand.Read(id[:])
	id[6] = (id[6] & 15) | 64
	id[8] = (id[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:])
}

type Scope struct {
	Visibility     string  `json:"visibility"`
	OrganizationID *string `json:"organization_id"`
	GroupID        *string `json:"group_id"`
	Hidden         bool    `json:"hidden_from_members"`
}

func resolveScope(scope Scope, p auth.PrincipalRecord) (Scope, error) {
	switch scope.Visibility {
	case "", auth.Personal:
		return Scope{Visibility: auth.Personal}, nil
	case auth.Group, auth.Org:
	default:
		return Scope{}, invalid("Invalid visibility")
	}
	if value(scope.OrganizationID) == "" {
		scope.OrganizationID = p.OrganizationID
	}
	if value(scope.OrganizationID) == "" {
		return Scope{}, bad("Shared resources require an organization")
	}
	if value(p.OrganizationID) != value(scope.OrganizationID) {
		return Scope{}, forbidden()
	}
	if scope.Visibility == auth.Group {
		if value(scope.GroupID) == "" {
			return Scope{}, bad("GROUP visibility requires group_id")
		}
	} else {
		scope.GroupID = nil
	}
	if !auth.CanCreateInScope(scope.Visibility, value(scope.OrganizationID), value(scope.GroupID), p) {
		return Scope{}, forbidden()
	}
	return scope, nil
}

func value[T any](p *T) T {
	if p != nil {
		return *p
	}
	var zero T
	return zero
}

func (scope Scope) resource(user string) auth.Resource {
	return auth.Resource{UserID: user, Visibility: scope.Visibility, OrganizationID: value(scope.OrganizationID), GroupID: value(scope.GroupID), HiddenFromMembers: scope.Hidden}
}

func access(kind string, scope Scope, owner string, p auth.PrincipalRecord, write bool) error {
	res := scope.resource(owner)
	manage := auth.CanManage(res, p)
	if !manage && !auth.CanSee(res, p) {
		return missing(kind)
	}
	if write && !manage {
		return forbidden()
	}
	return nil
}

// Normal listings follow membership and omit hidden resources. The management
// view uses the caller's administrative scopes.
func visibleResources(p auth.PrincipalRecord, manageable bool) func(*entsql.Selector) {
	return func(s *entsql.Selector) {
		visibility, organization, group := s.C("visibility"), s.C("organization_id"), s.C("group_id")
		personal := entsql.And(entsql.EQ(visibility, auth.Personal), entsql.EQ(s.C("user_id"), p.UserID))
		orgScope := entsql.False()
		if orgID := value(p.OrganizationID); orgID != "" {
			orgScope = entsql.EQ(organization, orgID)
		}
		org := entsql.And(entsql.EQ(visibility, auth.Org), orgScope)
		groupScope := entsql.EQ(visibility, auth.Group)
		groups := make([]any, 0, len(p.Groups))
		for _, g := range p.Groups {
			if !manageable || g.Role == auth.GroupAdmin {
				groups = append(groups, g.GroupID)
			}
		}
		groupMembership := entsql.In(group, groups...)
		if !manageable {
			s.Where(entsql.And(entsql.EQ(s.C("hidden_from_members"), false),
				entsql.Or(personal, org, entsql.And(groupScope, groupMembership))))
			return
		}
		managed := entsql.And(groupScope, groupMembership)
		if p.IsOrgAdmin() {
			managed = entsql.Or(org, entsql.And(groupScope, orgScope), managed)
		}
		s.Where(entsql.Or(personal, managed))
	}
}

func wants(r *http.Request, name string) bool {
	return slices.Contains([]string{"true", "1", "yes", "on"}, strings.ToLower(r.URL.Query().Get(name)))
}

func utc() time.Time { return time.Now().UTC().Truncate(time.Microsecond) }
