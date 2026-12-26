import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { FileInput } from '@astryxdesign/core/FileInput';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, FileText, X } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { maxFileBytes } from '../chat/uploads';
import { ApiError, type Client, type UploadReservation } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import type { DocumentScope, Scope } from '../platform/workspace';
import { useUntilExited } from '../shell/exit';
import { formatSize } from './format';
import { ScopeLabel, StatusChip, StatusLabel } from './parts';
import { failureOf, libraryKey, maxBatch, stageOf, type JobRecord } from './records';
import { scopeText, uploadPlaces } from './scopes';
import { useText } from './text';

const parallel = 3;
const uploadTimeout = 180_000;

export type UploadPhase = 'waiting' | 'sending' | 'sent' | 'failed';

export interface UploadEntry {
  key: string;
  file: File;
  phase: UploadPhase;
  /** The ingestion job, once the service has the bytes. Its status is read from the polled jobs. */
  jobId?: string;
  error?: 'denied' | 'size' | 'failed';
}

export interface UploadBatch { scope: Scope; entries: UploadEntry[] }

/** Why a file can't be sent at all, found before anything leaves the device. */
const problemOf = (file: File) => !file.size ? 'empty' : file.size > maxFileBytes ? 'tooBig' : undefined;

/**
 * Sends files to the knowledge service: reserve a slot, put the bytes, then confirm so processing starts.
 * It lives above the dialog so closing the dialog doesn't stop an upload, and a failed file can be retried
 * without reserving again when its bytes already arrived.
 */
export function useUploads({ client, identity, recordJob }: {
  client: Client; identity: WorkspaceIdentity; recordJob: (id: string) => void;
}) {
  const cache = useQueryClient();
  const [batch, setBatch] = useState<UploadBatch>();
  const latest = useRef({ client, identity, recordJob });
  latest.current = { client, identity, recordJob };
  const reservations = useRef(new Map<string, { scope: string; value: UploadReservation; uploaded: boolean }>());
  const counter = useRef(0);
  const current = useRef<UploadBatch>(undefined);
  current.current = batch;

  const patch = useCallback((key: string, change: Partial<UploadEntry>) => {
    setBatch((now) => now && { ...now, entries: now.entries.map((entry) => entry.key === key ? { ...entry, ...change } : entry) });
  }, []);

  const send = useCallback(async (entry: UploadEntry, scope: Scope) => {
    const { client: api, identity: who, recordJob: record } = latest.current;
    patch(entry.key, { phase: 'sending', error: undefined });
    try {
      const destination: DocumentScope = {
        scope_type: scope.visibility,
        scope_id: scope.visibility === 'GROUP' ? scope.group_id ?? undefined
          : scope.visibility === 'ORG' ? who.scopes.scopes?.find((item) => item.scope_type === 'ORG')?.scope_id : undefined,
      };
      const fingerprint = JSON.stringify(destination);
      const signal = AbortSignal.timeout(uploadTimeout);
      let reservation = reservations.current.get(entry.key);
      if (!reservation || reservation.scope !== fingerprint) {
        const value = await api.reserveScopedUpload(entry.file, destination, signal);
        reservation = { scope: fingerprint, value, uploaded: false };
        reservations.current.set(entry.key, reservation);
      }
      if (!reservation.uploaded) {
        try { await api.putUpload(reservation.value, entry.file, signal); }
        catch (error) {
          if (error instanceof ApiError && [401, 403, 404].includes(error.status)) reservations.current.delete(entry.key);
          throw error;
        }
        reservation.uploaded = true;
      }
      const { job_id } = reservation.value;
      const job = await api.uploadJob(job_id, signal);
      const confirmed = job.status === 'PENDING' ? await api.confirmUpload(job_id, signal) : job;
      reservations.current.delete(entry.key);
      record(confirmed.job_id);
      patch(entry.key, { phase: 'sent', jobId: confirmed.job_id });
      void cache.invalidateQueries({ queryKey: libraryKey });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      patch(entry.key, { phase: 'failed', error: status === 401 || status === 403 ? 'denied' : status === 413 ? 'size' : 'failed' });
    }
  }, [cache, patch]);

  const start = useCallback((files: File[], scope: Scope) => {
    const id = (counter.current += 1);
    const entries: UploadEntry[] = files.map((file, index) => ({ key: `${id}:${index}:${file.name}`, file, phase: 'waiting' }));
    setBatch({ scope, entries });
    const queue = [...entries];
    const worker = async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) await send(entry, scope);
    };
    void Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker));
  }, [send]);

  const retry = useCallback((key: string) => {
    const now = current.current;
    const entry = now?.entries.find((item) => item.key === key);
    if (now && entry && entry.phase === 'failed') void send(entry, now.scope);
  }, [send]);

  const clear = useCallback(() => setBatch(undefined), []);
  const busy = Boolean(batch?.entries.some((entry) => entry.phase === 'waiting' || entry.phase === 'sending'));
  return { batch, start, retry, busy, clear };
}

