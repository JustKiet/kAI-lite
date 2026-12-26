import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Code } from '@astryxdesign/core/Code';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Layout, LayoutContent, LayoutFooter, LayoutPanel } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { UseQueryResult } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, CircleAlert, FileText } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Markdown } from '../chat/Markdown';
import type { DocumentPage } from '../platform/workspace';
import { CopyButton } from './parts';
import { useText } from './text';

/** The pages of a document: a rail of page numbers, the text of the page on a sheet, and a bar to turn pages and copy the mention. */
export function Pages({ id, label, total, page, setPage, query, markdown, mention, stale }: {
  /** The tab panel's id and name: the tabs point at it. */
  id: string;
  label: string;
  total: number;
  page: number;
  setPage: (page: number) => void;
  query: UseQueryResult<{ pages: DocumentPage[] }>;
  markdown: boolean;
  mention: string;
  /** The page shown is the previous one while the next loads. */
  stale: boolean;
}) {
  const t = useText();
  const rail = useRef<HTMLElement>(null);
  const entry = query.data?.pages?.[0];

  // Keep the current page in view in the rail when it changes from the keyboard or the bar.
  useEffect(() => {
    rail.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [page]);

  return (
    <Layout
      id={id}
      role="tabpanel"
      aria-label={label}
      start={(
        <LayoutPanel width={176} padding={4} hasDivider isScrollable role="navigation" label={t('doc.pagesNav')}>
          <VStack ref={rail}>
            <List density="compact">
              {Array.from({ length: total }, (_, index) => index + 1).map((number) => (
                <ListItem key={number} label={t('doc.pageLabel', { n: number })} isSelected={number === page} onClick={() => setPage(number)} />
              ))}
            </List>
          </VStack>
        </LayoutPanel>
      )}
      content={(
        <LayoutContent padding={6}>
          <VStack hAlign="center">
            <Card width="100%" maxWidth={760} padding={8} role="article" aria-label={t('doc.pageSheet', { n: page })} aria-busy={query.isFetching}>
              <VStack gap={4}>
                {stale && <ProgressBar label={t('loading')} isLabelHidden isIndeterminate />}
                {query.isPending ? (
                  <VStack gap={3} role="status" aria-label={t('loading')}>
                    <Skeleton width="38%" height={16} />
                    <Skeleton width="92%" height={12} />
                    <Skeleton width="86%" height={12} />
                    <Skeleton width="64%" height={12} />
                  </VStack>
                ) : query.isError ? (
                  <VStack role="alert">
                    <EmptyState headingLevel={2} isCompact icon={<Icon icon={CircleAlert} size="lg" />} title={t('documentUnavailable')}
                      actions={<Button label={t('retry')} size="sm" variant="secondary" onClick={() => void query.refetch()} />} />
                  </VStack>
                ) : !entry?.content ? (
                  <EmptyState headingLevel={2} isCompact icon={<Icon icon={FileText} size="lg" />} title={t('noDocumentPage')} />
                ) : markdown ? (
                  <Markdown text={entry.content} headingLevelStart={2} />
                ) : (
                  // Extracted text keeps its own line breaks; Astryx's Text has no setting for that.
                  <Text as="p" style={{ whiteSpace: 'pre-wrap' }}>{entry.content}</Text>
                )}
              </VStack>
            </Card>
          </VStack>
        </LayoutContent>
      )}
      footer={(
        <LayoutFooter hasDivider padding={3}>
          <HStack gap={3} vAlign="center" wrap="wrap" paddingInline={3} role="group" aria-label={t('documentTab_pages')}>
            <HStack gap={1} vAlign="center">
              <IconButton label={t('previousPage')} icon={<Icon icon={ChevronLeft} />} size="sm" variant="secondary"
                isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
              <IconButton label={t('nextPage')} icon={<Icon icon={ChevronRight} />} size="sm" variant="secondary"
                isDisabled={page >= total} onClick={() => setPage(page + 1)} />
            </HStack>
            <Text weight="semibold" hasTabularNumbers aria-live="polite">{t('doc.pageOf', { page, total })}</Text>
            <HStack gap={1} vAlign="center">
              <Kbd keys="left" />
              <Kbd keys="right" />
              <Text type="supporting">{t('doc.turnPages')}</Text>
            </HStack>
            <StackItem size="fill" />
            <Code>{mention}</Code>
            <CopyButton text={() => mention} label={t('doc.copyMention')}>{t('doc.copyMention')}</CopyButton>
          </HStack>
        </LayoutFooter>
      )}
    />
  );
}
