import { Button } from '@astryxdesign/core/Button';
import { Code } from '@astryxdesign/core/Code';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Globe, Lock, Plus, Users, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import type { WorkspaceIdentity } from '../platform/session';
import type { Scope } from '../platform/workspace';
import type { ConnectorInfo } from './kit';
import { useText, type Text as Translate } from './text';

type Dot = 'success' | 'warning' | 'error' | 'accent' | 'neutral';

/** A status as a coloured dot and its word. The dot is decoration: the word carries the meaning. */
export function StatusLabel({ variant, label, quiet }: { variant: Dot; label: string; quiet?: boolean }) {
  return (
    <HStack gap={2} vAlign="center">
      <HStack aria-hidden="true" vAlign="center"><StatusDot variant={variant} label={label} /></HStack>
      <Text type={quiet ? 'supporting' : 'body'}>{label}</Text>
    </HStack>
  );
}

/** Connected, not connected, expired, error. A built-in or open server that needs no account shows nothing. */
export function ConnectionLabel({ connector, quiet }: { connector: Pick<ConnectorInfo, 'auth_status'>; quiet?: boolean }) {
  const t = useText();
  switch (connector.auth_status) {
    case 'connected': return <StatusLabel variant="success" label={t('ws.conn.connected')} quiet={quiet} />;
    case 'needs_auth': return <StatusLabel variant="neutral" label={t('ws.conn.notConnected')} quiet={quiet} />;
    case 'expired': return <StatusLabel variant="warning" label={t('ws.conn.expired')} quiet={quiet} />;
    case 'error': return <StatusLabel variant="error" label={t('ws.conn.error')} quiet={quiet} />;
    default: return null;
  }
}

/** "All 12 tools", "4 of 6 tools" or "No tools": what an agent may use from one connector. */
export function toolsText(t: Translate, enabled: string[] | null | undefined, total: number, plain?: boolean) {
  if (enabled == null) return t(plain || !total ? 'ws.tools.all' : 'ws.tools.allN', { count: total });
  if (enabled.length === 0) return t('ws.tools.none');
  return t('ws.tools.some', { count: enabled.length, total: Math.max(total, enabled.length) });
}

/** Rows for a text area that grows with its text: at least `min` lines, at most `max`. */
export const rowsFor = (text: string, min = 6, max = 24) => Math.min(max, Math.max(min, text.split('\n').length + 1));

/** A small marker in a row or a header: an icon and a word, as quiet text. */
export function Marker({ icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <HStack gap={1} vAlign="center">
      <Icon icon={icon} size="sm" color="secondary" />
      <Text type="supporting">{label}</Text>
    </HStack>
  );
}

/** Scope labels as the boards write them: "Everyone in Northwind", "Group · Finance", "Only me". */
export function useScopes(identity: WorkspaceIdentity) {
  const t = useText();
  return scopeNames(t, identity);
}

export function scopeNames(t: Translate, identity: WorkspaceIdentity) {
  const options = identity.scopes.scopes ?? [];
  const org = options.find((option) => option.scope_type === 'ORG')?.label || t('ws.orgFallback');
  const group = (id?: string | null) => options.find((option) => option.scope_id === id)?.label || t('scopeGroup');
  return {
    org,
    group,
    /** "Everyone in Northwind" */
    label: (scope: Pick<Scope, 'visibility' | 'group_id'>) => scope.visibility === 'ORG' ? t('ws.scope.org', { name: org })
      : scope.visibility === 'GROUP' ? t('ws.scope.group', { name: group(scope.group_id) }) : t('ws.scope.personal'),
  };
}

export type ScopeNames = ReturnType<typeof scopeNames>;

/** Where something is visible, with the icon for it as quiet supporting text; `plain` is body text alone, for a row of facts. */
export function ScopeLabel({ scopes, scope, plain }: { scopes: ScopeNames; scope: Pick<Scope, 'visibility' | 'group_id'>; plain?: boolean }) {
  // In a row of facts the row's label already says what this is; an icon would also pull the value off the label's baseline.
  if (plain) return <Text>{scopes.label(scope)}</Text>;
  return (
    <HStack gap={1} vAlign="center">
      <Icon icon={scope.visibility === 'GROUP' ? Users : scope.visibility === 'ORG' ? Globe : Lock} size="sm" color="secondary" />
      <Text type="supporting">{scopes.label(scope)}</Text>
    </HStack>
  );
}

/**
 * A section of an editor or a detail page: a heading, a line on what it is for, then its content.
 * Sections after the first start under a hairline.
 */
export function Block({ id, title, description, actions, first, children }: {
  /** The heading's id, when something outside the block points at it (the section outline of the agent editor). */
  id?: string; title: ReactNode; description?: ReactNode; actions?: ReactNode; first?: boolean; children?: ReactNode;
}) {
  const generated = useId();
  const heading = id ?? generated;
  return (
    <VStack gap={6} role="group" aria-labelledby={heading}>
      {!first && <Divider />}
      <VStack gap={4}>
        <HStack gap={3} vAlign="center">
          <StackItem size="fill">
            <VStack gap={1}>
              <Text as="h2" type="large" weight="semibold" id={heading}>{title}</Text>
              {description != null && <Text color="secondary">{description}</Text>}
            </VStack>
          </StackItem>
          {actions}
        </HStack>
        {children}
      </VStack>
    </VStack>
  );
}

/** Label and value rows. `mono` draws a value as code (a URL, an ID). */
export function Facts({ rows, label }: { rows: { label: string; value: ReactNode; mono?: boolean }[]; label: string }) {
  return (
    <MetadataList label={{ position: 'start', width: 160 }} aria-label={label}>
      {rows.map((row) => (
        <MetadataListItem key={row.label} label={row.label}>
          {row.mono && typeof row.value === 'string' ? <Code>{row.value}</Code> : row.value}
        </MetadataListItem>
      ))}
    </MetadataList>
  );
}

/** The "New …" button in a list pane's header, with its Ctrl/⌘ N key caps. */
export function NewButton({ label, href }: { label: string; href: string }) {
  return <Button label={label} variant="primary" size="sm" icon={<Icon icon={Plus} />} href={href} endContent={<Kbd keys="mod+n" />} />;
}
