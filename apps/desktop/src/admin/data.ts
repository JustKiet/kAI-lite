import { useQueries, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import type { WorkspaceIdentity } from '../platform/session';
import { ApiError, type Client } from '../platform/client';
import type { AdminGroup, GroupMember, Invitation, OrgMember, Organization } from '../platform/admin';
import type { AgentRecord, Connector, Skill } from '../platform/workspace';
import { isProcessing, libraryKey, type DocumentRecord } from '../documents/records';
import { adminAccess, visibleGroups, type AdminAccess } from './model';

/** Everything Admin reads lives under `admin`, so one invalidation refreshes what a change touched. */
export const adminKey = ['admin'] as const;
export const keys = {
  org: [...adminKey, 'org'],
  groups: [...adminKey, 'groups'],
  members: [...adminKey, 'members'],
  groupMembers: (id: string) => [...adminKey, 'group-members', id],
  invitations: [...adminKey, 'invitations'],
};

/** The same keys the Agents, Skills, Connectors and Documents screens use, so a change on either side shows on both. */
export const sharedKeys = {
  agents: ['workspace-agents', 'managed'],
  skills: ['workspace-skills', 'managed'],
  connectors: ['workspace-connectors'],
  documents: libraryKey,
};

/** What a 403 from Identity means: the role this window holds is no longer the role the server sees. */
export const isForbidden = (error: unknown) => error instanceof ApiError && error.status === 403 && error.code !== 'ACCOUNT_DEACTIVATED';

/**
 * What this person may administer, as an object that only changes when it does. The identity object is replaced after
 * every request, so building it from the identity directly would re-run everything that depends on it.
 */
export function useAdminAccess(identity: WorkspaceIdentity): AdminAccess {
  const next = adminAccess(identity);
  const signature = `${next.orgAdmin}|${next.adminGroupIds.join(',')}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => next, [signature]);
}

export interface Directory {
  org?: Organization;
  /** Every group in the organization. Use `groups` for the ones this person has an Admin view of. */
  allGroups: AdminGroup[];
  groups: AdminGroup[];
  /** Active members, and for an organization admin also the removed ones (`status: 'deactivated'`). */
  members: OrgMember[];
  invitations: Invitation[];
  /** Members of each group Admin shows, once loaded. */
  groupMembers: Record<string, GroupMember[] | undefined>;
  /** Groups whose members could not be read. */
  groupMembersFailed: Record<string, boolean>;
  /** True while the first answer for the org, groups or members is on its way. */
  pending: boolean;
  /** The organization, its groups or its members could not be read. */
  failed: boolean;
  forbidden: boolean;
  invitationsFailed: boolean;
  retry: () => void;
}

/**
 * The people side of Admin: the organization, its groups, members and invitations, and each group's members.
 * Member counts and "Groups" per person are built from the per-group lists, because Identity has no count endpoint.
 */
export function useDirectory(client: Client, access: AdminAccess): Directory {
  const org = useQuery({ queryKey: keys.org, queryFn: client.organization });
  const groups = useQuery({ queryKey: keys.groups, queryFn: client.adminGroups });
  const members = useQuery({ queryKey: [...keys.members, access.orgAdmin], queryFn: () => client.orgMembers(access.orgAdmin) });
  const invitations = useQuery({
    queryKey: keys.invitations, queryFn: client.invitations, enabled: access.orgAdmin,
  });
  const shown = useMemo(() => visibleGroups(groups.data ?? [], access), [groups.data, access]);
  const perGroup = useQueries({
    queries: shown.map((group) => ({ queryKey: keys.groupMembers(group.id), queryFn: () => client.adminGroupMembers(group.id) })),
  });

  // One entry per visible group. They are plain values, not memoized: the number of groups changes as they load, and a
  // dependency list may not change length.
  const groupMembers = Object.fromEntries(shown.map((group, index) => [group.id, perGroup[index]?.data]));
  const groupMembersFailed = Object.fromEntries(shown.map((group, index) => [group.id, Boolean(perGroup[index]?.isError)]));

  const core: UseQueryResult[] = [org, groups, members];
  const retry = () => {
    for (const query of [org, groups, members, invitations, ...perGroup]) if (query.isError) void query.refetch();
  };

  return {
    org: org.data,
    allGroups: groups.data ?? [],
    groups: shown,
    members: members.data ?? [],
    invitations: (invitations.data?.invitations ?? []).filter((item) => item.status === 'pending'),
    groupMembers,
    groupMembersFailed,
    pending: core.some((query) => query.isPending),
    failed: core.some((query) => query.isError),
    forbidden: [...core, invitations].some((query) => isForbidden(query.error)),
    invitationsFailed: invitations.isError,
    retry,
  };
}

/** Refreshes everything Admin reads after a change in the directory. */
export function useRefreshDirectory() {
  const cache = useQueryClient();
  return useCallback(() => cache.invalidateQueries({ queryKey: adminKey }), [cache]);
}

export interface Shared {
  agents: AgentRecord[];
  skills: Skill[];
  connectors: Connector[];
  documents: DocumentRecord[];
}

/** The scope a tab shows: the whole organization, or one group. */
export type Place = { kind: 'org' } | { kind: 'group'; id: string };

type Scoped = { visibility: string; group_id?: string | null };

/** Shared items (never personal ones) in a place: everything shared with the organization or a group, or one group's. */
export const inPlace = <T extends Scoped>(items: T[] | undefined, place: Place) =>
  (items ?? []).filter((item) => item.visibility !== 'PERSONAL' && (place.kind === 'org' || (item.visibility === 'GROUP' && item.group_id === place.id)));

/** Documents carry `scope_type` and `scope_id` instead: the organization's own, or a group's. */
export const documentsIn = (items: DocumentRecord[] | undefined, place: Place) =>
  (items ?? []).filter((item) => place.kind === 'org' ? item.scope_type === 'ORG' : item.scope_type === 'GROUP' && item.scope_id === place.id);

/**
 * The shared items an administrator can manage, read through the same endpoints as the Agents, Skills, Connectors and
 * Documents screens. They are read once for the whole of Admin, so the tab counts and the tabs agree.
 */
export function useShared(client: Client) {
  const agents = useQuery({ queryKey: sharedKeys.agents, queryFn: () => client.workspaceAgents(true) });
  const skills = useQuery({ queryKey: sharedKeys.skills, queryFn: () => client.skills(true) });
  const connectors = useQuery({ queryKey: sharedKeys.connectors, queryFn: client.connectors });
  const documents = useQuery({
    queryKey: sharedKeys.documents, queryFn: () => client.documentList() as Promise<DocumentRecord[]>,
    // Documents index in the background: keep looking while any are still being processed.
    refetchInterval: (query) => query.state.data?.some((item) => isProcessing(item.status)) ? 2500 : false,
  });
  return { agents, skills, connectors, documents };
}

export type SharedQueries = ReturnType<typeof useShared>;
