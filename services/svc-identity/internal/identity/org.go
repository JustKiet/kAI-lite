package identity

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	entsql "entgo.io/ent/dialect/sql"
	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	orm "github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/group"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/groupexclusion"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/groupmembership"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/orgmembership"
)

func (s *server) organization(r *http.Request, q queries, p auth.Principal) (response, error) {
	org, err := q.ent.Organization.Get(r.Context(), *p.OrganizationID)
	if err != nil {
		return response{}, err
	}
	return ok(organizationBody(org)), nil
}

func organizationBody(org *orm.Organization) object {
	return object{"id": org.ID, "name": org.Name, "slug": org.Slug}
}

func (s *server) renameOrg(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct{ Name string }
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if !validName(body.Name) {
		return response{}, invalid("name must contain 1 to 255 characters")
	}
	org, err := q.ent.Organization.UpdateOneID(*p.OrganizationID).SetName(body.Name).Save(r.Context())
	if err != nil {
		return response{}, err
	}
	return ok(organizationBody(org)), nil
}

func groupBody(g *orm.Group) object {
	return object{
		"id": g.ID, "organization_id": g.OrganizationID, "parent_group_id": g.ParentGroupID,
		"name": g.Name, "description": g.Description, "created_by": g.CreatedBy,
	}
}

func (s *server) groups(r *http.Request, q queries, p auth.Principal) (response, error) {
	rows, err := q.ent.Group.Query().Where(group.OrganizationIDEQ(*p.OrganizationID)).
		Order(func(selector *entsql.Selector) {
			selector.OrderBy(entsql.Lower(selector.C(group.FieldName)), selector.C(group.FieldID))
		}).All(r.Context())
	if err != nil {
		return response{}, err
	}
	data := make([]object, 0, len(rows))
	for _, row := range rows {
		data = append(data, groupBody(row))
	}
	return ok(object{"groups": data}), nil
}

func checkGroup(ctx context.Context, q queries, groupID string, orgID *string) error {
	_, err := q.ent.Group.Query().Where(group.IDEQ(groupID), group.OrganizationIDEQ(*orgID)).OnlyID(ctx)
	return err
}

func (s *server) createGroup(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct {
		Name          string  `json:"name"`
		Description   *string `json:"description"`
		ParentGroupID *string `json:"parent_group_id"`
	}
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if !validName(body.Name) {
		return response{}, invalid("name must contain 1 to 255 characters")
	}
	ctx := r.Context()
	if body.ParentGroupID != nil {
		if err := checkGroup(ctx, q, *body.ParentGroupID, p.OrganizationID); err != nil {
			return response{}, err
		}
	}
	row, err := q.ent.Group.Create().
		SetID(newID()).
		SetOrganizationID(*p.OrganizationID).
		SetNillableParentGroupID(body.ParentGroupID).
		SetName(body.Name).
		SetNillableDescription(body.Description).
		SetCreatedBy(p.UserID).
		Save(ctx)
	if err != nil {
		return response{}, err
	}
	return created(groupBody(row)), nil
}

func (s *server) updateGroup(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
	}
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if body.Name != nil && !validName(*body.Name) {
		return response{}, invalid("name must contain 1 to 255 characters")
	}
	row, err := q.ent.Group.UpdateOneID(r.PathValue("group_id")).
		Where(group.OrganizationIDEQ(*p.OrganizationID)).
		SetNillableName(body.Name).
		SetNillableDescription(body.Description).
		Save(r.Context())
	if err != nil {
		return response{}, err
	}
	return ok(groupBody(row)), nil
}

func (s *server) deleteGroup(r *http.Request, q queries, p auth.Principal) (response, error) {
	return noContent(), q.ent.Group.DeleteOneID(r.PathValue("group_id")).
		Where(group.OrganizationIDEQ(*p.OrganizationID)).Exec(r.Context())
}

const memberJSON = "jsonb_build_object('user_id',m.user_id,'username',u.username,'email',u.email,'full_name',u.full_name,'role',m.role,"
const orgMemberJSON = memberJSON + "'status',m.status,'deactivated_at',m.deactivated_at)"
const groupMemberJSON = memberJSON + "'source',m.source)"

func boolQuery(r *http.Request, name string) (bool, error) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return false, nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return false, invalid(name + " must be a boolean")
	}
	return value, nil
}

func (s *server) orgMembers(r *http.Request, q queries, p auth.Principal) (response, error) {
	include, err := boolQuery(r, "include_deactivated")
	if err != nil {
		return response{}, err
	}
	if include && !p.IsOrgAdmin() {
		return response{}, httpError{403, "Organization admin required"}
	}
	data, err := listJSON(r.Context(), q, "SELECT "+orgMemberJSON+` FROM org_memberships m JOIN users u ON u.id=m.user_id
		WHERE m.organization_id=$1 AND ($2 OR m.status='active') ORDER BY lower(u.username),u.id`,
		p.OrganizationID, include)
	return ok(object{"members": data}), err
}

