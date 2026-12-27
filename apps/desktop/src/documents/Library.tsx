import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useHotkeys } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { LayoutContent } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import {
  Table, pixel, proportional, useTablePagination, useTableSortable,
  type TableColumn, type TablePlugin, type TableSortState,
} from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useQuery } from '@tanstack/react-query';
import { FileText, Files, Search, SearchX, Upload } from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNavigate } from 'react-router';
import { Chat } from '../chat/Chat';
import type { ChatRuns } from '../chat/runs';
import type { ChatQuery, Client } from '../platform/client';
import type { Profile, WorkspaceIdentity } from '../platform/session';
import { PageHeader, Screen } from '../shell/Page';
import { AssistantDrawer, AssistantPanel, assistantKeys, overlayOpen, useAssistantDock } from './dock';
import { formatSize, kindLabel, timestamp, useFormat } from './format';
import { StatusChip, useScopeLabel } from './parts';
import { isProcessing, libraryContext, libraryKey, stageOf, titleOf, type DocumentRecord } from './records';
import { scopeIcon, scopeText } from './scopes';
import { useText } from './text';
import { modKey } from '../shell/preferences';
import { Appear } from '../shell/Appear';

const pageSize = 8;
/**
 * The list assistant's pending run key. A document's is `document:<id>`, so the two can never meet, and its thread is
 * kept in its own slot (`Documents`), not among the documents' threads.
 */
export const listPendingKey = 'documents:library';

type SortKey = 'name' | 'pages' | 'updated';
const isSortKey = (key: unknown): key is SortKey => key === 'name' || key === 'pages' || key === 'updated';

type Row = { id: string; item: DocumentRecord } & Record<string, unknown>;

