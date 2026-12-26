/**
 * svc-identity REST for workspace administration: the organization, its groups, members and invitations.
 * The shapes mirror services/svc-identity/internal/identity (org.go, invitations.go). Identity answers errors as
 * `{ detail: string | { code, message } }`, and enforces the roles itself: the renderer only decides what to show.
 */
import { sessionAccess, type Access } from './session';

export type OrgRole = 'MEMBER' | 'ORG_ADMIN';
export type GroupRole = 'MEMBER' | 'GROUP_ADMIN';

/** `GET /org`. `slug` is fixed when the organization is created. */
export interface Organization { id: string; name: string; slug: string }

/** `GET /org/groups`. Groups nest one level: a group with a `parent_group_id` is a sub-group. */
export interface AdminGroup {
  id: string;
  organization_id: string;
  parent_group_id: string | null;
  name: string;
  description: string | null;
  created_by: string | null;
}

interface Person {
  user_id: string;
  username: string | null;
  email: string | null;
  full_name: string | null;
}

/** `GET /org/members`. A removed person stays listed (with `?include_deactivated=true`) so they can be reactivated. */
export interface OrgMember extends Person {
  role: OrgRole;
  status: 'active' | 'deactivated';
  deactivated_at: string | null;
}

/**
 * `GET /org/groups/{id}/members`. `source` says who put the person there: `IDP` is derived from the sign-in
 * provider's groups and `MANUAL` was set by an administrator, which a later sign-in sync leaves alone.
 */
export interface GroupMember extends Person {
  role: GroupRole;
  source: 'IDP' | 'MANUAL';
}

export interface Invitation {
  id: string;
  email: string;
  role: OrgRole;
  group_ids: string[];
  status: 'pending' | 'accepted' | 'revoked';
  /** The inviting person's user id. */
  invited_by: string | null;
  /** True when an Authelia account already exists for the invited email. */
  account_created: boolean;
  created_at: string;
  accepted_at: string | null;
}

export interface InvitationList {
  invitations: Invitation[];
  /** Always false: the operator provisions sign-in accounts in Authelia. */
  account_creation: boolean;
}

export interface InvitationInput { email: string; role: OrgRole; group_ids: string[] }

export interface GroupInput { name: string; description?: string; parent_group_id?: string }

type Request = (service: 'identity', path: string, init?: RequestInit) => Promise<Response>;
const segment = encodeURIComponent;
const group = (id: string) => `/org/groups/${segment(id)}`;
const member = (id: string) => `/org/members/${segment(id)}`;

/**
 * `onAccess` and `onAccessError` are the client's own: after a role change the native session still holds the roles it
 * synced at sign-in, so `refreshAccess` asks it to refresh the token and sync again, then hands the result to the app.
 */
export function adminApi(request: Request, onAccess: (access: Access) => void, onAccessError: (error: unknown) => void) {
  const identity = (path: string, init?: RequestInit) => request('identity', path, init);
  return {
    organization: () => identity('/org').then(json<Organization>),
    renameOrganization: (name: string) => identity('/org', body('PATCH', { name })).then(json<Organization>),

    adminGroups: () => identity('/org/groups').then(json<{ groups: AdminGroup[] }>).then(({ groups }) => groups),
    createGroup: (input: GroupInput) => identity('/org/groups', body('POST', input)).then(json<AdminGroup>),
    updateGroup: (id: string, changes: { name?: string; description?: string }) =>
      identity(group(id), body('PATCH', changes)).then(json<AdminGroup>),
    deleteGroup: (id: string) => identity(group(id), { method: 'DELETE' }).then(discard),

    /** Anyone in the organization may list the active members. Removed people need an organization admin. */
    orgMembers: (includeDeactivated = false) =>
      identity(`/org/members${includeDeactivated ? '?include_deactivated=true' : ''}`)
        .then(json<{ members: OrgMember[] }>).then(({ members }) => members),
    changeOrgRole: (id: string, role: OrgRole) => identity(member(id), body('PATCH', { role })).then(json<OrgMember>),
    removeOrgMember: (id: string) => identity(member(id), { method: 'DELETE' }).then(json<OrgMember>),
    reactivateOrgMember: (id: string) => identity(`${member(id)}/reactivate`, { method: 'POST' }).then(json<OrgMember>),

    adminGroupMembers: (id: string) => identity(`${group(id)}/members`).then(json<{ members: GroupMember[] }>).then(({ members }) => members),
    addGroupMember: (id: string, userId: string, role: GroupRole) =>
      identity(`${group(id)}/members`, body('POST', { user_id: userId, role })).then(json<GroupMember>),
    changeGroupRole: (id: string, userId: string, role: GroupRole) =>
      identity(`${group(id)}/members/${segment(userId)}`, body('PATCH', { role })).then(json<GroupMember>),
    /** Removing someone is remembered: the next sign-in sync does not put them back. */
    removeGroupMember: (id: string, userId: string) =>
      identity(`${group(id)}/members/${segment(userId)}`, { method: 'DELETE' }).then(discard),

    invitations: () => identity('/org/invitations').then(json<InvitationList>),
    /** Send without `create_account`: Identity refuses it, since sign-in accounts are added in Authelia. */
    invite: (input: InvitationInput) => identity('/org/invitations', body('POST', input)).then(json<Invitation>),
    revokeInvitation: (id: string) => identity(`/org/invitations/${segment(id)}`, { method: 'DELETE' }).then(discard),

    /** Re-reads the person's roles through the native session; the app's identity follows. */
    refreshAccess: async () => {
      try {
        const access = await sessionAccess(true);
        if (access) onAccess(access);
        return access;
      } catch (error) {
        onAccessError(error);
        throw error;
      }
    },
  };
}

function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } };
}
function json<T>(response: Response): Promise<T> { return response.json(); }
async function discard(response: Response) { await response.body?.cancel(); }
