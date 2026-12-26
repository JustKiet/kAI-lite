import { Folder, Globe, Lock, MessageSquare, Users, type LucideIcon } from 'lucide-react';
import type { WorkspaceIdentity } from '../platform/session';
import type { Scope } from '../platform/workspace';
import type { Text } from './text';

/** Where new documents go unless the person picks another place. */
export const personalScope: Scope = { visibility: 'PERSONAL' };

/** "Everyone in Northwind", "Group · Finance", "Only me": where a document is visible, in words. */
export function scopeText(t: Text, identity: WorkspaceIdentity, scope: Pick<Scope, 'visibility' | 'group_id'>) {
  const places = identity.scopes.scopes ?? [];
  if (scope.visibility === 'ORG') {
    return t('doc.scope.org', { name: places.find((place) => place.scope_type === 'ORG')?.label || t('doc.scope.orgFallback') });
  }
  if (scope.visibility === 'GROUP') {
    return t('doc.scope.group', { name: places.find((place) => place.scope_id === scope.group_id)?.label || t('doc.scope.groupFallback') });
  }
  return t('doc.scope.personal');
}

const scopeIcons: Record<string, LucideIcon> = { GROUP: Users, ORG: Globe, CONVERSATION: MessageSquare, PROJECT: Folder };

/** The icon that goes with a scope type; anything unknown reads as private. */
export function scopeIcon(type?: string): LucideIcon {
  return (type && scopeIcons[type]) || Lock;
}

/** The places this person may add documents: themselves, the organisation (admins only) and the groups they manage. */
export function uploadPlaces(t: Text, identity: WorkspaceIdentity): { id: string; label: string; scope: Scope }[] {
  const admin = identity.scopes.org_role === 'ORG_ADMIN';
  const groups = (identity.scopes.scopes ?? []).filter((place) => place.scope_type === 'GROUP' && (admin
    || identity.profile.group_memberships?.some((membership) => membership.group_id === place.scope_id && membership.role === 'GROUP_ADMIN')));
  return [
    { id: 'PERSONAL', label: scopeText(t, identity, { visibility: 'PERSONAL' }), scope: personalScope },
    ...(admin ? [{ id: 'ORG', label: scopeText(t, identity, { visibility: 'ORG' }), scope: { visibility: 'ORG' } satisfies Scope }] : []),
    ...groups.map((place) => ({
      id: place.scope_id,
      label: scopeText(t, identity, { visibility: 'GROUP', group_id: place.scope_id }),
      scope: { visibility: 'GROUP', group_id: place.scope_id } satisfies Scope,
    })),
  ];
}
