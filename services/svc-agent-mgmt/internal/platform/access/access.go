package access

import (
	entsql "entgo.io/ent/dialect/sql"
	platformauth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

type Scope struct {
	Visibility     string  `json:"visibility"`
	OrganizationID *string `json:"organization_id"`
	GroupID        *string `json:"group_id"`
	Hidden         bool    `json:"hidden_from_members"`
}

func ResolveScope(scope Scope, p platformauth.PrincipalRecord) (Scope, error) {
	switch scope.Visibility {
	case "", platformauth.Personal:
		return Scope{Visibility: platformauth.Personal}, nil
	case platformauth.Group, platformauth.Org:
	default:
		return Scope{}, httpapi.Invalid("Invalid visibility")
	}
	if value(scope.OrganizationID) == "" {
		scope.OrganizationID = p.OrganizationID
	}
	if value(scope.OrganizationID) == "" {
		return Scope{}, httpapi.Bad("Shared resources require an organization")
	}
	if value(p.OrganizationID) != value(scope.OrganizationID) {
		return Scope{}, httpapi.Forbidden()
	}
	if scope.Visibility == platformauth.Group {
		if value(scope.GroupID) == "" {
			return Scope{}, httpapi.Bad("GROUP visibility requires group_id")
		}
	} else {
		scope.GroupID = nil
	}
	if !platformauth.CanCreateInScope(scope.Visibility, value(scope.OrganizationID), value(scope.GroupID), p) {
		return Scope{}, httpapi.Forbidden()
	}
	return scope, nil
}

func (scope Scope) Resource(user string) platformauth.Resource {
	return platformauth.Resource{
		UserID: user, Visibility: scope.Visibility,
		OrganizationID: value(scope.OrganizationID), GroupID: value(scope.GroupID),
		HiddenFromMembers: scope.Hidden,
	}
}

func Check(kind string, scope Scope, owner string, p platformauth.PrincipalRecord, write bool) error {
	res := scope.Resource(owner)
	manage := platformauth.CanManage(res, p)
	if !manage && !platformauth.CanSee(res, p) {
		return httpapi.Missing(kind)
	}
	if write && !manage {
		return httpapi.Forbidden()
	}
	return nil
}

func VisibleResources(p platformauth.PrincipalRecord, manageable bool) func(*entsql.Selector) {
	return func(s *entsql.Selector) {
		visibility, organization, group := s.C("visibility"), s.C("organization_id"), s.C("group_id")
		personal := entsql.And(entsql.EQ(visibility, platformauth.Personal), entsql.EQ(s.C("user_id"), p.UserID))
		orgScope := entsql.False()
		if orgID := value(p.OrganizationID); orgID != "" {
			orgScope = entsql.EQ(organization, orgID)
		}
		org := entsql.And(entsql.EQ(visibility, platformauth.Org), orgScope)
		groupScope := entsql.EQ(visibility, platformauth.Group)
		groups := make([]any, 0, len(p.Groups))
		for _, g := range p.Groups {
			if !manageable || g.Role == platformauth.GroupAdmin {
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

func value[T any](p *T) T {
	if p != nil {
		return *p
	}
	var zero T
	return zero
}
