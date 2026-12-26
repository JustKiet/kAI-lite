import { describe, expect, it } from 'vitest';
import type { AdminAccess } from './model';
import { carryTab, defaultPlace, mayOpen, parseRoute, pathFor } from './routes';

const orgAdmin: AdminAccess = { orgAdmin: true, adminGroupIds: [], any: true };
const groupAdmin: AdminAccess = { orgAdmin: false, adminGroupIds: ['g1', 'g2'], any: true };

describe('parseRoute', () => {
  it('reads the organization and a group with their tabs', () => {
    expect(parseRoute('/admin/org/agents')).toEqual({ place: { kind: 'org' }, tab: 'agents' });
    expect(parseRoute('/admin/groups/g%201/skills')).toEqual({ place: { kind: 'group', id: 'g 1' }, tab: 'skills' });
  });

  it('leaves the tab out when the place does not have it', () => {
    expect(parseRoute('/admin/org')?.tab).toBeUndefined();
    // A group has no Groups tab of its own.
    expect(parseRoute('/admin/groups/g1/groups')?.tab).toBeUndefined();
    expect(parseRoute('/admin/org/nope')?.tab).toBeUndefined();
  });

  it('ignores addresses that are not Admin', () => {
    expect(parseRoute('/agents/org')).toBeUndefined();
    expect(parseRoute('/admin')).toBeUndefined();
    expect(parseRoute('/admin/groups')).toBeUndefined();
  });

  it('round-trips through pathFor', () => {
    const place = { kind: 'group', id: 'a/b' } as const;
    expect(parseRoute(pathFor(place, 'connectors'))).toEqual({ place, tab: 'connectors' });
  });
});

describe('where Admin opens', () => {
  it('opens the organization for an organization admin', () => {
    expect(defaultPlace(orgAdmin)).toEqual({ kind: 'org' });
  });

  it('opens the first group a group admin administers, and nothing for a member', () => {
    expect(defaultPlace(groupAdmin)).toEqual({ kind: 'group', id: 'g1' });
    expect(defaultPlace({ orgAdmin: false, adminGroupIds: [], any: false })).toBeUndefined();
  });

  it('lets a group admin open their groups and nothing above them', () => {
    expect(mayOpen(groupAdmin, { kind: 'group', id: 'g2' })).toBe(true);
    expect(mayOpen(groupAdmin, { kind: 'group', id: 'other' })).toBe(false);
    expect(mayOpen(groupAdmin, { kind: 'org' })).toBe(false);
    expect(mayOpen(orgAdmin, { kind: 'group', id: 'any' })).toBe(true);
  });
});

describe('carryTab', () => {
  it('keeps the tab when the next place has it', () => {
    expect(carryTab({ kind: 'group', id: 'g' }, 'knowledge')).toBe('knowledge');
  });

  it('falls back to Members when it does not', () => {
    expect(carryTab({ kind: 'group', id: 'g' }, 'groups')).toBe('members');
    expect(carryTab({ kind: 'org' }, undefined)).toBe('members');
  });
});
