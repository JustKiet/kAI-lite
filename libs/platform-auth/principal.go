package platformauth

import (
	"context"
	"errors"
	"net/http"
	"strings"
)

const (
	OrgAdmin   = "ORG_ADMIN"
	GroupAdmin = "GROUP_ADMIN"
	Member     = "MEMBER"

	Personal = "PERSONAL"
	Org      = "ORG"
	Group    = "GROUP"
)

type GroupMembership struct {
	GroupID string `json:"group_id"`
	Role    string `json:"role"`
}

type PrincipalRecord struct {
	UserID         string            `json:"user_id"`
	Subject        *string           `json:"sub"`
	Username       *string           `json:"username"`
	Email          *string           `json:"email"`
	OrganizationID *string           `json:"organization_id"`
	OrgRole        *string           `json:"org_role"`
	Groups         []GroupMembership `json:"groups"`
}

type Principal struct {
	PrincipalRecord
	Via     string
	Service string
}

func (p PrincipalRecord) GroupIDs() []string {
	ids := make([]string, 0, len(p.Groups))
	for _, group := range p.Groups {
		ids = append(ids, group.GroupID)
	}
	return ids
}

func (p PrincipalRecord) IsOrgAdmin() bool {
	return p.OrgRole != nil && *p.OrgRole == OrgAdmin
}

func (p PrincipalRecord) IsGroupMember(id string) bool {
	for _, group := range p.Groups {
		if group.GroupID == id {
			return true
		}
	}
	return false
}

func (p PrincipalRecord) IsGroupAdmin(id string) bool {
	for _, group := range p.Groups {
		if group.GroupID == id && group.Role == GroupAdmin {
			return true
		}
	}
	return false
}

type Resource struct {
	UserID, Visibility, OrganizationID, GroupID string
	HiddenFromMembers                           bool
}

func CanCreateInScope(visibility, orgID, groupID string, p PrincipalRecord) bool {
	sameOrgAdmin := p.IsOrgAdmin() && orgID != "" && p.OrganizationID != nil && orgID == *p.OrganizationID
	switch visibility {
	case Personal:
		return true
	case Org:
		return sameOrgAdmin
	case Group:
		return groupID != "" && (sameOrgAdmin || p.IsGroupAdmin(groupID))
	}
	return false
}

func CanManage(r Resource, p PrincipalRecord) bool {
	if r.Visibility == Personal {
		return p.UserID != "" && r.UserID == p.UserID
	}
	return CanCreateInScope(r.Visibility, r.OrganizationID, r.GroupID, p)
}

func CanSee(r Resource, p PrincipalRecord) bool {
	if r.HiddenFromMembers && !CanManage(r, p) {
		return false
	}
	switch r.Visibility {
	case Personal:
		return p.UserID != "" && r.UserID == p.UserID
	case Org:
		return r.OrganizationID != "" && p.OrganizationID != nil && r.OrganizationID == *p.OrganizationID
	case Group:
		return r.GroupID != "" && p.IsGroupMember(r.GroupID)
	}
	return false
}

var (
	ErrNotFound        = errors.New("principal not found")
	ErrDeactivated     = errors.New("principal deactivated")
	ErrLookup          = errors.New("principal lookup failed")
	ErrUnauthenticated = errors.New("invalid or missing credentials")
)

type Resolver interface {
	BySubject(context.Context, string) (PrincipalRecord, error)
	ByUserID(context.Context, string) (PrincipalRecord, error)
}

type Authenticator struct {
	Tokens   *TokenValidator
	Identity *ServiceIdentity
	Resolver Resolver
}

func (a Authenticator) TokenClaims(r *http.Request) (TokenClaims, error) {
	values := r.Header.Values("Authorization")
	if len(values) != 1 {
		return TokenClaims{}, ErrUnauthenticated
	}
	fields := strings.Fields(values[0])
	if len(fields) != 2 || !strings.EqualFold(fields[0], "Bearer") {
		return TokenClaims{}, ErrUnauthenticated
	}
	claims, err := a.Tokens.Validate(r.Context(), fields[1])
	if err != nil {
		return TokenClaims{}, ErrUnauthenticated
	}
	return claims, nil
}

func (a Authenticator) Service(r *http.Request) (ServiceClaims, error) {
	values := r.Header.Values(IdentityHeader)
	if len(values) == 1 {
		if claims, err := a.Identity.Verify(values[0]); err == nil {
			return claims, nil
		}
	}
	return ServiceClaims{}, ErrUnauthenticated
}

func (a Authenticator) Principal(r *http.Request) (Principal, error) {
	if len(r.Header.Values("Authorization")) != 0 {
		claims, err := a.TokenClaims(r)
		if err != nil {
			return Principal{}, err
		}
		p, err := a.Resolver.BySubject(r.Context(), claims.Subject)
		return Principal{PrincipalRecord: p, Via: "user"}, err
	}
	service, err := a.Service(r)
	if err != nil || service.UserID == nil {
		return Principal{}, ErrUnauthenticated
	}
	p, err := a.Resolver.ByUserID(r.Context(), *service.UserID)
	return Principal{PrincipalRecord: p, Via: "service", Service: service.Service}, err
}

type mcpUserKey struct{}

// MCPIdentity requires signed service credentials carrying an acting user.
func (a Authenticator) MCPIdentity(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, err := a.Service(r)
		if err != nil || claims.UserID == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			w.Write([]byte(`{"detail":"A valid platform service identity is required."}`))
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), mcpUserKey{}, *claims.UserID)))
	})
}

func MCPUserID(ctx context.Context) (string, bool) {
	userID, ok := ctx.Value(mcpUserKey{}).(string)
	return userID, ok
}
