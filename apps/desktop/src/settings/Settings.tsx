import { useListFocus } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Heading } from '@astryxdesign/core/Text';
import { Globe, Keyboard as KeyboardIcon, Shield, Sun, User, type LucideIcon } from 'lucide-react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import { ListDetail } from '../shell/Page';
import type { Section } from '../shell/Sidebar';
import { Appearance } from './Appearance';
import { Keyboard } from './Keyboard';
import { Privacy } from './Privacy';
import { Profile } from './Profile';
import { useText } from './text';
import { TimeLocation } from './TimeLocation';

interface NavItem { id: string; to: string; icon: LucideIcon; title: string; hint: string }

/**
 * `/settings`, and any path under it that is not a section, lands on Profile.
 *
 * The redirect is keyed by the history entry. The router commits a new location in a transition, so under load a second
 * arrival at `/settings` (the palette's "Go to Settings" while an earlier navigation is still rendering) can reach a
 * redirect element that is already mounted with the same props. `<Navigate>` fires only when its own props change, so it
 * stayed silent and the address stayed at `#/settings` with only the list showing. A new entry is a new element.
 */
function ToProfile() {
  const { key } = useLocation();
  return <Navigate key={key} to="/settings/profile" replace />;
}

/** The sections, as rows. Arrow keys, Home and End move between them; Tab still passes through the list in one step per link. */
function SectionList({ items, selected }: { items: NavItem[]; selected?: string }) {
  const { listRef, handleKeyDown } = useListFocus<HTMLUListElement>({ itemSelector: 'a[href]', wrap: false });
  return (
    <List edge="outset" ref={listRef} onKeyDown={handleKeyDown}>
      {items.map((item) => (
        <ListItem
          key={item.id}
          itemKey={item.id}
          href={item.to}
          label={item.title}
          description={item.hint}
          startContent={<Icon icon={item.icon} color="secondary" />}
          isSelected={item.id === selected}
        />
      ))}
    </List>
  );
}

/**
 * Settings: a list of sections beside the page. Profile, Time & location and Privacy are saved to the account through
 * Identity; Appearance is kept on this device; Keyboard is read-only.
 */
export function Settings({ client, identity, sections }: { client: Client; identity: WorkspaceIdentity; sections: Section[] }) {
  const t = useText();
  const { pathname } = useLocation();
  const items: NavItem[] = [
    { id: 'profile', to: '/settings/profile', icon: User, title: t('st.profile'), hint: t('st.profile.hint') },
    { id: 'time', to: '/settings/time', icon: Globe, title: t('st.time'), hint: t('st.time.hint') },
    { id: 'privacy', to: '/settings/privacy', icon: Shield, title: t('st.privacy'), hint: t('st.privacy.hint') },
    { id: 'appearance', to: '/settings/appearance', icon: Sun, title: t('st.appearance'), hint: t('st.appearance.hint') },
    { id: 'keyboard', to: '/settings/keyboard', icon: KeyboardIcon, title: t('st.keyboard'), hint: t('st.keyboard.hint') },
  ];
  const selected = items.find((item) => pathname === item.to || pathname.startsWith(`${item.to}/`))?.id;
  return (
    <ListDetail
      listLabel={t('st.list')}
      saveId="settings"
      list={(
        <Layout
          height="fill"
          header={<LayoutHeader hasDivider padding={3}><Heading level={2}>{t('settings')}</Heading></LayoutHeader>}
          content={<LayoutContent padding={3}><SectionList items={items} selected={selected} /></LayoutContent>}
        />
      )}
    >
      <Routes>
        <Route path="profile" element={<Profile client={client} identity={identity} />} />
        <Route path="time" element={<TimeLocation client={client} />} />
        <Route path="privacy" element={<Privacy client={client} />} />
        <Route path="appearance" element={<Appearance />} />
        <Route path="keyboard" element={<Keyboard sections={sections} />} />
        <Route index element={<ToProfile />} />
        <Route path="*" element={<ToProfile />} />
      </Routes>
    </ListDetail>
  );
}