export type Uploads = ReturnType<typeof useUploads>;

/** Choose files and who can see them; then, once they are on their way, one row for each with its status. */
export function UploadDialog({ identity, isOpen, onClose, initial, uploads, jobs, jobsFailed }: {
  identity: WorkspaceIdentity;
  isOpen: boolean;
  onClose: () => void;
  /** Where the library is looking now, so the files land where the person is working. */
  initial: Scope;
  uploads: Uploads;
  jobs: JobRecord[];
  jobsFailed: boolean;
}) {
  const t = useText();
  // The dialog is mounted only while it is open (and leaving), so each opening starts from an empty form.
  const present = useUntilExited(isOpen, 240);
  const { batch } = uploads;
  if (!present) return null;
  const sent = batch?.entries.filter((entry) => entry.phase === 'sent').length ?? 0;
  const title = !batch ? t('doc.up.title')
    : uploads.busy ? t('doc.pg.uploading', { count: batch.entries.length })
      : sent ? t('doc.pg.uploaded', { count: sent }) : t('doc.pg.none');
  const onOpenChange = (next: boolean) => { if (!next) onClose(); };
  return (
    <Dialog isOpen={isOpen} onOpenChange={onOpenChange} purpose="form" width={480}>
      {batch
        ? <Progress key="run" identity={identity} batch={batch} title={title} uploads={uploads} jobs={jobs} jobsFailed={jobsFailed} onClose={onClose} />
        : <Choose key="choose" identity={identity} title={title} initial={initial} uploads={uploads} onClose={onClose} />}
    </Dialog>
  );
}

interface Staged { key: string; file: File }

function Choose({ identity, title, initial, uploads, onClose }: {
  identity: WorkspaceIdentity; title: string; initial: Scope; uploads: Uploads; onClose: () => void;
}) {
  const t = useText();
  const intl = useIntl();
  const [staged, setStaged] = useState<Staged[]>([]);
  const [scope, setScope] = useState<Scope>(initial);
  const [over, setOver] = useState(false);
  const places = uploadPlaces(t, identity);
  const place = places.find((item) => item.scope.visibility === scope.visibility && (item.scope.group_id ?? null) === (scope.group_id ?? null)) ?? places[0];

  /** Adds what was picked or dropped to what is already staged, once each, up to one batch. */
  const add = (files: File[]) => {
    setStaged((now) => {
      const known = new Set(now.map((item) => item.key));
      const fresh = files
        .map((file) => ({ key: `${file.name}:${file.size}:${file.lastModified}`, file }))
        .filter((item, index, all) => !known.has(item.key) && all.findIndex((other) => other.key === item.key) === index);
      const next = [...now, ...fresh];
      setOver(next.length > maxBatch);
      return next.slice(0, maxBatch);
    });
  };

  const valid = staged.length > 0 && staged.every((item) => !problemOf(item.file));
  const submit = () => { if (valid) uploads.start(staged.map((item) => item.file), scope); };
  return (
    <Layout
      header={<DialogHeader title={title} onOpenChange={(next) => { if (!next) onClose(); }} />}
      content={(
        <LayoutContent>
          <VStack gap={4}>
            <FileInput
              mode="dropzone"
              isMultiple
              label={t('doc.up.pick')}
              placeholder={t('doc.up.drop')}
              description={t('doc.up.types')}
              value={[]}
              onChange={(files) => add(Array.isArray(files) ? files : files ? [files] : [])}
            />

            {staged.length > 0 && (
              <List aria-label={t('doc.up.files')} density="compact" hasDividers>
                {staged.map(({ key, file }) => {
                  const problem = problemOf(file);
                  return (
                    <ListItem
                      key={key}
                      startContent={<Icon icon={FileText} color="secondary" />}
                      label={file.name}
                      description={problem
                        ? <Problem role="alert">{t(problem === 'empty' ? 'doc.up.empty' : 'doc.up.tooBig')}</Problem>
                        : <Text type="supporting">{formatSize(intl, file.size)}</Text>}
                      endContent={(
                        <IconButton
                          label={t('doc.up.remove', { name: file.name })}
                          icon={<Icon icon={X} />}
                          size="sm"
                          variant="ghost"
                          onClick={() => { setStaged((now) => now.filter((item) => item.key !== key)); setOver(false); }}
                        />
                      )}
                    />
                  );
                })}
              </List>
            )}
            {over && <Text type="supporting" role="status">{t('doc.up.many', { count: maxBatch })}</Text>}

            <Selector
              label={t('doc.up.who')}
              value={place.id}
              options={places.map((item) => ({ value: item.id, label: item.label }))}
              onChange={(value) => setScope(places.find((item) => item.id === value)?.scope ?? scope)}
            />
          </VStack>
        </LayoutContent>
      )}
      footer={(
        <LayoutFooter>
          <HStack gap={2} hAlign="end">
            <Button label={t('cancel')} variant="secondary" onClick={onClose} />
            <Button label={t('doc.up.submit')} variant="primary" isDisabled={!valid} onClick={submit} />
          </HStack>
        </LayoutFooter>
      )}
    />
  );
}

