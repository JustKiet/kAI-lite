import { describe, expect, it } from 'vitest';
import type { AdminGroup, GroupMember, OrgMember } from '../platform/admin';
import type { WorkspaceIdentity } from '../platform/session';
import { adminAccess, canManageGroup, groupPath, groupRows, groupsByPerson, pageOf, personName, visibleGroups } from './model';

const identity = (orgRole: string, memberships: { group_id: string; role: string }[] = []): WorkspaceIdentity => ({
  profile: { id: 'me', full_name: 'Me', username: 'me', group_memberships: memberships },
  scopes: { org_role: orgRole, group_ids: memberships.map((membership) => membership.group_id) },
});

const group = (id: string, name: string, parent: string | null = null): AdminGroup => ({
  id, name, parent_group_id: parent, organization_id: 'org', description: null, created_by: null,
});

const member = (id: string, role: OrgMember['role'] = 'MEMBER', status: OrgMember['status'] = 'active'): OrgMember => ({
  user_id: id, username: id, email: `${id}@example.test`, full_name: null, role, status, deactivated_at: null,
});

describe('adminAccess', () => {
  it('gives organization admins every group', () => {
    const access = adminAccess(identity('ORG_ADMIN'));
    expect(access).toEqual({ orgAdmin: true, adminGroupIds: [], any: true });
    expect(canManageGroup(access, 'anything')).toBe(true);
  });

  it('gives group admins only the groups they administer', () => {
    const access = adminAccess(identity('MEMBER', [{ group_id: 'a', role: 'GROUP_ADMIN' }, { group_id: 'b', role: 'MEMBER' }]));
    expect(access).toEqual({ orgAdmin: false, adminGroupIds: ['a'], any: true });
    expect(canManageGroup(access, 'a')).toBe(true);
    expect(canManageGroup(access, 'b')).toBe(false);
    expect(visibleGroups([group('a', 'A'), group('b', 'B')], access).map((item) => item.id)).toEqual(['a']);
  });

  it('gives members no Admin', () => {
    expect(adminAccess(identity('MEMBER', [{ group_id: 'b', role: 'MEMBER' }])).any).toBe(false);
    expect(adminAccess(undefined).any).toBe(false);
  });
});

describe('groupRows', () => {
  it('lists each group with its sub-groups beneath, sorted by name', () => {
    const rows = groupRows([group('p', 'Procurement', 'f'), group('o', 'operations'), group('f', 'Finance'), group('d', 'Data', 'e'), group('e', 'Engineering')]);
    expect(rows.map((row) => [row.group.name, row.depth, row.children])).toEqual([
      ['Engineering', 0, 1], ['Data', 1, 0], ['Finance', 0, 1], ['Procurement', 1, 0], ['operations', 0, 0],
    ]);
  });

  it('stands a sub-group on its own when its parent is not listed', () => {
    expect(groupRows([group('p', 'Procurement', 'missing')]).map((row) => row.depth)).toEqual([0]);
  });

  it('writes the path of a sub-group', () => {
    const groups = [group('f', 'Finance'), group('p', 'Procurement', 'f')];
    expect(groupPath(groups, 'p')).toBe('Finance › Procurement');
    expect(groupPath(groups, 'f')).toBe('Finance');
    expect(groupPath(groups, 'nope')).toBe('');
  });
});

describe('people', () => {
  it('names a person by full name, then sign-in name, then email', () => {
    expect(personName({ full_name: ' An Tran ', username: 'an', email: 'an@x.test' })).toBe('An Tran');
    expect(personName({ full_name: null, username: 'an', email: 'an@x.test' })).toBe('an');
    expect(personName({ full_name: '', username: null, email: 'an@x.test' })).toBe('an@x.test');
  });

  it('collects the groups of each person in list order', () => {
    const groups = [group('f', 'Finance'), group('p', 'Procurement', 'f'), group('o', 'Operations')];
    const members = (ids: string[]): GroupMember[] => ids.map((id) => ({ ...member(id), role: 'MEMBER', source: 'MANUAL' }));
    const names = groupsByPerson(groups, { f: members(['a', 'b']), p: members(['a']), o: members(['b']) });
    expect(names.get('a')).toEqual(['Finance', 'Procurement']);
    expect(names.get('b')).toEqual(['Finance', 'Operations']);
    expect(names.get('c')).toBeUndefined();
  });
});

describe('pageOf', () => {
  const items = Array.from({ length: 23 }, (_, index) => index);
  it('slices a page and says which rows it covers', () => {
    expect(pageOf(items, 1, 10)).toMatchObject({ from: 1, to: 10, total: 23, pages: 3, page: 1 });
    expect(pageOf(items, 3, 10)).toMatchObject({ rows: [20, 21, 22], from: 21, to: 23, page: 3 });
  });

  it('stays inside the pages when the list shrinks', () => {
    expect(pageOf(items.slice(0, 5), 4, 10)).toMatchObject({ page: 1, from: 1, to: 5 });
    expect(pageOf([], 1, 10)).toMatchObject({ rows: [], from: 0, to: 0, pages: 1 });
  });
});
