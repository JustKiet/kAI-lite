import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { ChatToolCalls, type ChatToolCallItem } from '@astryxdesign/core/Chat';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ChevronRight, FileText, Image as ImageIcon, Play, RotateCcw, Square, Table2, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { Artifact, Citation, TraceStep } from '../platform/client';
import { formatSize, hostOf, kindLabel } from './format';
import { externalUrl } from './links';
import { toolLabel, toolSummary } from './tools';

/**
 * "Searching documents", then "Searched documents". One step shows on its own line; several fold into one line (the
 * latest step and a count) that opens into every step. While a step is still running the list stays open.
 */
export function ToolSteps({ steps, live = false }: { steps: TraceStep[]; live?: boolean }) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const working = live && steps.some((step) => step.status === 'pending');
  const calls = steps.map((step): ChatToolCallItem => ({
    key: step.id,
    name: toolLabel(intl, step),
    target: step.connectorName ?? undefined,
    status: step.status === 'resolved' ? 'complete' : live ? 'running' : 'pending',
  }));
  return (
    <ChatToolCalls calls={calls} label={toolSummary(intl, steps)} isExpanded={working || open} onExpandedChange={setOpen} />
  );
}

/** Two rows of three. */
const sourceLimit = 6;

export interface SourceItem { citation: Citation; index: number }

/**
 * Sources under a reply: a number, where it is from, its title and the start of the passage. Each line ends in "…" when it
 * is too long, and hovering a card shows the whole title and where it links. Three to a row; fewer only when the chat
 * column is too narrow for three (the side panel open).
 */
export function SourceCards({ citations, open, expand }: {
  citations: Citation[];
  /** Opens the side panel on the sources list, or on one source. */
  open: (index?: number) => void;
  expand?: boolean;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  if (!citations.length) return null;
  const shown = expand ? citations : citations.slice(0, sourceLimit);
  return (
    <VStack as="section" gap={2} width="100%" aria-label={t('chat.sources')}>
      <Text type="supporting" color="secondary" aria-hidden="true">{t('chat.sources')}</Text>
      <Grid columns={{ minWidth: 192, max: 3 }} gap={2}>
        {shown.map((citation, index) => {
          const url = citation.citation_type === 'web' ? externalUrl(citation.source) : undefined;
          const title = citation.title || (url ? hostOf(url) : t('source'));
          const kind = citation.citation_type === 'document' ? t('chat.sourceType.document') : url ? hostOf(url) : t('source');
          return (
            <Tooltip key={`${citation.source ?? 'source'}-${index}`} placement="above" content={(
              <VStack gap={1} maxWidth={320}>
                <Text weight="semibold" color="inherit">{title}</Text>
                {url ? <Text type="supporting" color="inherit" wordBreak="break-all">{url}</Text> : null}
              </VStack>
            )}>
              <ClickableCard label={t('chat.source', { n: index + 1, title })} variant="muted" padding={3} height="100%"
                onClick={() => open(index)}>
                {/* Stretched, not shrink-wrapped, so each line can stop at the card's edge with "…". */}
                <VStack gap={1} width="100%">
                  <HStack gap={2} vAlign="center">
                    <Badge label={intl.formatNumber(index + 1)} variant="neutral" />
                    <StackItem size="fill"><Text type="supporting" color="secondary" maxLines={1} hasTruncateTooltip={false}>{kind}</Text></StackItem>
                  </HStack>
                  <Text type="label" weight="semibold" maxLines={1} hasTruncateTooltip={false}>{title}</Text>
                  {citation.content ? <Text type="supporting" color="secondary" maxLines={2} hasTruncateTooltip={false}>{citation.content}</Text> : null}
                </VStack>
              </ClickableCard>
            </Tooltip>
          );
        })}
      </Grid>
      {citations.length > shown.length && (
        <HStack>
          <Button variant="ghost" size="sm" label={t('chat.moreSources', { count: citations.length - shown.length })} onClick={() => open()} />
        </HStack>
      )}
    </VStack>
  );
}

const fileIcons: [RegExp, LucideIcon][] = [
  [/^(xlsx|xls|csv|tsv)$/, Table2],
  [/^(png|jpe?g|gif|webp|avif|svg)$/, ImageIcon],
];

export function iconFor(name: string, mime: string): LucideIcon {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  const match = fileIcons.find(([pattern]) => pattern.test(extension));
  if (match) return match[1];
  return mime.startsWith('image/') ? ImageIcon : FileText;
}

/**
 * Files the agent made, one per row across the reply, above its sources: they are what the person asked for. The one
 * open in the side panel is marked. `label` adds the "Files" heading (the list under a reply has it; a file placed
 * inline in the text does not).
 */
export function FileCards({ files, current, open, label = false }: { files: Artifact[]; current?: string; open: (file: Artifact) => void; label?: boolean }) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  if (!files.length) return null;
  const rows = files.map((file) => {
    const isOpen = current === file.blob_id;
    const meta = [kindLabel(file.name, file.mime), formatSize(intl, file.size), isOpen ? t('chat.fileOpen') : undefined].filter(Boolean).join(' · ');
    return (
      <ClickableCard key={file.blob_id} label={file.name} variant={isOpen ? 'blue' : 'muted'} padding={3} width="100%" onClick={() => open(file)}>
        <HStack gap={3} vAlign="center" width="100%">
          <Icon icon={iconFor(file.name, file.mime)} size="md" color="secondary" />
          <StackItem size="fill">
            <VStack gap={0}>
              <Text type="label" weight="semibold" maxLines={1}>{file.name}</Text>
              <Text type="supporting" color="secondary" maxLines={1}>{meta}</Text>
            </VStack>
          </StackItem>
          <Icon icon={ChevronRight} size="sm" color="secondary" />
        </HStack>
      </ClickableCard>
    );
  });
  return (
    <VStack as={label ? 'section' : undefined} gap={2} width="100%" aria-label={label ? t('chat.files') : undefined}>
      {label && <Text type="supporting" color="secondary" aria-hidden="true">{t('chat.files')}</Text>}
      {rows}
    </VStack>
  );
}

