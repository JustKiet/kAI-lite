import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Link } from '@astryxdesign/core/Link';
import { pixel } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, SearchX, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useFormat } from '../../documents/format';
import { StatusChip } from '../../documents/parts';
import { failureOf, isProcessing, libraryKey, stageOf, titleOf, type DocumentRecord, type JobRecord } from '../../documents/records';
import { UploadDialog, useUploads } from '../../documents/Upload';
import type { Scope } from '../../platform/workspace';
import { useShell } from '../../shell/store';
import { toast } from '../../shell/toast';
import { formatBytes, useText } from '../../workspace/text';
import { useAdmin, useAttempt } from '../context';
import { documentsIn, type Place } from '../data';
import { DataTable, fill } from '../DataTable';
import { pageOf, personName } from '../model';
import { Confirm, Dash, Filter, Intro, RowAction, SearchBox, includes, useTarget } from '../parts';
import { Loaded, usePlaceName } from './frame';

const pageSize = 8;
const maxJobs = 50;
type View = 'all' | 'processing' | 'failed';

/** Upload jobs are remembered per person (the Documents screen reads the same list), so their status survives a restart. */
function savedJobs(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? saved.filter((value): value is string => typeof value === 'string').slice(0, maxJobs) : [];
  } catch { return []; }
}

const sizeText = (bytes: number) => formatBytes(bytes).replace('.0 ', ' ');

/**
 * Documents shared with the organization or one group (AdminKnowledge). Identity does not list a group's documents to
 * organization admins who are not in the group, and uploading to a group needs membership too: say so, do not show an
 * empty list as if nothing were there.
 */
