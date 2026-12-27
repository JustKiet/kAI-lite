import { BreadcrumbItem, Breadcrumbs } from '@astryxdesign/core/Breadcrumbs';
import { Layout, LayoutHeader, LayoutPanel } from '@astryxdesign/core/Layout';
import { useResizable } from '@astryxdesign/core/Resizable';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { useEntrance, usePageEntrance } from './entrance';

/**
 * THE PAGE CONTRACT. Every screen is one <Screen> (an Astryx <Layout height="fill">) inside the app frame (AppShell, see ./AppShell.tsx):
 *
 *   <Screen
 *     header={<PageHeader title crumbs extra note>{actions}</PageHeader>}
 *     content={<LayoutContent padding={6}>…</LayoutContent>} />
 *
 * Use the Astryx parts directly (Layout, LayoutContent, LayoutPanel, LayoutFooter, List, Table, EmptyState, Skeleton,
 * Banner, Section …); only what Astryx does not have is here: the screen root, the page header and the list-and-detail
 * arrangement. The full guide, with the mapping from the old src/ui pieces, is in .idea/progress/astryx-foundation.md.
 */

/**
 * The root of a screen on Astryx: one `<Layout height="fill">` that takes the whole page area beside the sidebar. It takes
 * the props of `Layout` (header, content, start, end, footer …).
 *
 * The frame still lays screens out in a row, because the screens that are not on Astryx yet depend on it, and a bare
 * `Layout` in a row shrinks to its content. The StackItem here makes it fill. When the last old screen has moved, the
 * frame stops using a row and this becomes a plain Layout.
 */
export function Screen(props: Omit<ComponentProps<typeof Layout>, 'height'>) {
  const entrance = usePageEntrance<HTMLDivElement>();
  return (
    <StackItem size="fill" ref={entrance}>
      <Layout height="fill" {...props} />
    </StackItem>
  );
}

/**
 * The aside beside the main plane (the Chat sources panel, the Documents assistant). A screen renders into `host` with a
 * portal while `fits`, and says when it is open, so the frame can give it room. `host` is a container the frame owns:
 * it is only a place to portal into, and holds nothing of its own.
 */
export type ShellAside = { host: HTMLElement | null; fits: boolean; setOpen: (open: boolean) => void };

export const ShellContext = createContext<{ sidebarVisible: boolean; showSidebar: () => void; aside: ShellAside }>({
  sidebarVisible: true,
  showSidebar: () => undefined,
  aside: { host: null, fits: false, setOpen: () => undefined },
});

export const useShellFrame = () => useContext(ShellContext);

/** Every header row is at least a medium control tall, so a page's header and a list pane's header beside it are both
 * 64 px and their dividers meet. */
const paneRow = 40;

/**
 * A list pane's header (Agents, Skills, Connectors, Admin, Settings): a title, an optional count and the pane's action. It
 * has PageHeader's height, side inset and centre line, so the two headers read as one band across the screen.
 */
export function PaneHeader({ title, extra, children }: { title: ReactNode; extra?: ReactNode; children?: ReactNode }) {
  return (
    <LayoutHeader hasDivider padding={3}>
      <HStack gap={2} vAlign="center" paddingInline={3} minHeight={paneRow}>
        {/* If the pane is dragged narrow, the title shortens and the action, key caps included, stays whole. */}
        <StackItem size="fill">
          <HStack gap={2} vAlign="center">
            <Heading level={2} maxLines={1}>{title}</Heading>
            {extra}
          </HStack>
        </StackItem>
        {children != null && <StackItem>{children}</StackItem>}
      </HStack>
    </LayoutHeader>
  );
}

/** A list pane's body padding: its lists use `edge="outset"`, so their labels sit on the same 24 px line as the header. */
export const paneBodyPadding = 6;

