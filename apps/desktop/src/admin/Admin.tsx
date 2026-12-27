import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { VStack } from '@astryxdesign/core/Stack';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Users } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import { ListDetail, PageHeader } from '../shell/Page';
import { useText } from '../workspace/text';
import { AdminContext, type AdminContextValue } from './context';
import {
  documentsIn, inPlace, useAdminAccess, useDirectory, useShared, type Place,
} from './data';
import { GroupDialog, type GroupTarget } from './dialogs';
import { ForbiddenBanner, Panel, panelId } from './parts';
import { Pane } from './Pane';
import { defaultPlace, mayOpen, parseRoute, pathFor, tabsFor, type Tab as TabId } from './routes';
import { AgentsTab } from './tabs/AgentsTab';
import { ConnectorsTab } from './tabs/ConnectorsTab';
import { PanelFailed, PanelLoading } from './tabs/frame';
import { GroupMembersTab } from './tabs/GroupMembersTab';
import { GroupsTab } from './tabs/GroupsTab';
import { KnowledgeTab } from './tabs/KnowledgeTab';
import { MembersTab } from './tabs/MembersTab';
import { SettingsTab } from './tabs/SettingsTab';
import { SkillsTab } from './tabs/SkillsTab';

/**
 * Admin (Milestone 5): the organization and its groups for the people who run them. Organization admins see both;
 * group admins see the groups they administer; members do not get Admin at all (the route sends them to Chat).
 *   /admin/org/:tab
 *   /admin/groups/:groupId/:tab
 */
export function Admin({ client, identity }: { client: Client; identity: WorkspaceIdentity }) {
  const t = useText();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const access = useAdminAccess(identity);
  const dir = useDirectory(client, access);
  const shared = useShared(client);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [target, setTarget] = useState<GroupTarget>();
  const route = parseRoute(pathname);

  const onCreated = useCallback((id: string) => {
    setFresh((now) => new Set(now).add(id));
    if (!pathname.endsWith('/groups')) navigate(pathFor({ kind: 'org' }, 'groups'));
  }, [navigate, pathname]);

  if (!access.any) return <Navigate to="/chat" replace />;
  const fallback = defaultPlace(access);
  if (!fallback) return <Navigate to="/chat" replace />;
  if (!route || !mayOpen(access, route.place)) return <Navigate to={pathFor(fallback)} replace />;
  if (!route.tab) return <Navigate to={pathFor(route.place, 'members')} replace />;

  const { place, tab } = route;
  const context: AdminContextValue = {
    client, identity, access, dir, shared, me: identity.profile.id, fresh, openGroup: setTarget,
  };
  const group = place.kind === 'group' ? dir.allGroups.find((item) => item.id === place.id) : undefined;
  const missing = place.kind === 'group' && !dir.pending && !dir.failed && !group;
  const parent = group?.parent_group_id ? dir.allGroups.find((item) => item.id === group.parent_group_id) : undefined;
  const placeKey = place.kind === 'org' ? 'org' : place.id;

  const counts = tabCounts(place, context);
  const header = place.kind === 'org' ? (
    <PageHeader title={dir.org?.name ?? <Skeleton width={160} height={32} />} extra={t('ad.org.tag')} />
  ) : (
    <PageHeader
      crumbs={[
        ...(access.orgAdmin ? [{ label: t('ad.groups'), to: pathFor({ kind: 'org' }, 'groups') }] : []),
        ...(parent && mayOpen(access, { kind: 'group', id: parent.id }) ? [{ label: parent.name, to: pathFor({ kind: 'group', id: parent.id }, tab) }] : []),
      ]}
      title={group?.name ?? (missing ? t('ad.group.missing') : <Skeleton width={160} height={32} />)} extra={group?.description || undefined} />
  );

  // A tab starts fresh, with its own filters, page and drafts, whenever the place or the tab changes.
  const key = `${placeKey}:${tab}`;
  const label = t(`ad.tab.${tab}`);
  let panel: ReactNode;
  if (dir.pending) {
    panel = <Panel key={key} label={label}><PanelLoading /></Panel>;
  } else if (dir.failed && !dir.forbidden) {
    panel = <Panel key={key} label={label}><PanelFailed retry={dir.retry} /></Panel>;
  } else if (tab === 'settings') {
    // Settings has its own bar under the form while there are unsaved changes, so it builds its own panel.
    panel = <SettingsTab key={key} place={place} />;
  } else {
    panel = (
      <Panel key={key} label={label}>
        <VStack gap={6}>
          {dir.forbidden && <ForbiddenBanner />}
          <Content place={place} tab={tab} />
        </VStack>
      </Panel>
    );
  }

  const body = missing ? (
    <LayoutContent padding={6}>
      <Center minHeight="100%">
        <VStack role="status">
          <EmptyState headingLevel={2} icon={<Icon icon={Users} size="lg" />} title={t('ad.group.missing')} description={t('ad.group.missingText')}
            actions={<Button label={t('ad.group.back')} variant="secondary" href={pathFor(fallback)} />} />
        </VStack>
      </Center>
    </LayoutContent>
  ) : (
    <Layout
      header={(
        <LayoutHeader hasDivider padding={3} paddingBlockEnd={0}>
          <TabList role="tablist" aria-label={t('ad.tabs')} value={tab} onChange={(next) => navigate(pathFor(place, next as TabId))}>
            {tabsFor(place).map((id) => (
              <Tab key={id} value={id} label={t(`ad.tab.${id}`)} panelId={panelId}
                endContent={counts[id] != null ? <Badge label={counts[id]} /> : undefined} />
            ))}
          </TabList>
        </LayoutHeader>
      )}
      content={panel}
    />
  );

  return (
    <AdminContext.Provider value={context}>
      <ListDetail list={<Pane place={place} tab={tab} />} listLabel={t('ad.pane')} saveId="admin" narrow detail={placeKey}>
        <Layout height="fill" header={header} content={body} />
      </ListDetail>
      <GroupDialog target={target} onClose={() => setTarget(undefined)} onDone={(created) => { if (target?.kind !== 'rename') onCreated(created.id); }} />
    </AdminContext.Provider>
  );
}