/** A dot, a plain label, an optional detail and the elapsed clock. Nothing depends on the animation. */
export function LiveStatus({ tone = 'info', motion = 'breathe', label, detail, clock }: {
  tone?: 'info' | 'warning' | 'muted';
  motion?: 'breathe' | 'pulse' | 'none';
  label: ReactNode;
  detail?: ReactNode;
  clock?: string;
}) {
  const variant = tone === 'warning' ? 'warning' : tone === 'muted' ? 'neutral' : 'accent';
  return (
    <HStack role="status" aria-live="polite" gap={2} vAlign="center" wrap="wrap">
      <StackItem aria-hidden="true">
        <StatusDot variant={variant} label="" isPulsing={motion !== 'none'} />
      </StackItem>
      <Text type="label" weight="semibold">{label}</Text>
      {detail ? <Text type="supporting" color="secondary">{detail}</Text> : null}
      {clock ? <Text type="supporting" color="secondary" hasTabularNumbers aria-hidden="true">{clock}</Text> : null}
    </HStack>
  );
}

/** "Stopped by you · incomplete", with Continue and Regenerate when they are available. */
export function StoppedRow({ resume, regenerate }: { resume?: () => void; regenerate?: () => void }) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  return (
    <HStack gap={2} vAlign="center" wrap="wrap">
      <Badge variant="neutral" icon={<Icon icon={Square} size="xsm" />} label={t('chat.stoppedBy')} />
      {resume && <Button variant="secondary" size="sm" icon={<Icon icon={Play} size="sm" />} label={t('chat.continue')} onClick={resume} />}
      {regenerate && <Button variant="ghost" size="sm" icon={<Icon icon={RotateCcw} size="sm" />} label={t('chat.regenerate')} onClick={regenerate} />}
    </HStack>
  );
}