/**
 * The page header: breadcrumbs above the title, an optional note and the page actions at the end.
 *
 * - `title` is the page's one `<h1>`; keep it short.
 * - `crumbs` are the parents only, nearest last. The title is the current page, so it is not repeated as a crumb.
 * - `extra` sits right after the title: a count, a scope chip, a status.
 * - `note` is quiet supporting text before the actions: "3 unsaved changes".
 * - `children` are the actions: buttons, a menu. The primary action is a `Button variant="primary"`, the rest `secondary` or `ghost`.
 * - `sidebarToggle` is kept for screens written for the old frame and does nothing: the sidebar collapses to a rail that always
 *   carries its own "Show sidebar" button, and on a narrow window the frame's own header carries the menu button.
 */
export function PageHeader({ title, crumbs, extra, note, children }: {
  title: ReactNode;
  crumbs?: { label: ReactNode; to: string }[];
  extra?: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
  /** @deprecated No longer needed; the frame always offers the sidebar toggle. */
  sidebarToggle?: boolean;
}) {
  const quiet = (content: ReactNode) => (typeof content === 'string' || typeof content === 'number'
    ? <Text type="supporting" color="secondary">{content}</Text>
    : content);
  return (
    // 12px above and below, 24px at the sides: the title and the actions line up with a page body's `padding={6}`.
    <LayoutHeader hasDivider padding={3}>
      <HStack gap={3} vAlign="center" paddingInline={3} minHeight={paneRow}>
        <StackItem size="fill">
          <VStack gap={1}>
            {crumbs?.length ? (
              <Breadcrumbs variant="supporting">
                {crumbs.map((crumb) => <BreadcrumbItem key={crumb.to} href={crumb.to}>{crumb.label}</BreadcrumbItem>)}
              </Breadcrumbs>
            ) : null}
            <HStack gap={4} vAlign="center">
              <Heading level={1} maxLines={1}>{title}</Heading>
              {extra != null && quiet(extra)}
            </HStack>
          </VStack>
        </StackItem>
        {/* The actions keep their whole labels; when the row is short of room the title shortens instead. */}
        {(note != null || children != null) && (
          <StackItem>
            <HStack gap={3} vAlign="center">
              {note != null && quiet(note)}
              {children}
            </HStack>
          </StackItem>
        )}
      </HStack>
    </LayoutHeader>
  );
}

/**
 * A list on the start side and the selected item's detail beside it. The list pane is `role="navigation"`, can be dragged
 * between 256 and 520 px, and keeps the width the person chose on this device (`saveId` names where it is kept).
 *
 * `list` fills the pane: a header (a title and the "New …" button), then rows in an Astryx <List> or <Table>, then the
 * loading, empty and error states. `children` is the detail: its own <Layout> with a <PageHeader> (no breadcrumb: the pane names the list) and the content.
 */
export function ListDetail({ list, listLabel, saveId, narrow = false, header, end, detail, children }: {
  list: ReactNode;
  /** Names the list pane for screen readers ("Agents"). */
  listLabel: string;
  /** Where the dragged width is remembered, for example "agents". */
  saveId: string;
  /** Starts the list at its narrowest (256 px instead of 368), for a short list beside a wide detail such as Admin's tables. */
  narrow?: boolean;
  /** Spans both panes above the list and the detail, when the whole screen has one header. */
  header?: ReactNode;
  /** A panel at the far end, for example an inspector. */
  end?: ReactNode;
  /** Names what the detail shows, which enters when this changes. By default, the address. */
  detail?: string;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  // A replaced address is a redirect or a new item getting its id, not someone opening another one.
  const entrance = useEntrance<HTMLDivElement>(detail ?? pathname, useNavigationType() !== 'REPLACE');
  const resizable = useResizable({ defaultSize: narrow ? 256 : 368, minSize: 256, maxSize: 520, autoSaveId: `kai.list.${saveId}` });
  return (
    <Screen
      header={header}
      start={(
        <LayoutPanel hasDivider padding={0} role="navigation" label={listLabel} resizable={resizable}>
          {list}
        </LayoutPanel>
      )}
      content={<VStack ref={entrance} width="100%" height="100%">{children}</VStack>}
      end={end}
    />
  );
}