/** The counts after each tab's name, once what they count has loaded. */
function tabCounts(place: Place, { dir, shared }: AdminContextValue): Partial<Record<TabId, number>> {
  const items = <T extends { visibility: string; group_id?: string | null }>(list?: T[]) => list ? inPlace(list, place).length : undefined;
  const members = place.kind === 'org' ? (dir.members.length ? dir.members.filter((member) => member.status === 'active').length : undefined)
    : dir.groupMembers[place.id]?.length;
  const documents = shared.documents.data ? documentsIn(shared.documents.data, place).length : undefined;
  const connectors = shared.connectors.data ? inPlace(shared.connectors.data.filter((connector) => !connector.is_builtin), place).length : undefined;
  const result: Partial<Record<TabId, number | undefined>> = {
    members, knowledge: documents, agents: items(shared.agents.data), skills: items(shared.skills.data), connectors,
    ...(place.kind === 'org' ? { groups: dir.allGroups.length || undefined } : {}),
  };
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value != null)) as Partial<Record<TabId, number>>;
}

function Content({ place, tab }: { place: Place; tab: TabId }) {
  switch (tab) {
    case 'members': return place.kind === 'org' ? <MembersTab /> : <GroupMembersTab groupId={place.id} />;
    case 'groups': return <GroupsTab />;
    case 'knowledge': return <KnowledgeTab place={place} />;
    case 'agents': return <AgentsTab place={place} />;
    case 'skills': return <SkillsTab place={place} />;
    case 'connectors': return <ConnectorsTab place={place} />;
    case 'settings': return null;
  }
}