export function KnowledgeTab({ place }: { place: Place }) {
  const t = useText();
  const format = useFormat();
  const cache = useQueryClient();
  const { client, identity, access, dir, shared } = useAdmin();
  const attempt = useAttempt();
  const [view, setView] = useState<View>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [uploadOpen, setUploadOpen] = useState(false);
  const removal = useTarget<DocumentRecord>();
  const name = usePlaceName(place);

  const memberships = identity.profile.group_memberships ?? [];
  const inGroup = place.kind === 'group' && memberships.some((membership) => membership.group_id === place.id);
  const groupAdmin = place.kind === 'group' && access.adminGroupIds.includes(place.id);
  const sees = place.kind === 'org' || inGroup;
  const canUpload = place.kind === 'org' ? access.orgAdmin : groupAdmin || (access.orgAdmin && inGroup);
  const scope: Scope = place.kind === 'org' ? { visibility: 'ORG' } : { visibility: 'GROUP', group_id: place.id };

  const jobKey = `kai.document-jobs.${identity.profile.id}`;
  const [jobIds, setJobIds] = useState<string[]>(() => savedJobs(jobKey));
  const recordJob = (job: string) => {
    // Written straight away as well: the upload can finish after this screen has been left.
    localStorage.setItem(jobKey, JSON.stringify([job, ...savedJobs(jobKey).filter((value) => value !== job)].slice(0, maxJobs)));
    setJobIds((ids) => [job, ...ids.filter((value) => value !== job)].slice(0, maxJobs));
  };
  const uploads = useUploads({ client, identity, recordJob });
  const jobs = useQuery({
    queryKey: [...libraryKey, 'jobs', jobIds],
    enabled: jobIds.length > 0,
    queryFn: ({ signal }) => client.ingestionJobs(jobIds, signal) as Promise<JobRecord[]>,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => query.state.data?.some((job) => isProcessing(job.status)) ? 2500 : false,
  });
  useEffect(() => {
    if (jobs.data) void cache.invalidateQueries({ queryKey: libraryKey, exact: true });
  }, [cache, jobs.data]);

  const openUpload = () => {
    // A finished batch starts over with a fresh form; one still sending shows its progress.
    if (uploads.batch && !uploads.busy) uploads.clear();
    setUploadOpen(true);
  };

  // Ctrl+N uploads a document from this tab, where the person may.
  useEffect(() => {
    if (!canUpload) return;
    useShell.getState().setNewItem(openUpload);
    return () => useShell.getState().setNewItem(undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUpload, uploads.batch, uploads.busy]);

  const items = useMemo(() => documentsIn(shared.documents.data, place)
    .sort((a, b) => (Date.parse(b.updated_at ?? b.created_at ?? '') || 0) - (Date.parse(a.updated_at ?? a.created_at ?? '') || 0)),
  [shared.documents.data, place]);
  const processing = items.filter((item) => isProcessing(item.status)).length;
  const failed = items.filter((item) => stageOf(item.status) === 'failed').length;
  const who = (id?: string) => {
    const person = id ? dir.members.find((member) => member.user_id === id) : undefined;
    return person ? personName(person) : undefined;
  };
  const rows = items.filter((item) => (view === 'all' || (view === 'processing' ? isProcessing(item.status) : stageOf(item.status) === 'failed'))
    && includes(search, titleOf(item), item.original_filename, who(item.owner_user_id)));
  const paged = pageOf(rows, page, pageSize);
  const filtering = view !== 'all' || search.trim() !== '';
  const clear = () => { setView('all'); setSearch(''); setPage(1); };

  return (
    <>
      <VStack gap={6}>
        <Intro text={t('ad.knowledge.intro', { name })}>
          <Button label={t('ad.knowledge.upload')} variant="primary" icon={<Icon icon={Upload} />} isDisabled={!canUpload}
            endContent={canUpload ? <Kbd keys="mod+n" /> : undefined} onClick={openUpload} />
        </Intro>
        {!sees && <Banner status="info" title={t('ad.knowledge.hiddenTitle')} description={t('ad.knowledge.hiddenText', { name })} />}
        {!canUpload && sees && <Text type="supporting" color="secondary">{t(place.kind === 'org' ? 'ad.knowledge.uploadOrg' : 'ad.knowledge.uploadGroup')}</Text>}
        {processing > 0 && <Banner status="info" title={t('ad.knowledge.updating', { count: processing })} />}

        <Loaded query={shared.documents}>
          <VStack gap={3}>
            {items.length > 0 && (
              <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
                <Filter<View> label={t('ad.filter.status')} value={view} onChange={(next) => { setView(next); setPage(1); }} items={[
                  { id: 'all', label: t('ad.filter.all'), count: items.length },
                  { id: 'processing', label: t('ad.filter.processing'), count: processing },
                  { id: 'failed', label: t('ad.filter.failed'), count: failed },
                ]} />
                <SearchBox label={t('ad.search.knowledge')} value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
              </HStack>
            )}
            <DataTable label={t('ad.knowledge.table')} rows={paged.rows} rowKey={(item) => item.id}
              paging={{ page: paged.page, pageSize, total: paged.total, onPage: setPage, label: t('ad.paging') }}
              empty={!sees || !items.length ? (
                <EmptyState headingLevel={3} isCompact icon={<Icon icon={FileText} size="lg" />} title={t(!sees ? 'ad.knowledge.notListed' : 'ad.knowledge.none')} />
              ) : (
                <EmptyState headingLevel={3} isCompact icon={<Icon icon={SearchX} size="lg" />} title={t('ad.knowledge.noMatch')}
                  actions={filtering ? <Button label={t('ad.filter.clear')} variant="secondary" onClick={clear} /> : undefined} />
              )}
              columns={[
                {
                  id: 'name', label: t('ad.col.name'), width: fill(144),
                  cell: (item) => {
                    const stage = stageOf(item.status);
                    const kind = (item.document_type ?? item.original_filename.split('.').at(-1) ?? '').toUpperCase();
                    const detail = stage === 'failed' ? t(`doc.err.${failureOf(item.ingestion?.error)}`) : kind;
                    return (
                      <VStack gap={1}>
                        <Link href={`/documents/${encodeURIComponent(item.id)}`} color="primary" weight="medium">{titleOf(item)}</Link>
                        {detail && <Text type="supporting" color="secondary">{detail}</Text>}
                      </VStack>
                    );
                  },
                },
                { id: 'status', label: t('ad.col.status'), width: pixel(112), cell: (item) => <StatusChip stage={stageOf(item.status)} /> },
                {
                  id: 'by', label: t('ad.col.uploadedBy'), width: fill(88),
                  cell: (item) => { const by = who(item.owner_user_id); return by ? <Text color="secondary">{by}</Text> : <Dash />; },
                },
                { id: 'size', label: t('ad.col.size'), width: pixel(88), align: 'end', cell: (item) => <Text color="secondary" hasTabularNumbers>{sizeText(item.size_bytes)}</Text> },
                {
                  id: 'updated', label: t('ad.col.updated'), width: pixel(96), align: 'end',
                  cell: (item) => {
                    const ago = format.ago(item.updated_at ?? item.created_at);
                    return ago ? <Text color="secondary" hasTabularNumbers>{ago}</Text> : <Dash />;
                  },
                },
                {
                  id: 'actions', srLabel: t('ad.col.actions'), width: pixel(120), align: 'end',
                  cell: (item) => item.can_manage !== false
                    ? <RowAction name={t('ad.row.delete', { name: titleOf(item) })} onClick={() => removal.show(item)}>{t('ad.delete')}</RowAction>
                    : null,
                },
              ]} />
          </VStack>
        </Loaded>
      </VStack>

      <UploadDialog identity={identity} isOpen={uploadOpen} onClose={() => setUploadOpen(false)} initial={scope}
        uploads={uploads} jobs={jobs.data ?? []} jobsFailed={jobs.isError} />

      <Confirm isOpen={removal.open} onClose={removal.hide}
        title={t('ad.delete.title', { name: removal.target ? titleOf(removal.target) : '' })} description={t('ad.knowledge.deleteText')}
        confirmLabel={t('ad.knowledge.deleteConfirm')} error={t('ad.delete.failed')}
        onConfirm={() => attempt(async () => {
          if (!removal.target) return;
          await client.deleteDocument(removal.target.id);
          await cache.invalidateQueries({ queryKey: libraryKey });
          toast({ tone: 'success', title: t('ad.delete.done', { name: titleOf(removal.target) }) });
        }, t('ad.delete.failed'))} />
    </>
  );
}
