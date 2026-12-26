import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { useContainerReveal } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { NavIcon } from '@astryxdesign/core/NavIcon';
import { NavHeadingMenu, NavHeadingMenuItem } from '@astryxdesign/core/NavMenu';
import {
  SideNav, SideNavCollapseButton, SideNavHeading, SideNavItem, SideNavSection, useSideNavCollapse,
} from '@astryxdesign/core/SideNav';
import { HStack, Stack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useQuery } from '@tanstack/react-query';
import {
  Bot, CalendarDays, FileText, Folder, Keyboard, LogOut, MessageSquare, Pencil, Plug, Plus, Search, Settings, Shield,
  Sparkle, Sparkles, type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import { useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { conversationsKey, isRunning, projectsKey, type ChatRuns } from '../chat/runs';
import type { Client, Conversation, Project } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import type { Management } from './HistoryDialogs';
import { usePreferences } from './preferences';
import { leaveHeld, useShell } from './store';

export interface Section { id: string; path: string; label: string; icon: LucideIcon }

export const sectionIcons = {
  chat: MessageSquare,
  agents: Bot,
  skills: Sparkle,
  connectors: Plug,
  documents: FileText,
  calendar: CalendarDays,
  admin: Shield,
} as const;

export type SectionId = keyof typeof sectionIcons;
/** Admin is last: it is listed only for organization and group admins, and the sidebar draws it in the footer. */
export const sectionOrder: SectionId[] = ['chat', 'agents', 'skills', 'connectors', 'documents', 'calendar', 'admin'];
export const sectionPath = (id: SectionId) => (id === 'chat' ? '/chat' : `/${id}`);

export function useSections(available: SectionId[]) {
  const intl = useIntl();
  return sectionOrder.filter((id) => available.includes(id)).map((id): Section => ({
    id, path: sectionPath(id), icon: sectionIcons[id], label: intl.formatMessage({ id: `nav.${id}` }),
  }));
}

const dayMs = 86_400_000;

/** Today, Yesterday, Previous 7 days, Previous 30 days, then month names. */
export function groupByDate(threads: Conversation[], locale: string, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' });
  const groups = new Map<string, Conversation[]>();
  for (const thread of threads) {
    const stamp = Date.parse(thread.updated_at ?? thread.created_at ?? '');
    let key: string;
    if (Number.isNaN(stamp) || stamp >= start) key = 'today';
    else if (stamp >= start - dayMs) key = 'yesterday';
    else if (stamp >= start - 7 * dayMs) key = 'week';
    else if (stamp >= start - 30 * dayMs) key = 'month';
    else key = `m:${month.format(stamp)}`;
    groups.set(key, [...(groups.get(key) ?? []), thread]);
  }
  return [...groups.entries()];
}

interface SidebarProps {
  client: Client;
  runs: ChatRuns;
  identity: WorkspaceIdentity;
  sections: Section[];
  logOut: () => void;
  /** Opens the rename, move and delete dialogs, which the frame mounts (HistoryDialogs). */
  onManage: (action: Management) => void;
}

type T = (id: string, values?: Record<string, string | number>) => string;

/** One conversation: a link row with its replying marker, and a menu that appears on hover and on focus. */
function ChatRow({ thread, isCurrent, busy, t, onManage }: {
  thread: Conversation; isCurrent: boolean; busy: boolean; t: T; onManage: SidebarProps['onManage'];
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { getContainerProps, getContentRevealProps } = useContainerReveal();
  const title = thread.title || t('newChat');
  return (
    <Stack {...getContainerProps({ forceState: menuOpen ? 'active' : undefined })}>
      <SideNavItem
        label={title}
        href={`/chat/${encodeURIComponent(thread.id)}`}
        isSelected={isCurrent}
        endContent={busy ? <StatusDot variant="accent" isPulsing label={t('replying')} /> : undefined}
        actions={(
          <HStack {...getContentRevealProps()}>
            <MoreMenu
              size="sm"
              label={t('itemActions', { name: title })}
              onOpenChange={setMenuOpen}
              items={[
                { label: t('renameChat'), icon: Pencil, onClick: () => onManage({ action: 'renameChat', thread }) },
                { label: t('moveChat'), icon: Folder, onClick: () => onManage({ action: 'moveChat', thread }) },
                { type: 'divider' },
                { label: t('deleteChatAction'), variant: 'destructive', onClick: () => onManage({ action: 'deleteChat', thread }) },
              ]}
            />
          </HStack>
        )}
      />
    </Stack>
  );
}

/** A project: a folder row that opens to its conversations, with its own menu. */
function ProjectRow({ project, chats, current, busy, t, onManage }: {
  project: Project; chats: Conversation[]; current: string | undefined; busy: (thread: Conversation) => boolean; t: T;
  onManage: SidebarProps['onManage'];
}) {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState<boolean>();
  const { getContainerProps, getContentRevealProps } = useContainerReveal();
  const open = expanded ?? chats.some((thread) => thread.id === current);
  return (
    <Stack {...getContainerProps({ forceState: menuOpen ? 'active' : undefined })}>
      <SideNavItem
        label={project.name}
        icon={Folder}
        collapsible={{ isCollapsed: !open, onCollapsedChange: (collapsed) => setExpanded(!collapsed) }}
        actions={(
          <HStack {...getContentRevealProps()}>
            <MoreMenu
              size="sm"
              label={t('itemActions', { name: project.name })}
              onOpenChange={setMenuOpen}
              items={[
                {
                  label: t('newChatInProject'), icon: Plus, onClick: () => {
                    const fresh = `/chat?project=${encodeURIComponent(project.id)}`;
                    if (!leaveHeld(fresh)) navigate(fresh);
                  },
                },
                { label: t('renameProject'), icon: Pencil, onClick: () => onManage({ action: 'renameProject', project }) },
                { type: 'divider' },
                { label: t('deleteProjectAction'), variant: 'destructive', onClick: () => onManage({ action: 'deleteProject', project }) },
              ]}
            />
          </HStack>
        )}>
        {chats.length ? (
          <VStack gap={1}>
            {chats.map((thread) => (
              <ChatRow key={thread.id} thread={thread} isCurrent={current === thread.id} busy={busy(thread)} t={t} onManage={onManage} />
            ))}
          </VStack>
        ) : <Text type="supporting" color="secondary">{t('projectEmpty')}</Text>}
      </SideNavItem>
    </Stack>
  );
}

/** Projects and the dated history. The rail shows none of it: it keeps the sections and the account. */
function History({ client, runs, t, onManage }: Pick<SidebarProps, 'client' | 'runs' | 'onManage'> & { t: T }) {
  const intl = useIntl();
  const { pathname } = useLocation();
  const { isCollapsed } = useSideNavCollapse();
  const history = useQuery({ queryKey: conversationsKey, queryFn: client.conversations });
  const projects = useQuery({ queryKey: projectsKey, queryFn: client.projects });
  const live = useStore(runs.store);
  const current = pathname.startsWith('/chat/') ? decodeURIComponent(pathname.slice(6)) : undefined;
  const threads = history.data ?? [];
  const projectList = projects.data ?? [];
  const projectIds = new Set(projectList.map((project) => project.id));
  const loose = threads.filter((thread) => !thread.project_id || !projectIds.has(thread.project_id));
  const busy = (thread: Conversation) => Boolean(thread.active_run) || isRunning(live[thread.id]);
  const groupLabel = (key: string) => (key.startsWith('m:') ? key.slice(2) : t(`history.${key}`));
  if (isCollapsed) return null;

  return (
    <>
      <Divider />
      <SideNavSection
        title={t('projects')}
        endContent={(
          <IconButton
            label={t('newProject')}
            tooltip={t('newProject')}
            icon={<Icon icon={Plus} size="sm" />}
            variant="ghost"
            size="sm"
            onClick={() => onManage({ action: 'newProject' })}
          />
        )}>
        {projectList.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            chats={threads.filter((thread) => thread.project_id === project.id)}
            current={current}
            busy={busy}
            t={t}
            onManage={onManage}
          />
        ))}
      </SideNavSection>
      {history.isError && (
        <HStack role="alert" gap={2} vAlign="center" padding={2}>
          <StackItem size="fill"><Text type="supporting" color="secondary">{t('loadChats')}</Text></StackItem>
          <Button label={t('retry')} size="sm" variant="ghost" onClick={() => void history.refetch()} />
        </HStack>
      )}
      {groupByDate(loose, intl.locale).map(([key, items]) => (
        <SideNavSection key={key} title={groupLabel(key)}>
          {items.map((thread) => (
            <ChatRow key={thread.id} thread={thread} isCurrent={current === thread.id} busy={busy(thread)} t={t} onManage={onManage} />
          ))}
        </SideNavSection>
      ))}
      {history.isSuccess && threads.length === 0 && (
        <VStack padding={2}><Text type="supporting" color="secondary">{t('noChats')}</Text></VStack>
      )}
    </>
  );
}

/** The account: who is signed in, and the menu for Settings, the shortcuts and Sign out. The rail keeps the avatar and the menu. */
function Account({ identity, menu, t }: { identity: WorkspaceIdentity; menu: DropdownMenuOption[]; t: T }) {
  const { isCollapsed } = useSideNavCollapse();
  const name = identity.profile.full_name?.trim() || identity.profile.username;
  const org = identity.scopes.scopes?.find((scope) => scope.scope_type === 'ORG')?.label || 'kAI';
  const role = t(identity.scopes.org_role === 'ORG_ADMIN' ? 'role.admin' : 'role.member');
  const settings = (
    <DropdownMenu
      items={menu}
      placement={isCollapsed ? 'end' : 'above'}
      alignment="end"
      renderTrigger={(trigger) => (
        <IconButton
          {...trigger}
          label={t('settings')}
          tooltip={t('settings')}
          icon={<Icon icon={Settings} size="sm" />}
          variant="ghost"
          size="sm"
        />
      )}
    />
  );
  if (isCollapsed) {
    return (
      <VStack gap={1} hAlign="center" paddingBlock={1}>
        <Avatar name={name} size="sm" />
        {settings}
      </VStack>
    );
  }
  return (
    <HStack gap={2} vAlign="center" paddingInline={2} paddingBlock={1}>
      <Avatar name={name} size="sm" tooltip={false} />
      <StackItem size="fill">
        <VStack gap={0}>
          <Text weight="medium" maxLines={1}>{name}</Text>
          <Text type="supporting" color="secondary" maxLines={1}>{`${org} · ${role}`}</Text>
        </VStack>
      </StackItem>
      {settings}
    </HStack>
  );
}

/**
 * The primary navigation, on Astryx's SideNav. The frame (AppShell.tsx) owns its collapsed state, the preference this
 * device keeps; Astryx shows it as an icon rail, and as a drawer on a narrow window.
 */
export function Sidebar({ client, runs, identity, sections, logOut, onManage }: SidebarProps) {
  const intl = useIntl();
  const t: T = (id, values) => intl.formatMessage({ id }, values);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const setPaletteOpen = useShell((state) => state.setPaletteOpen);
  const setShortcutsOpen = useShell((state) => state.setShortcutsOpen);
  const open = usePreferences((state) => state.sidebarOpen);
  const setOpen = usePreferences((state) => state.setSidebarOpen);

  const org = identity.scopes.scopes?.find((scope) => scope.scope_type === 'ORG')?.label || 'kAI';
  const activeSection = sections.find((section) => pathname === section.path || pathname.startsWith(`${section.path}/`))?.id;
  const admin = sections.find((section) => section.id === 'admin');

  const toSettings = () => { if (!leaveHeld('/settings')) navigate('/settings'); };
  /** The workspace menu and the account menu offer the same things: Settings (which holds the theme), shortcuts, sign out. */
  const accountMenu: DropdownMenuOption[] = [
    { label: t('settings'), icon: Settings, endContent: <Kbd keys="mod+," />, onClick: toSettings },
    { label: t('keyboardShortcuts'), icon: Keyboard, endContent: <Kbd keys="?" />, onClick: () => setShortcutsOpen(true) },
    { type: 'divider' },
    { label: t('signOut'), icon: LogOut, onClick: logOut },
  ];

  return (
    <SideNav
      aria-label={t('primaryNavigation')}
      collapsible={{ isCollapsed: !open, onCollapsedChange: (collapsed) => setOpen(!collapsed), hasButton: false }}
      resizable={{ defaultWidth: 288, minWidth: 240, maxWidth: 400, autoSaveId: 'kai.sidebar' }}
      header={(
        <SideNavHeading
          heading={org}
          icon={<NavIcon icon={<Icon icon={Sparkles} size="sm" />} />}
          menu={(
            <NavHeadingMenu>
              <NavHeadingMenuItem label={t('settings')} icon={Settings} onClick={toSettings} />
              <NavHeadingMenuItem label={t('keyboardShortcuts')} icon={Keyboard} onClick={() => setShortcutsOpen(true)} />
              <NavHeadingMenuItem label={t('signOut')} icon={LogOut} onClick={logOut} />
            </NavHeadingMenu>
          )}
        />
      )}
      footerIcons={<SideNavCollapseButton label={open ? t('collapseSidebar') : t('showSidebar')} size="sm" />}
      footer={(
        <SideNavSection title={t('settings')} isHeaderHidden>
          {admin && (
            <SideNavItem label={admin.label} href={admin.path} icon={admin.icon} isSelected={activeSection === 'admin'} />
          )}
          <Account identity={identity} menu={accountMenu} t={t} />
        </SideNavSection>
      )}>
      <SideNavSection title={t('sections')} isHeaderHidden>
        <SideNavItem
          label={t('newChat')}
          icon={Plus}
          endContent={<Kbd keys="mod+n" />}
          onClick={() => { if (!leaveHeld('/chat')) navigate('/chat'); }}
        />
        <SideNavItem
          label={t('searchOrRun')}
          icon={Search}
          endContent={<Kbd keys="mod+k" />}
          onClick={() => setPaletteOpen(true)}
        />
      </SideNavSection>
      <Divider />
      <SideNavSection title={t('sections')} isHeaderHidden>
        {sections.filter(({ id }) => id !== 'admin').map(({ id, path, label, icon }) => (
          <SideNavItem key={id} label={label} href={path} icon={icon} isSelected={activeSection === id} />
        ))}
      </SideNavSection>
      <History client={client} runs={runs} t={t} onManage={onManage} />
    </SideNav>
  );
}
