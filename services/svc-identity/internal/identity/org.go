package identity

import (
	"context"
	"net/http"
	"strconv"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
)

func (s *server) organization(r *http.Request, q queries, p auth.Principal) (response, error) {
	org, err := rowJSON(r.Context(), q, "SELECT jsonb_build_object('id',id,'name',name,'slug',slug) FROM organizations WHERE id=$1", p.OrganizationID)
	return ok(org), err
}

func (s *server) renameOrg(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct{ Name string }
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if !validName(body.Name) {
		return response{}, invalid("name must contain 1 to 255 characters")
	}
	org, err := rowJSON(r.Context(), q, `UPDATE organizations SET name=$2 WHERE id=$1
		RETURNING jsonb_build_object('id',id,'name',name,'slug',slug)`, p.OrganizationID, body.Name)
	return ok(org), err
}

const groupJSON = "jsonb_build_object('id',id,'organization_id',organization_id,'parent_group_id',parent_group_id," +
	"'name',name,'description',description,'created_by',created_by)"

func (s *server) groups(r *http.Request, q queries, p auth.Principal) (response, error) {
	data, err := listJSON(r.Context(), q, "SELECT "+groupJSON+
		" FROM groups WHERE organization_id=$1 ORDER BY lower(name),id", p.OrganizationID)
	return ok(object{"groups": data}), err
}

func checkGroup(ctx context.Context, q queries, groupID string, orgID *string) error {
	var found string
	return q.QueryRowContext(ctx, "SELECT id FROM groups WHERE id=$1 AND organization_id=$2", groupID, orgID).Scan(&found)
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
	group, err := rowJSON(ctx, q, `INSERT INTO groups (id,organization_id,parent_group_id,name,description,created_by)
		VALUES ($1,$2,$3,$4,$5,$6) RETURNING `+groupJSON, newID(), p.OrganizationID,
		body.ParentGroupID, body.Name, body.Description, p.UserID)
	return created(group), err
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
	group, err := rowJSON(r.Context(), q, `UPDATE groups SET name=COALESCE($3,name),description=COALESCE($4,description)
		WHERE id=$1 AND organization_id=$2 RETURNING `+groupJSON, r.PathValue("group_id"), p.OrganizationID,
		body.Name, body.Description)
	return ok(group), err
}

func (s *server) deleteGroup(r *http.Request, q queries, p auth.Principal) (response, error) {
	return noContent(), requiredRow(r.Context(), q, "DELETE FROM groups WHERE id=$1 AND organization_id=$2",
		r.PathValue("group_id"), p.OrganizationID)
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
	var active bool
	err := q.QueryRowContext(ctx, "SELECT status='active' FROM org_memberships WHERE user_id=$1 AND organization_id=$2",
		id, p.OrganizationID).Scan(&active)
	if err != nil {
		return response{}, err
	}
	if !active {
		return response{}, bad("Reactivate this account before changing its role")
	}
	if body.Role == auth.Member {
		if err := activeAdminGuard(ctx, q, p.OrganizationID, id, "demote"); err != nil {
			return response{}, err
		}
	}
	if _, err := q.ExecContext(ctx, "UPDATE org_memberships SET role=$2,source='MANUAL' WHERE user_id=$1", id, body.Role); err != nil {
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
		if active {
			_, err = tx.ExecContext(ctx, `UPDATE org_memberships SET status='active',deactivated_at=NULL,deactivated_by=NULL
				WHERE user_id=$1 AND status='deactivated'`, id)
		} else {
			err = activeAdminGuard(ctx, tx, p.OrganizationID, id, "remove")
			if err == nil {
				_, err = tx.ExecContext(ctx, `UPDATE org_memberships SET status='deactivated',deactivated_at=now(),deactivated_by=$2
					WHERE user_id=$1 AND status='active'`, id, p.UserID)
			}
			if err == nil {
				_, err = tx.ExecContext(ctx, "DELETE FROM group_memberships WHERE user_id=$1", id)
			}
		}
		if err != nil {
			return response{}, err
		}
		result, err := orgMember(ctx, tx, p.OrganizationID, id)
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
	if _, err := q.ExecContext(ctx, "DELETE FROM group_exclusions WHERE user_id=$1 AND group_id=$2", body.UserID, groupID); err != nil {
		return response{}, err
	}
	_, err = q.ExecContext(ctx, "INSERT INTO group_memberships (user_id,group_id,role,source) VALUES ($1,$2,$3,'MANUAL')",
		body.UserID, groupID, body.Role)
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
	err := requiredRow(ctx, q, "UPDATE group_memberships SET role=$3,source='MANUAL' WHERE group_id=$1 AND user_id=$2",
		groupID, userID, body.Role)
	if err != nil {
		return response{}, err
	}
	return groupMember(ctx, q, groupID, userID)
}

func (s *server) removeGroupMember(r *http.Request, q queries, p auth.Principal) (response, error) {
	ctx, groupID, userID := r.Context(), r.PathValue("group_id"), r.PathValue("user_id")
	if err := checkGroup(ctx, q, groupID, p.OrganizationID); err != nil {
		return response{}, err
	}
	if err := requiredRow(ctx, q, "DELETE FROM group_memberships WHERE group_id=$1 AND user_id=$2", groupID, userID); err != nil {
		return response{}, err
	}
	_, err := q.ExecContext(ctx, `INSERT INTO group_exclusions (user_id,group_id,excluded_by) VALUES ($1,$2,$3)
		ON CONFLICT DO NOTHING`, userID, groupID, p.UserID)
	return noContent(), err
}
