import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { CircleAlert, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { WorkspaceIdentity } from '../platform/session';
import type { Scope } from '../platform/workspace';
import { scopeNames } from './parts';
import { useText, type Text as Translate } from './text';

export interface NavRow {
  id: string;
  to: string;
  icon: LucideIcon;
  title: string;
  detail?: ReactNode;
  /** What sits at the end of the row: a status, a marker. */
  trailing?: ReactNode;
}

export interface NavSection { id: string; label?: string; rows: NavRow[] }

/** Groups records the way the boards do: everyone in the organization, then each group, then "Only me". */
export function groupByScope<T extends Pick<Scope, 'visibility' | 'group_id'>>(
  t: Translate, identity: WorkspaceIdentity, items: T[], row: (item: T) => NavRow,
): NavSection[] {
  const names = scopeNames(t, identity);
  const sections = new Map<string, NavSection>();
  const order = (item: T) => item.visibility === 'ORG' ? 0 : item.visibility === 'GROUP' ? 1 : 2;
  for (const item of [...items].sort((a, b) => order(a) - order(b))) {
    const id = item.visibility === 'GROUP' ? `group:${item.group_id ?? ''}` : item.visibility;
    if (!sections.has(id)) sections.set(id, { id, label: names.label(item), rows: [] });
    sections.get(id)!.rows.push(row(item));
  }
  return [...sections.values()];
}

/**
 * The list side of a list-and-detail screen: a header with the title, how many there are and the "New …" button, then the
 * rows in groups, or what stands in for them while loading, when loading failed, or when there is nothing yet.
 */
export function ListPane({ title, count, actions, sections, selected, pending, failed, retry, empty }: {
  title: string;
  count?: number;
  actions?: ReactNode;
  sections: NavSection[];
  /** The id of the open row. */
  selected?: string;
  pending?: boolean;
  failed?: boolean;
  retry?: () => void;
  empty: { icon: LucideIcon; title: string; text: string };
}) {
  const t = useText();
  let body: ReactNode;
  if (pending) {
    body = (
      <VStack gap={2} role="status" aria-busy="true" aria-label={t('loading')}>
        {[0, 1, 2, 3, 4].map((index) => <Skeleton key={index} index={index} height={48} />)}
      </VStack>
    );
  } else if (failed) {
    body = (
      <VStack role="alert">
        <Banner status="error" title={t('workspaceLoadFailed')}
          endContent={retry && <Button label={t('retry')} size="sm" variant="secondary" onClick={retry} />} />
      </VStack>
    );
  } else if (!sections.length) {
    body = (
      <Center minHeight="100%">
        <EmptyState headingLevel={2} isCompact icon={<Icon icon={empty.icon} size="lg" />} title={empty.title} description={empty.text} />
      </Center>
    );
  } else {
    body = (
      <VStack gap={2}>
        {sections.map((section) => (
          <List key={section.id} edge="outset" header={section.label ? <Text type="supporting" weight="medium">{section.label}</Text> : undefined}>
            {section.rows.map((row) => (
              <ListItem
                key={row.id}
                itemKey={row.id}
                href={row.to}
                label={row.title}
                description={row.detail}
                startContent={<Icon icon={row.icon} color="secondary" />}
                endContent={row.trailing}
                isSelected={row.id === selected}
              />
            ))}
          </List>
        ))}
      </VStack>
    );
  }
  return (
    <Layout
      height="fill"
      header={(
        <LayoutHeader hasDivider padding={3}>
          <HStack gap={2} vAlign="center">
            {/* If the pane is dragged narrow, the title shortens
                and the "New …" button, key caps included, stays whole. */}
            <StackItem size="fill">
              <HStack gap={2} vAlign="center">
                <Heading level={2} maxLines={1}>{title}</Heading>
                {count != null && !pending && !failed && <Text type="supporting" color="secondary">{count}</Text>}
              </HStack>
            </StackItem>
            {actions && <StackItem>{actions}</StackItem>}
          </HStack>
        </LayoutHeader>
      )}
      content={<LayoutContent padding={3}>{body}</LayoutContent>}
    />
  );
}

/** A detail pane that is still loading: its header, then shapes where the content will be. */
export function DetailSkeleton({ header, label }: { header: ReactNode; label: string }) {
  return (
    <Layout
      height="fill"
      header={header}
      content={(
        <LayoutContent padding={6}>
          <VStack gap={3} role="status" aria-busy="true" aria-label={label} maxWidth={760}>
            <Skeleton width="42%" height={16} />
            <Skeleton width="88%" height={12} index={1} />
            <Skeleton width="76%" height={12} index={2} />
            <Skeleton width="58%" height={12} index={3} />
          </VStack>
        </LayoutContent>
      )}
    />
  );
}

/** A detail pane with one message in the middle: "Select an agent", or the pane could not load. */
export function DetailMessage({ header, icon, title, children, actions, role }: {
  header: ReactNode; icon: LucideIcon; title: string; children?: string; actions?: ReactNode; role?: 'alert' | 'status';
}) {
  return (
    <Layout
      height="fill"
      header={header}
      content={(
        <LayoutContent padding={6}>
          <Center minHeight="100%">
            <VStack role={role}>
              <EmptyState headingLevel={2} icon={<Icon icon={icon} size="lg" />} title={title} description={children} actions={actions} />
            </VStack>
          </Center>
        </LayoutContent>
      )}
    />
  );
}

/** The detail pane when its record could not be loaded: a message with Try again. */
export function DetailFailed({ header, retry }: { header: ReactNode; retry: () => void }) {
  const t = useText();
  return (
    <DetailMessage header={header} role="alert" icon={CircleAlert} title={t('workspaceLoadFailed')}
      actions={<Button label={t('retry')} variant="primary" onClick={retry} />} />
  );
}
