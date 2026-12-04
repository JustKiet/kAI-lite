package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"

	platformauth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/gin-gonic/gin"
	"github.com/lib/pq"
)

type Action func(http.ResponseWriter, *http.Request, platformauth.PrincipalRecord) error

type API struct {
	Auth    platformauth.Authenticator
	Origins []string
	Logger  *slog.Logger
}

type HTTPError struct {
	Status  int
	Message string
}

func (e HTTPError) Error() string { return e.Message }

func Invalid(message string) error  { return HTTPError{http.StatusUnprocessableEntity, message} }
func Missing(kind string) error     { return HTTPError{http.StatusNotFound, kind + " not found"} }
func Bad(message string) error      { return HTTPError{http.StatusBadRequest, message} }
func Forbidden() error              { return HTTPError{http.StatusForbidden, "Access denied"} }
func Conflict(message string) error { return HTTPError{http.StatusConflict, message} }

func Respond(w http.ResponseWriter, status int, data any) {
	if status == http.StatusNoContent {
		w.WriteHeader(status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func (a *API) Failure(w http.ResponseWriter, r *http.Request, err error) {
	var problem HTTPError
	switch {
	case errors.As(err, &problem):
	case errors.Is(err, platformauth.ErrUnauthenticated):
		problem = HTTPError{http.StatusUnauthorized, "Valid credentials are required"}
	case errors.Is(err, platformauth.ErrDeactivated):
		problem = HTTPError{http.StatusForbidden, "Account deactivated"}
	case errors.Is(err, platformauth.ErrNotFound):
		problem = HTTPError{http.StatusNotFound, "Account not provisioned"}
	case errors.Is(err, platformauth.ErrLookup):
		problem = HTTPError{http.StatusServiceUnavailable, "Identity service unavailable"}
	case IsDuplicate(err):
		problem = HTTPError{http.StatusConflict, "A resource with those details already exists"}
	default:
		if a.Logger != nil {
			a.Logger.Error("agent service request failed", "route", r.Pattern, "error_type", fmt.Sprintf("%T", err))
		}
		problem = HTTPError{http.StatusInternalServerError, "Agent service request failed"}
	}
	Respond(w, problem.Status, map[string]string{"detail": problem.Message})
}

func (a *API) Secure(fn Action) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := a.Auth.Principal(r)
		if err == nil && strings.HasPrefix(r.URL.Path, "/internal/") {
			if p.Via != "service" {
				err = HTTPError{http.StatusForbidden, "Service identity required"}
			} else {
				w.Header().Set("Cache-Control", "no-store")
			}
		}
		if err == nil {
			err = fn(w, r, p.PrincipalRecord)
		}
		if err != nil {
			a.Failure(w, r, err)
		}
	}
}

func Register(router *gin.Engine, method, path string, handle http.HandlerFunc) {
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

func (a *API) CORS(c *gin.Context) {
	if origin := c.Request.Header.Get("Origin"); origin != "" {
		h := c.Writer.Header()
		h.Add("Vary", "Origin")
		if slices.Contains(a.Origins, origin) {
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

func Decode(w http.ResponseWriter, r *http.Request, dest any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	if err := d.Decode(dest); err != nil {
		return Invalid("Invalid request body")
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return Invalid("Invalid request body")
	}
	return nil
}

func WithTx(ctx context.Context, db *ent.Client, fn func(*ent.Client) error) error {
	tx, err := db.Tx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx.Client()); err != nil {
		return err
	}
	return tx.Commit()
}

func IsDuplicate(err error) bool {
	var pg *pq.Error
	return errors.As(err, &pg) && pg.Code == "23505"
}
