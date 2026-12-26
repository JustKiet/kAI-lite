import { AppShell as Frame, useAppShellMobile } from '@astryxdesign/core/AppShell';
import { useHotkeys } from '@astryxdesign/core/hooks';
import { Layout, LayoutContent, LayoutPanel } from '@astryxdesign/core/Layout';
import { HStack } from '@astryxdesign/core/Stack';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { ChatRuns } from '../chat/runs';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import { CommandPalette } from './CommandPalette';
import { HistoryDialogs, managementKey, type Management } from './HistoryDialogs';
import { ShellContext } from './Page';
import { usePreferences } from './preferences';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Sidebar, useSections, type SectionId, type Section } from './Sidebar';
import { leaveHeld, useShell } from './store';
import { ToastBridge } from './toast';

/** Whether the element is at least `min` px wide, kept current as the window is resized or the sidebar is dragged or collapsed. */
function useIsAtLeast(min: number) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [isWide, setIsWide] = useState(false);
  useLayoutEffect(() => {
    if (!element) return undefined;
    const update = () => setIsWide(element.clientWidth >= min);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, min]);
  return [setElement, isWide] as const;
}

/** The aside docks only while the page area keeps room for its 480 px and at least 560 px for the main plane beside it. */
const ASIDE = 480;
const MAIN_MIN = 560;

/**
 * The app frame, on Astryx's AppShell: the SideNav (./Sidebar.tsx) beside the page area. Screens render inside the page
 * area as one <Layout height="fill"> and own their headers and columns (the page contract, ./Page.tsx).
 *
 * What the frame keeps for every screen: the keyboard shortcuts (Ctrl/Cmd+K, N, \, comma and 1-9, and ?), the leave
 * guard each of them respects, the command palette, the shortcuts and history dialogs, the toast viewport and the aside.
 */
export function AppShell({ client, runs, identity, logOut, available, children }: {
  client: Client;
  runs: ChatRuns;
  identity: WorkspaceIdentity;
  logOut: () => void;
  available: SectionId[];
  children: ReactNode;
}) {
  const sections = useSections(available);
  const [manage, setManage] = useState<Management>();
  return (
    <Frame
      contentPadding={0}
      sideNav={<Sidebar client={client} runs={runs} identity={identity} sections={sections} logOut={logOut} onManage={setManage} />}>
      <Page client={client} runs={runs} sections={sections} manage={manage} setManage={setManage}>{children}</Page>
    </Frame>
  );
}

/** Everything that needs the frame around it (its mobile state, its layers): the page area, the keys and the overlays. */
function Page({ client, runs, sections, manage, setManage, children }: {
  client: Client;
  runs: ChatRuns;
  sections: Section[];
  manage: Management | undefined;
  setManage: Dispatch<SetStateAction<Management | undefined>>;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { isMobile, isMobileNavOpen, openMobileNav, closeMobileNav, toggleMobileNav } = useAppShellMobile();
  const pinned = usePreferences((state) => state.sidebarOpen);
  const setPinned = usePreferences((state) => state.setSidebarOpen);
  const setPaletteOpen = useShell((state) => state.setPaletteOpen);
  const setShortcutsOpen = useShell((state) => state.setShortcutsOpen);
  const section = pathname.split('/')[1] || 'chat';

  const open = isMobile ? isMobileNavOpen : pinned;
  const show = useCallback(() => (isMobile ? openMobileNav() : setPinned(true)), [isMobile, openMobileNav, setPinned]);

  const [asideHost, setAsideHost] = useState<HTMLElement | null>(null);
  const [asideOpen, setAsideOpen] = useState(false);
  const [pageRef, asideRoom] = useIsAtLeast(ASIDE + MAIN_MIN);
  const asideFits = !isMobile && asideRoom;
  const aside = useMemo(() => ({ host: asideHost, fits: asideFits, setOpen: setAsideOpen }), [asideHost, asideFits]);
  const asideShown = asideFits && asideOpen;

  // The drawer closes when a destination was chosen. `closeMobileNav` changes with the drawer's state, so only the path may trigger this.
  const closeNav = useRef(closeMobileNav);
  closeNav.current = closeMobileNav;
  useEffect(() => { closeNav.current(); }, [pathname]);

  const go = (path: string) => { if (!leaveHeld(path)) navigate(path); };
  useHotkeys([
    { keys: 'mod+k', allowInInputs: true, onPress: () => setPaletteOpen(!useShell.getState().paletteOpen) },
    {
      keys: 'mod+n', allowInInputs: true, onPress: () => {
        const handler = useShell.getState().newItem;
        if (handler) handler();
        else go('/chat');
      },
    },
    { keys: 'mod+\\', allowInInputs: true, onPress: () => (isMobile ? toggleMobileNav() : setPinned(!pinned)) },
    { keys: 'mod+,', allowInInputs: true, onPress: () => go('/settings') },
    ...Array.from({ length: 9 }, (_, index) => ({
      keys: `mod+${index + 1}`, allowInInputs: true, isDisabled: !sections[index], onPress: () => go(sections[index]!.path),
    })),
    { keys: '?', onPress: () => setShortcutsOpen(true) },
  ]);

  const shell = useMemo(() => ({ sidebarVisible: open, showSidebar: show, aside }), [open, show, aside]);

  return (
    <ShellContext.Provider value={shell}>
      <Layout
        ref={pageRef}
        height="fill"
        content={(
          <LayoutContent padding={0} isScrollable={false}>
            <HStack key={section} height="100%">{children}</HStack>
          </LayoutContent>
        )}
        end={asideFits ? (
          <LayoutPanel ref={setAsideHost} padding={0} isScrollable={false} width={asideShown ? ASIDE : 0} hasDivider={asideShown} />
        ) : false}
      />
      <CommandPalette client={client} runs={runs} sections={sections} onManage={setManage} />
      <ShortcutsDialog sections={sections} />
      {manage && (
        <HistoryDialogs
          key={managementKey(manage)}
          client={client}
          runs={runs}
          action={manage}
          selected={pathname.startsWith('/chat/') ? decodeURIComponent(pathname.slice(6)) : undefined}
          close={() => setManage((shown) => (shown === manage ? undefined : shown))}
        />
      )}
      <ToastBridge />
    </ShellContext.Provider>
  );
}
