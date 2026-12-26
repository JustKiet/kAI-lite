import { useHotkeys } from '@astryxdesign/core/hooks';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { ChatRuns } from '../chat/runs';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import type { Scope } from '../platform/workspace';
import { useShell } from '../shell/store';
import { DocumentView } from './DocumentView';
import { Library } from './Library';
import { isProcessing, libraryKey, type DocumentRecord, type JobRecord } from './records';
import { overlayOpen } from './dock';
import { personalScope } from './scopes';
import { UploadDialog, useUploads } from './Upload';

type Props = { identity: WorkspaceIdentity; logOut: () => void; client: Client; runs: ChatRuns };

const maxJobs = 50;

function savedJobs(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? saved.filter((value): value is string => typeof value === 'string').slice(0, maxJobs) : [];
  } catch { return []; }
}

/** The Documents route: the library at /documents, one document at /documents/:id, and the upload dialog over either. */
export function Documents({ client, runs, identity, logOut }: Props) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { id: param } = useParams();
  const id = param === 'upload' ? undefined : param;
  const [uploadOpen, setUploadOpen] = useState(false);
  const [scopeId, setScopeId] = useState('');
  // The assistant conversation each document has had this session, so reopening a document continues it.
  const [threads, setThreads] = useState<Record<string, string>>({});
  // The list has one of its own. It is kept apart from `threads` so no document's id can ever be its key.
  const [listThread, setListThread] = useState<string>();
  // Upload jobs are remembered per person so their status survives a restart.
  const jobKey = `kai.document-jobs.${identity.profile.id}`;
  const [jobIds, setJobIds] = useState<string[]>(() => savedJobs(jobKey));
  const recordJob = (job: string) => {
    // Written straight away as well: the upload can finish after this screen has been left.
    const next = [job, ...savedJobs(jobKey).filter((value) => value !== job)].slice(0, maxJobs);
    localStorage.setItem(jobKey, JSON.stringify(next));
    setJobIds((ids) => [job, ...ids.filter((value) => value !== job)].slice(0, maxJobs));
  };
  const uploads = useUploads({ client, identity, recordJob });

  const jobs = useQuery({
    queryKey: [...libraryKey, 'jobs', jobIds],
    enabled: jobIds.length > 0,
    queryFn: ({ signal }) => client.ingestionJobs(jobIds, signal) as Promise<JobRecord[]>,
    // A new job changes the key; keep showing the statuses already known until the new answer comes.
    placeholderData: keepPreviousData,
    refetchInterval: (query) => query.state.data?.some((job) => isProcessing(job.status)) ? 2500 : false,
  });
  const jobsBusy = Boolean(jobs.data?.some((job) => isProcessing(job.status)));
  const list = useQuery({
    queryKey: libraryKey,
    queryFn: () => client.documentList() as Promise<DocumentRecord[]>,
    refetchInterval: (query) => jobsBusy || query.state.data?.some((item) => isProcessing(item.status)) ? 2500 : false,
  });
  const polling = jobsBusy || Boolean(list.data?.some((item) => isProcessing(item.status)));

  useEffect(() => {
    if (jobs.data) void cache.invalidateQueries({ queryKey: libraryKey, exact: true });
  }, [cache, jobs.data]);
  useEffect(() => {
    localStorage.setItem(jobKey, JSON.stringify(jobIds));
  }, [jobKey, jobIds]);

  const openUpload = () => {
    // A finished batch starts over with a fresh form; one still sending shows its progress.
    if (uploads.batch && !uploads.busy) uploads.clear();
    setUploadOpen(true);
  };

  // The newest `openUpload`, for the callbacks below that must not change on every render.
  const open = useRef(openUpload);
  open.current = openUpload;

  // The command palette sends people to /documents/upload; that opens the dialog over the library.
  useEffect(() => {
    if (param !== 'upload') return;
    open.current();
    navigate('/documents', { replace: true });
  }, [param, navigate]);

  // ⌘N and ⌘U add documents from anywhere on this screen. ⌘U does nothing under another dialog (a delete confirmation, the command palette).
  useEffect(() => {
    useShell.getState().setNewItem(() => open.current());
    return () => useShell.getState().setNewItem(undefined);
  }, []);
  useHotkeys([{ keys: 'mod+u', allowInInputs: true, isDisabled: uploadOpen, onPress: () => { if (!overlayOpen()) openUpload(); } }]);

  // New files default to where the library is looking, when this person may add documents there.
  const initial = useMemo<Scope>(() => {
    const chosen = identity.scopes.scopes?.find((item) => item.scope_id === scopeId);
    const admin = identity.scopes.org_role === 'ORG_ADMIN';
    if (chosen?.scope_type === 'ORG' && admin) return { visibility: 'ORG' };
    if (chosen?.scope_type === 'GROUP' && (admin || identity.profile.group_memberships?.some(
      (membership) => membership.group_id === chosen.scope_id && membership.role === 'GROUP_ADMIN'))) {
      return { visibility: 'GROUP', group_id: chosen.scope_id };
    }
    return personalScope;
  }, [identity, scopeId]);

  return (
    <>
      {id ? (
        <DocumentView key={id} client={client} runs={runs} identity={identity} logOut={logOut} id={id} thread={threads[id]}
          setThread={(document, thread) => setThreads((now) => ({ ...now, [document]: thread }))} />
      ) : (
        <Library client={client} runs={runs} identity={identity} logOut={logOut} items={list.data} pending={list.isPending}
          failed={list.isError && !list.data} retry={() => void list.refetch()} polling={polling} openUpload={openUpload}
          scopeId={scopeId} setScopeId={setScopeId} thread={listThread} setThread={setListThread} />
      )}
      <UploadDialog identity={identity} isOpen={uploadOpen} onClose={() => setUploadOpen(false)} initial={initial}
        uploads={uploads} jobs={jobs.data ?? []} jobsFailed={jobs.isError} />
    </>
  );
}
