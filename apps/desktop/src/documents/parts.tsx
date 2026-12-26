import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { conversationsKey, projectsKey } from '../chat/runs';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import type { Visibility } from '../platform/workspace';
import { toast } from '../shell/toast';
import type { DocumentRecord, Stage } from './records';
import { scopeIcon, scopeText } from './scopes';
import { useText } from './text';

type Placement = Pick<DocumentRecord, 'scope_type' | 'scope_id'>;

const dots = {
  ready: 'success', failed: 'error', indexing: 'accent', summarizing: 'accent', queued: 'neutral', waiting: 'neutral',
} as const;

/**
 * A dot and its word: a status that repeats down a table or a list reads quieter this way than as a filled badge.
 * The dot names itself (Astryx requires it), so it is hidden from screen readers here: the word beside it says the same.
 */
export function StatusLabel({ variant, label, isPulsing }: { variant: 'success' | 'warning' | 'error' | 'accent' | 'neutral'; label: string; isPulsing?: boolean }) {
  return (
    <HStack gap={2} vAlign="center">
      <HStack aria-hidden="true" vAlign="center"><StatusDot variant={variant} label={label} isPulsing={isPulsing} /></HStack>
      <Text>{label}</Text>
    </HStack>
  );
}

/** The status of a document or an upload. The dot pulses while the service is still working on it. */
export function StatusChip({ stage }: { stage: Stage }) {
  const t = useText();
  return <StatusLabel variant={dots[stage]} label={t(`doc.status.${stage}`)} isPulsing={stage === 'indexing' || stage === 'summarizing'} />;
}

/**
 * Where a document is visible, in words: "Only me", "Everyone in Northwind", "Group · Procurement",
 * and for files that belong to a chat or a project, "Chat · {title}" and "Project · {name}".
 */
export function useScopeLabel(client: Client, identity: WorkspaceIdentity, items: Placement[]) {
  const t = useText();
  const hasChats = items.some((item) => item.scope_type === 'CONVERSATION');
  const hasProjects = items.some((item) => item.scope_type === 'PROJECT');
  // The sidebar reads the same two lists, so these share its cache.
  const conversations = useQuery({ queryKey: conversationsKey, queryFn: client.conversations, enabled: hasChats });
  const projects = useQuery({ queryKey: projectsKey, queryFn: client.projects, enabled: hasProjects });
  return (item: Placement) => {
    if (item.scope_type === 'CONVERSATION') {
      const title = conversations.data?.find((chat) => chat.id === item.scope_id)?.title?.trim();
      return title ? t('doc.scope.chat', { name: title }) : t('doc.scope.chatPlain');
    }
    if (item.scope_type === 'PROJECT') {
      const name = projects.data?.find((project) => project.id === item.scope_id)?.name?.trim();
      return name ? t('doc.scope.project', { name }) : t('doc.scope.projectPlain');
    }
    const visibility: Visibility = item.scope_type === 'ORG' || item.scope_type === 'GROUP' ? item.scope_type : 'PERSONAL';
    return scopeText(t, identity, { visibility, group_id: item.scope_id });
  };
}

/** Where a document is visible, with its icon. `isBody` sets it at body size, beside the status in a page header. */
export function ScopeLabel({ type, label, isBody = false }: { type?: string; label: string; isBody?: boolean }) {
  return (
    <HStack gap={isBody ? 2 : 1} vAlign="center">
      <Icon icon={scopeIcon(type)} size="sm" color="secondary" />
      <Text type={isBody ? 'body' : 'supporting'} color="secondary">{label}</Text>
    </HStack>
  );
}

/** A ghost button that puts `text()` on the clipboard and says so for a moment. `label` names it for screen readers. */
export function CopyButton({ text, label, children }: { text: () => string; label: string; children: string }) {
  const t = useText();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_400);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      label={copied ? t('doc.copied') : label}
      variant="ghost"
      size="sm"
      icon={<Icon icon={copied ? Check : Copy} />}
      onClick={() => {
        void navigator.clipboard.writeText(text()).then(
          () => setCopied(true),
          () => toast({ tone: 'danger', title: t('copyFailed') }),
        );
      }}>
      {copied ? t('doc.copied') : children}
    </Button>
  );
}