func orgMember(ctx context.Context, q queries, orgID *string, userID string) (response, error) {
	data, err := rowJSON(ctx, q, "SELECT "+orgMemberJSON+` FROM org_memberships m JOIN users u ON u.id=m.user_id
		WHERE m.organization_id=$1 AND m.user_id=$2`, orgID, userID)
	return ok(data), err
}

func activeAdminGuard(ctx context.Context, q queries, orgID *string, userID, verb string) error {
	var soleAdmin bool
	err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT FROM org_memberships
		WHERE organization_id=$1 AND user_id=$2 AND role='ORG_ADMIN' AND status='active')
		AND NOT EXISTS (SELECT FROM org_memberships
		WHERE organization_id=$1 AND user_id<>$2 AND role='ORG_ADMIN' AND status='active')`, orgID, userID).Scan(&soleAdmin)
	if err == nil && soleAdmin {
		return bad("Cannot " + verb + " the only remaining organization admin")
	}
	return err
}

func (s *server) changeOrgRole(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct{ Role string }
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if body.Role != auth.Member && body.Role != auth.OrgAdmin {
		return response{}, invalid("role must be MEMBER or ORG_ADMIN")
	}
	ctx, id := r.Context(), r.PathValue("user_id")
	row, err := q.ent.OrgMembership.Query().Where(orgmembership.IDEQ(id),
		orgmembership.OrganizationIDEQ(*p.OrganizationID)).Only(ctx)
	if err != nil {
		return response{}, err
	}
	if row.Status != "active" {
		return response{}, bad("Reactivate this account before changing its role")
	}
	if body.Role == auth.Member {
		if err := activeAdminGuard(ctx, q, p.OrganizationID, id, "demote"); err != nil {
			return response{}, err
		}
	}
	if err := q.ent.OrgMembership.UpdateOneID(id).SetRole(body.Role).SetSource("MANUAL").Exec(ctx); err != nil {
		return response{}, err
	}
	return orgMember(ctx, q, p.OrganizationID, id)
}

func (s *server) setMemberStatus(active bool) handler {
	return func(r *http.Request) (response, error) {
		ctx, id := r.Context(), r.PathValue("user_id")
		tx, p, err := s.beginAuthorized(r, auth.OrgAdmin)
		if err != nil {
			return response{}, err
		}
		defer tx.Rollback()

		if !active && p.UserID == id {
			return response{}, bad("You cannot remove yourself from the organization")
		}
		// Coordinate with profile and consent writes for this user.
		var locked string
		err = tx.QueryRowContext(ctx, `SELECT u.id FROM users u JOIN org_memberships m ON m.user_id=u.id
			WHERE m.organization_id=$1 AND u.id=$2 FOR UPDATE OF u`, p.OrganizationID, id).Scan(&locked)
		if err != nil {
			return response{}, err
		}
		q := tx.queries
		if active {
			err = q.ent.OrgMembership.Update().
				Where(orgmembership.IDEQ(id), orgmembership.StatusEQ("deactivated")).
				SetStatus("active").ClearDeactivatedAt().ClearDeactivatedBy().Exec(ctx)
		} else {
			err = activeAdminGuard(ctx, q, p.OrganizationID, id, "remove")
			if err == nil {
				err = q.ent.OrgMembership.Update().
					Where(orgmembership.IDEQ(id), orgmembership.StatusEQ("active")).
					SetStatus("deactivated").SetDeactivatedAt(time.Now()).SetDeactivatedBy(p.UserID).Exec(ctx)
			}
			if err == nil {
				_, err = q.ent.GroupMembership.Delete().Where(groupmembership.UserIDEQ(id)).Exec(ctx)
			}
		}
		if err != nil {
			return response{}, err
		}
		result, err := orgMember(ctx, q, p.OrganizationID, id)
		if err != nil {
			return response{}, err
		}
		if err := tx.Commit(); err != nil {
			return response{}, err
		}
		s.auditOrg(r, p.UserID, "")
		s.reconcileMemberAccount(ctx, id)
		return result, nil
	}
}

func (s *server) reconcileMemberAccount(request context.Context, id string) {
	if s.config.Accounts == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(request), 6*time.Second)
	defer cancel()
	tx, err := s.membershipTx(ctx)
	if err == nil {
		defer tx.Rollback()
		var subject string
		var active bool
		err = tx.QueryRowContext(ctx, `SELECT u.subject,m.status='active' FROM users u JOIN org_memberships m ON m.user_id=u.id
			WHERE u.id=$1`, id).Scan(&subject, &active)
		if err == nil {
			err = s.config.Accounts.setEnabled(ctx, subject, active)
		}
	}
	if err != nil {
		s.log.Warn("Authentik account state update failed", "user_id", id, "error", err)
	}
}

func (s *server) groupMembers(r *http.Request, q queries, p auth.Principal) (response, error) {
	ctx, groupID := r.Context(), r.PathValue("group_id")
	if err := checkGroup(ctx, q, groupID, p.OrganizationID); err != nil {
		return response{}, err
	}
	data, err := listJSON(ctx, q, "SELECT "+groupMemberJSON+` FROM group_memberships m JOIN users u ON u.id=m.user_id
		JOIN org_memberships o ON o.user_id=m.user_id WHERE m.group_id=$1 AND o.status='active'
		ORDER BY lower(u.username),u.id`, groupID)
	return ok(object{"members": data}), err
}

func groupMember(ctx context.Context, q queries, groupID, userID string) (response, error) {
	data, err := rowJSON(ctx, q, "SELECT "+groupMemberJSON+` FROM group_memberships m JOIN users u ON u.id=m.user_id
		WHERE m.group_id=$1 AND m.user_id=$2`, groupID, userID)
	return ok(data), err
}

func validGroupRole(role string) bool { return role == auth.Member || role == auth.GroupAdmin }

func (s *server) addGroupMember(r *http.Request, q queries, p auth.Principal) (response, error) {
	body := struct {
		UserID string `json:"user_id"`
		Role   string `json:"role"`
	}{Role: auth.Member}
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if body.UserID == "" || !validGroupRole(body.Role) {
		return response{}, invalid("user_id and a valid group role are required")
	}
	ctx, groupID := r.Context(), r.PathValue("group_id")
	if err := checkGroup(ctx, q, groupID, p.OrganizationID); err != nil {
		return response{}, err
	}
	var active bool
	err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT FROM org_memberships WHERE user_id=u.id
		AND organization_id=$2 AND status='active') FROM users u WHERE id=$1`, body.UserID, p.OrganizationID).Scan(&active)
	if err != nil {
		return response{}, err
	}
	if !active {
		return response{}, bad("Only active organization members can join its groups")
	}
	_, err = q.ent.GroupExclusion.Delete().
		Where(groupexclusion.UserIDEQ(body.UserID), groupexclusion.GroupIDEQ(groupID)).Exec(ctx)
	if err != nil {
		return response{}, err
	}
	err = q.ent.GroupMembership.Create().SetUserID(body.UserID).SetGroupID(groupID).
		SetRole(body.Role).SetSource("MANUAL").Exec(ctx)
	if err != nil {
		return response{}, err
	}
	data, err := groupMember(ctx, q, groupID, body.UserID)
	data.status = http.StatusCreated
	return data, err
}