export function Library({ client, runs, identity, logOut, items, pending, failed, retry, polling, openUpload, scopeId, setScopeId, thread, setThread }: {
  client: Client;
  runs: ChatRuns;
  identity: WorkspaceIdentity;
  logOut: () => void;
  items?: DocumentRecord[];
  pending: boolean;
  failed: boolean;
  retry: () => void;
  /** Something is being processed, so the lists reload on their own. */
  polling: boolean;
  openUpload: () => void;
  /** Which place the list is limited to; empty is every document. Kept above so the upload dialog can start from it. */
  scopeId: string;
  setScopeId: (id: string) => void;
  /** The assistant conversation the list has had this session, kept above so leaving for a document and coming back continues it. */
  thread?: string;
  setThread: (id: string) => void;
}) {
  const t = useText();
  const intl = useIntl();
  const navigate = useNavigate();
  const format = useFormat();
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState<'processing' | 'failed'>();
  const [sort, setSort] = useState<TableSortState>([{ sortKey: 'updated', direction: 'descending' }]);
  const [page, setPage] = useState(1);
  const [now, setNow] = useState(() => Date.now());
  const dock = useAssistantDock();

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const scope = identity.scopes.scopes?.find((item) => item.scope_id === scopeId);
  const scoped = useQuery({
    queryKey: [...libraryKey, 'scope', scopeId], enabled: Boolean(scope),
    queryFn: () => client.documentList({
      scope_type: scope!.scope_type,
      scope_id: scope!.scope_type === 'PERSONAL' ? undefined : scope!.scope_id,
    }),
    refetchInterval: polling ? 2500 : false,
  });
  const base = useMemo(
    () => (scope ? scoped.data : items) as DocumentRecord[] | undefined,
    [scope, scoped.data, items],
  );
  const scopeLabel = useScopeLabel(client, identity, base ?? []);

  const totals = useMemo(() => {
    const rows = base ?? [];
    return {
      all: rows.length,
      ready: rows.filter((item) => stageOf(item.status) === 'ready').length,
      processing: rows.filter((item) => isProcessing(item.status)).length,
      failed: rows.filter((item) => item.status === 'FAILED').length,
      pages: rows.reduce((sum, item) => sum + (item.total_pages ?? 0), 0),
    };
  }, [base]);

  const [primary] = sort;
  const sortKey: SortKey = isSortKey(primary?.sortKey) ? primary.sortKey : 'updated';
  const direction = primary?.direction ?? 'descending';
  const rows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    const matching = (base ?? []).filter((item) => (
      (!term || [item.title, item.original_filename].some((name) => name.toLocaleLowerCase().includes(term)))
      && (only === 'processing' ? isProcessing(item.status) : only === 'failed' ? item.status === 'FAILED' : true)
    ));
    const sign = direction === 'ascending' ? 1 : -1;
    const locale = intl.locale;
    const value: Record<SortKey, (a: DocumentRecord, b: DocumentRecord) => number> = {
      name: (a, b) => titleOf(a).localeCompare(titleOf(b), locale, { sensitivity: 'base', numeric: true }),
      pages: (a, b) => (a.total_pages ?? -1) - (b.total_pages ?? -1),
      updated: (a, b) => (timestamp(a.updated_at ?? a.created_at) ?? 0) - (timestamp(b.updated_at ?? b.created_at) ?? 0),
    };
    return [...matching].sort((a, b) => sign * value[sortKey](a, b) || titleOf(a).localeCompare(titleOf(b), locale));
  }, [base, search, only, sortKey, direction, intl.locale]);

  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pageCount);
  const shown = useMemo(() => rows.slice((current - 1) * pageSize, current * pageSize), [rows, current]);
  const tableRows = useMemo<Row[]>(() => shown.map((item) => ({ id: item.id, item })), [shown]);
  const filtering = Boolean(search.trim() || only);
  const waiting = pending || (Boolean(scope) && scoped.isPending);
  const broken = failed || (Boolean(scope) && scoped.isError && !scoped.data);
  const number = (value: number) => intl.formatNumber(value);

  const options = [
    { id: 'all', label: t('doc.scope.all'), type: undefined as string | undefined },
    ...(identity.scopes.scopes ?? []).map((item) => ({
      id: item.scope_id, type: item.scope_type,
      label: scopeText(t, identity, { visibility: item.scope_type, group_id: item.scope_id }),
    })),
  ];
  const chosen = options.find((option) => option.id === (scope ? scopeId : 'all')) ?? options[0];

  // The assistant beside the list. It is offered once there is a list to ask about.
  const canAsk = !broken && !waiting && (items?.length ?? 0) > 0;
  const assistant = dock.open;
  // The shortcut stays on while the panel is open so it can always be closed, and stays quiet under a dialog (upload, delete, ⌘K).
  useHotkeys([{
    keys: assistantKeys,
    allowInInputs: true,
    isDisabled: !(canAsk || assistant),
    onPress: () => { if (!overlayOpen()) dock.toggle(!assistant); },
  }]);
  const heading = t('workspaceDocuments');
  const context = useMemo(() => libraryContext(heading, {
    scope: { label: chosen.label, type: chosen.type },
    counts: base ? { documents: totals.all, ready: totals.ready, processing: totals.processing, failed: totals.failed, pages: totals.pages } : undefined,
    search, only, matching: rows.length, sort: { by: sortKey, direction }, rows: shown,
  }), [heading, chosen.label, chosen.type, base, totals, search, only, rows.length, sortKey, direction, shown]);
  // What the person is looking at: the documents the search and the status filter leave.
  const contextLabel = t('doc.assistant.context', { count: base ? number(rows.length) : '…' });

  function clear() {
    setSearch('');
    setOnly(undefined);
    setPage(1);
  }

  // The first press on a new column sorts the way the column reads best: names A to Z, the rest newest and largest first.
  const sortPlugin = useTableSortable<Row>({
    sort,
    onSortChange: (next) => {
      const [entry] = next;
      if (!entry) return;
      setSort([entry.sortKey === sortKey ? entry : { sortKey: entry.sortKey, direction: entry.sortKey === 'name' ? 'ascending' : 'descending' }]);
      setPage(1);
    },
    allowUnsortedState: false,
  });
  const pagination = useTablePagination<Row>({
    page: current, onPageChange: setPage, totalItems: rows.length, pageSize, variant: 'count', align: 'end', label: t('doc.paging'),
  });
  // A name is a real link, so the keyboard, a screen reader and "open in a new tab" all work. Pressing anywhere else on the
  // row opens it as well, as the whole row always did for a pointer.
  const tableLabel = t('doc.table');
  const rowPlugin = useMemo<TablePlugin<Row>>(() => ({
    rowModel: 'flat',
    transformTable: (props) => ({ ...props, htmlProps: { ...props.htmlProps, 'aria-label': tableLabel } }),
    transformBodyRow: (props, row) => ({
      ...props,
      htmlProps: {
        ...props.htmlProps,
        style: { ...props.htmlProps.style, cursor: 'pointer' },
        onClick: (event) => {
          props.htmlProps.onClick?.(event);
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          if ((event.target as HTMLElement).closest('a, button')) return;
          if (window.getSelection()?.toString()) return;
          navigate(`/documents/${encodeURIComponent(row.id)}`);
        },
      },
    }),
  }), [navigate, tableLabel]);

  const columns = useMemo<TableColumn<Row>[]>(() => [
    {
      key: 'name', header: t('doc.col.name'), width: proportional(3, { minWidth: 216 }), sortable: true,
      renderCell: ({ item }) => (
        <VStack gap={1}>
          <Link href={`/documents/${encodeURIComponent(item.id)}`} color="primary" weight="medium" maxLines={1}>{titleOf(item)}</Link>
          <Text type="supporting" maxLines={1}>{[kindLabel(item.original_filename, item.content_type), formatSize(intl, item.size_bytes)].join(' · ')}</Text>
        </VStack>
      ),
    },
    { key: 'status', header: t('doc.col.status'), width: pixel(152), renderCell: ({ item }) => <StatusChip stage={stageOf(item.status)} /> },
    {
      key: 'scope', header: t('doc.col.visible'), width: proportional(2, { minWidth: 144 }),
      renderCell: ({ item }) => <Text color="secondary" maxLines={1}>{scopeLabel(item)}</Text>,
    },
    {
      key: 'pages', header: t('doc.col.pages'), width: pixel(96), align: 'end', sortable: true,
      renderCell: ({ item }) => <Text hasTabularNumbers color="secondary">{item.total_pages ? number(item.total_pages) : '—'}</Text>,
    },
    {
      key: 'updated', header: t('doc.col.updated'), width: pixel(128), align: 'end', sortable: true,
      renderCell: ({ item }) => {
        const changed = item.updated_at ?? item.created_at;
        return (
          <Tooltip content={format.dateTime(changed) ?? '—'}>
            <Text color="secondary" hasTabularNumbers>{format.ago(changed, now) ?? '—'}</Text>
          </Tooltip>
        );
      },
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t, intl, scopeLabel, format, now]);

  const failedList = broken ? (
    <Banner status="error" title={t('doc.listFailed')}
      endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={() => { retry(); if (scope) void scoped.refetch(); }} />} />
  ) : undefined;

  const body = failedList ?? (!waiting && (items?.length ?? 0) === 0 ? (
    <EmptyState headingLevel={2} icon={<Icon icon={FileText} size="lg" />} title={t('doc.empty.title')} description={t('doc.empty.text')}
      actions={<Button label={t('doc.upload')} variant="primary" icon={<Icon icon={Upload} />} onClick={openUpload} />} />
  ) : (
    <VStack gap={6}>
      {polling && totals.processing > 0 && (
        <Banner status="info" title={t('doc.banner.title', { count: totals.processing })} description={t('doc.banner.text')} />
      )}

      <MetadataList columns={5} label={{ position: 'top' }} aria-label={t('doc.stats')}>
        {([
          ['doc.stat.documents', totals.all], ['doc.stat.ready', totals.ready], ['doc.stat.processing', totals.processing],
          ['doc.stat.failed', totals.failed], ['doc.stat.pages', totals.pages],
        ] as const).map(([label, value]) => (
          <MetadataListItem key={label} label={t(label)}>
            {waiting ? <Skeleton width={40} height={16} /> : <Text hasTabularNumbers weight="semibold">{number(value)}</Text>}
          </MetadataListItem>
        ))}
      </MetadataList>

      <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap" role="group" aria-label={t('doc.filters')}>
        <HStack gap={3} vAlign="center" wrap="wrap">
          <Selector
            variant="secondary"
            label={t('visibility')}
            isLabelHidden
            value={chosen.id}
            options={options.map((option) => ({
              value: option.id, label: option.label, icon: <Icon icon={option.type ? scopeIcon(option.type) : Files} />,
            }))}
            renderValue={(option) => (
              <Text>{t('doc.visibleTo', { scope: String(option.label), count: base && !waiting ? number(base.length) : '…' })}</Text>
            )}
            onChange={(value) => { setScopeId(!value || value === 'all' ? '' : value); setPage(1); }}
          />
          {(totals.processing > 0 || totals.failed > 0 || only) && (
            <SegmentedControl label={t('doc.filters')} value={only ?? 'all'}
              onChange={(value) => { setOnly(value === 'all' ? undefined : value as 'processing' | 'failed'); setPage(1); }}>
              <SegmentedControlItem value="all" label={t('doc.filter.all')} />
              {(totals.processing > 0 || only === 'processing') && (
                <SegmentedControlItem value="processing" label={t('doc.filter.processing', { count: number(totals.processing) })} />
              )}
              {(totals.failed > 0 || only === 'failed') && (
                <SegmentedControlItem value="failed" label={t('doc.filter.failed', { count: number(totals.failed) })} />
              )}
            </SegmentedControl>
          )}
        </HStack>
        <TextInput
          type="search"
          label={t('searchDocuments')}
          isLabelHidden
          placeholder={t('searchDocuments')}
          startIcon={<Icon icon={Search} />}
          hasClear
          width={280}
          value={search}
          onChange={(value) => { setSearch(value); setPage(1); }}
        />
      </HStack>

      {waiting ? (
        <VStack gap={2} role="status" aria-busy="true" aria-label={t('loading')}>
          {[0, 1, 2, 3, 4, 5].map((index) => <Skeleton key={index} index={index} height={48} />)}
        </VStack>
      ) : shown.length === 0 ? (
        <EmptyState headingLevel={2} icon={<Icon icon={SearchX} size="lg" />} title={t('doc.empty.filtered')} description={t('doc.empty.filteredText')}
          actions={filtering ? <Button label={t('doc.clearFilters')} variant="secondary" onClick={clear} /> : undefined} />
      ) : (
        <Table<Row>
          data={tableRows}
          columns={columns}
          idKey="id"
          density="balanced"
          hasHover
          textOverflow="truncate"
          rowIndexStart={(current - 1) * pageSize + 1}
          rowCount={rows.length}
          plugins={{ sort: sortPlugin, pagination, rows: rowPlugin }}
        />
      )}
    </VStack>
  ));

  return (
    <>
      <Screen
        ref={dock.screen}
        header={(
          <PageHeader title={heading} extra={items ? number(items.length) : undefined}>
            <Appear shown={canAsk && !assistant}>
              <Button ref={dock.opener} label={t('openAssistant')} variant="secondary" endContent={<Kbd keys={`${assistantKeys}`} />}
                onClick={() => dock.toggle(true)} />
            </Appear>
            <Button label={t('doc.upload')} variant="primary" icon={<Icon icon={Upload} />} endContent={<Kbd keys="mod+u" />} onClick={openUpload} />
          </PageHeader>
        )}
        content={<LayoutContent padding={6}>{body}</LayoutContent>}
        end={dock.narrow ? undefined : (
          <AssistantPanel dock={dock}>
            <ListAssistant client={client} runs={runs} profile={identity.profile} logOut={logOut} thread={thread} setThread={setThread}
              context={context} label={contextLabel} close={() => dock.toggle(false)} />
          </AssistantPanel>
        )}
      />
      {dock.narrow && (
        <AssistantDrawer dock={dock}>
          <ListAssistant client={client} runs={runs} profile={identity.profile} logOut={logOut} thread={thread} setThread={setThread}
            context={context} label={contextLabel} close={() => dock.toggle(false)} />
        </AssistantDrawer>
      )}
    </>
  );
}

/**
 * The chat docked beside the list. It carries what the list is showing as page context, and no document
 * mention: the agent searches as it always does, and the person can @-mention a document themselves. Memoised so the
 * list's own re-renders (polling, the clock, typing in the search box) don't redraw the conversation.
 */
const ListAssistant = memo(function ListAssistant({ client, runs, profile, logOut, thread, setThread, context, label, close }: {
  client: Client;
  runs: ChatRuns;
  profile: Profile;
  logOut: () => void;
  thread?: string;
  setThread: (id: string) => void;
  context: NonNullable<ChatQuery['page_context']>;
  label: string;
  close: () => void;
}) {
  return (
    <Chat client={client} runs={runs} profile={profile} logOut={logOut}
      embedded={{
        conversationId: thread,
        pendingKey: listPendingKey,
        context,
        contextLabel: label,
        onThread: setThread,
        onClose: close,
        closeKeys: [modKey, 'J'],
      }} />
  );
});
