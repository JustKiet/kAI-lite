import type { Place } from './data';
import { canManageGroup, type AdminAccess } from './model';

/**
 * Admin's addresses. The organization has seven tabs and a group six: a group's own Groups tab is its Settings'
 * Sub-groups, so it is not repeated.
 *   /admin/org/:tab
 *   /admin/groups/:groupId/:tab
 */
export type Tab = 'members' | 'groups' | 'knowledge' | 'agents' | 'skills' | 'connectors' | 'settings';

export const orgTabs: Tab[] = ['members', 'groups', 'knowledge', 'agents', 'skills', 'connectors', 'settings'];
export const groupTabs: Tab[] = ['members', 'knowledge', 'agents', 'skills', 'connectors', 'settings'];

export const tabsFor = (place: Place) => place.kind === 'org' ? orgTabs : groupTabs;

export const pathFor = (place: Place, tab: Tab = 'members') =>
  place.kind === 'org' ? `/admin/org/${tab}` : `/admin/groups/${encodeURIComponent(place.id)}/${tab}`;

export interface ParsedRoute { place: Place; /** Undefined when the address names no tab, or one this place does not have. */ tab?: Tab }

export function parseRoute(pathname: string): ParsedRoute | undefined {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] !== 'admin') return undefined;
  const decode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
  let place: Place | undefined;
  let tab: string | undefined;
  if (parts[1] === 'org') { place = { kind: 'org' }; tab = parts[2]; }
  else if (parts[1] === 'groups' && parts[2]) { place = { kind: 'group', id: decode(parts[2]) }; tab = parts[3]; }
  if (!place) return undefined;
  return { place, tab: tabsFor(place).find((id) => id === tab) };
}

/** Where /admin opens: the organization for an organization admin, otherwise the first group they administer. */
export function defaultPlace(access: AdminAccess): Place | undefined {
  if (access.orgAdmin) return { kind: 'org' };
  return access.adminGroupIds[0] ? { kind: 'group', id: access.adminGroupIds[0] } : undefined;
}

export const samePlace = (a: Place, b: Place) => a.kind === b.kind && (a.kind === 'org' || (b.kind === 'group' && a.id === b.id));

/** Whether this person has an Admin view of the place. */
export const mayOpen = (access: AdminAccess, place: Place) => place.kind === 'org' ? access.orgAdmin : canManageGroup(access, place.id);

/** Moving to another place keeps the tab when the new place has it: Knowledge stays Knowledge. */
export const carryTab = (place: Place, tab: Tab | undefined): Tab => tab && tabsFor(place).includes(tab) ? tab : 'members';