func (s *server) changeGroupRole(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct{ Role string }
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if !validGroupRole(body.Role) {
		return response{}, invalid("role must be MEMBER or GROUP_ADMIN")
	}
	ctx, groupID, userID := r.Context(), r.PathValue("group_id"), r.PathValue("user_id")
	if err := checkGroup(ctx, q, groupID, p.OrganizationID); err != nil {
		return response{}, err
	}
	changed, err := q.ent.GroupMembership.Update().
		Where(groupmembership.GroupIDEQ(groupID), groupmembership.UserIDEQ(userID)).
		SetRole(body.Role).SetSource("MANUAL").Save(ctx)
	if err != nil {
		return response{}, err
	}
	if changed == 0 {
		return response{}, sql.ErrNoRows
	}
	return groupMember(ctx, q, groupID, userID)
}

func (s *server) removeGroupMember(r *http.Request, q queries, p auth.Principal) (response, error) {
	ctx, groupID, userID := r.Context(), r.PathValue("group_id"), r.PathValue("user_id")
	if err := checkGroup(ctx, q, groupID, p.OrganizationID); err != nil {
		return response{}, err
	}
	removed, err := q.ent.GroupMembership.Delete().
		Where(groupmembership.GroupIDEQ(groupID), groupmembership.UserIDEQ(userID)).Exec(ctx)
	if err != nil {
		return response{}, err
	}
	if removed == 0 {
		return response{}, sql.ErrNoRows
	}
	err = q.ent.GroupExclusion.Create().SetUserID(userID).SetGroupID(groupID).SetExcludedBy(p.UserID).
		OnConflictColumns(groupexclusion.FieldUserID, groupexclusion.FieldGroupID).DoNothing().Exec(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return noContent(), err
}