/** A problem with a file, in a line of its own: a red mark and the words. */
function Problem({ role, children }: { role?: 'alert'; children: string }) {
  return (
    <HStack gap={2} vAlign="center">
      <Icon icon={CircleAlert} size="sm" color="error" />
      <Text type="supporting" role={role}>{children}</Text>
    </HStack>
  );
}

function Progress({ identity, batch, title, uploads, jobs, jobsFailed, onClose }: {
  identity: WorkspaceIdentity; batch: UploadBatch; title: string; uploads: Uploads; jobs: JobRecord[]; jobsFailed: boolean; onClose: () => void;
}) {
  const t = useText();
  const label = scopeText(t, identity, batch.scope);
  const anySent = batch.entries.some((entry) => entry.phase === 'sent');
  return (
    <Layout
      header={<DialogHeader title={title} onOpenChange={(next) => { if (!next) onClose(); }} />}
      content={(
        <LayoutContent>
          <VStack gap={4}>
            <ScopeLabel type={batch.scope.visibility} label={label} />
            <List aria-label={t('doc.pg.list')} density="compact" hasDividers>
              {batch.entries.map((entry) => (
                <Row key={entry.key} entry={entry} job={jobs.find((job) => job.job_id === entry.jobId)}
                  retry={() => uploads.retry(entry.key)} close={onClose} />
              ))}
            </List>
            {jobsFailed && <Banner status="warning" title={t('uploadStatusUnavailable')} role="alert" />}
            {/* Spoken once the first file is with the service: the rows say the rest. */}
            <VisuallyHidden role="status">{anySent ? t('documentQueued') : ''}</VisuallyHidden>
            <Text type="supporting">{t('doc.pg.note')}</Text>
          </VStack>
        </LayoutContent>
      )}
      footer={(
        <LayoutFooter>
          <HStack gap={2} hAlign="end">
            <Button label={t('close')} variant="secondary" onClick={onClose} />
          </HStack>
        </LayoutFooter>
      )}
    />
  );
}

function Row({ entry, job, retry, close }: { entry: UploadEntry; job?: JobRecord; retry: () => void; close: () => void }) {
  const t = useText();
  const stage = entry.phase === 'sent' ? stageOf(job?.status ?? 'QUEUED') : undefined;
  const failedJob = stage === 'failed';
  const failedSend = entry.phase === 'failed';
  const line = failedSend
    ? t(entry.error === 'denied' ? 'doc.pg.denied' : entry.error === 'size' ? 'doc.up.tooBig' : 'doc.pg.uploadFailed')
    : failedJob ? t(`doc.err.${failureOf(job?.error)}`) : undefined;
  return (
    <ListItem
      startContent={<Icon icon={FileText} color="secondary" />}
      label={entry.file.name}
      align="first-line"
      description={entry.phase === 'sending' ? <ProgressBar label={t('doc.pg.sending')} isLabelHidden isIndeterminate />
        : line ? <Problem role={failedSend ? 'alert' : undefined}>{line}</Problem> : undefined}
      endContent={(
        <HStack gap={2} vAlign="center">
          {entry.phase === 'waiting' && <StatusChip stage="waiting" />}
          {entry.phase === 'sending' && <StatusLabel variant="accent" label={t('doc.pg.sending')} isPulsing />}
          {failedSend && <StatusChip stage="failed" />}
          {stage && <StatusChip stage={stage} />}
          {failedSend && <Button label={t('doc.pg.retry')} variant="ghost" size="sm" onClick={retry} />}
          {stage === 'ready' && job?.document_id && (
            <Button label={t('doc.pg.open')} aria-label={t('doc.pg.openAria', { name: entry.file.name })} variant="ghost" size="sm"
              href={`/documents/${encodeURIComponent(job.document_id)}`} onClick={close} />
          )}
        </HStack>
      )}
    />
  );
}
