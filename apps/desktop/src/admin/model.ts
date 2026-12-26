import type { AdminGroup, GroupMember, Invitation, OrgMember } from '../platform/admin';
import type { WorkspaceIdentity } from '../platform/session';

/**
 * What the signed-in person may administer. Identity enforces every rule itself; this only decides which views to
 * show, from the roles the session synced at sign-in (`/me` and `/me/scopes`).
 */
export interface AdminAccess {
  /** An organization admin sees the whole organization and every group. */
  orgAdmin: boolean;
  /** The groups this person is a group admin of. They manage those and nothing around them. */
  adminGroupIds: string[];
  /** Whether Admin appears at all. Members get no Admin. */
  any: boolean;
}

export function adminAccess(identity: WorkspaceIdentity | undefined): AdminAccess {
  const orgAdmin = identity?.scopes.org_role === 'ORG_ADMIN';
  const adminGroupIds = (identity?.profile.group_memberships ?? [])
    .filter((membership) => membership.role === 'GROUP_ADMIN').map((membership) => membership.group_id);
  return { orgAdmin, adminGroupIds, any: orgAdmin || adminGroupIds.length > 0 };
}

export const canManageGroup = (access: AdminAccess, groupId: string) => access.orgAdmin || access.adminGroupIds.includes(groupId);

/** Groups the person has an Admin view of: all of them for an organization admin, otherwise the ones they administer. */
export const visibleGroups = (groups: AdminGroup[], access: AdminAccess) =>
  access.orgAdmin ? groups : groups.filter((group) => access.adminGroupIds.includes(group.id));

export interface GroupRow { group: AdminGroup; /** 0 for a group, 1 for a sub-group. */ depth: 0 | 1; children: number }

const byName = (a: AdminGroup, b: AdminGroup) => a.name.toLocaleLowerCase().localeCompare(b.name.toLocaleLowerCase()) || a.id.localeCompare(b.id);

/**
 * Groups in the order the boards list them: each group, then its sub-groups beneath it. A sub-group whose parent
 * is not in the list (a group admin sees only their own groups, or the parent was deleted) stands on its own.
 */
export function groupRows(groups: AdminGroup[]): GroupRow[] {
  const ids = new Set(groups.map((group) => group.id));
  const children = new Map<string, AdminGroup[]>();
  const roots: AdminGroup[] = [];
  for (const group of groups) {
    if (group.parent_group_id && ids.has(group.parent_group_id) && group.parent_group_id !== group.id) {
      children.set(group.parent_group_id, [...(children.get(group.parent_group_id) ?? []), group]);
    } else roots.push(group);
  }
  return [...roots].sort(byName).flatMap((root): GroupRow[] => {
    const subs = [...(children.get(root.id) ?? [])].sort(byName);
    return [{ group: root, depth: 0, children: subs.length }, ...subs.map((group): GroupRow => ({ group, depth: 1, children: 0 }))];
  });
}

/** "Finance", or "Finance › Procurement" for a sub-group. */
export function groupPath(groups: AdminGroup[], id: string): string {
  const group = groups.find((item) => item.id === id);
  if (!group) return '';
  const parent = group.parent_group_id ? groups.find((item) => item.id === group.parent_group_id) : undefined;
  return parent ? `${parent.name} › ${group.name}` : group.name;
}

export const subGroupsOf = (groups: AdminGroup[], id: string) => groups.filter((group) => group.parent_group_id === id).sort(byName);

/** A person as the lists name them: the full name, else the sign-in name, else the email. */
export function personName(person: { full_name?: string | null; username?: string | null; email?: string | null; user_id?: string }) {
  return person.full_name?.trim() || person.username?.trim() || person.email?.trim() || person.user_id || '';
}

/** Every group each person belongs to, by user id, in the order the groups are listed. */
export function groupsByPerson(groups: AdminGroup[], membersByGroup: Record<string, GroupMember[] | undefined>) {
  const names = new Map<string, string[]>();
  for (const { group } of groupRows(groups)) {
    for (const member of membersByGroup[group.id] ?? []) names.set(member.user_id, [...(names.get(member.user_id) ?? []), group.name]);
  }
  return names;
}

export const roleLabelId = (role: string) => role === 'ORG_ADMIN' ? 'ad.role.orgAdmin' : role === 'GROUP_ADMIN' ? 'ad.role.groupAdmin' : 'ad.role.member';

/** Who sent an invitation, by the user id Identity records. */
export function inviter(invitation: Pick<Invitation, 'invited_by'>, members: OrgMember[]) {
  const person = members.find((member) => member.user_id === invitation.invited_by);
  return person ? personName(person) : undefined;
}

/** The rows on one page of a table, and the 1-based range they cover. */
export function pageOf<T>(items: T[], page: number, size: number) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * size;
  return { rows: items.slice(start, start + size), page: current, pages, from: items.length ? start + 1 : 0, to: Math.min(items.length, start + size), total: items.length };
}
