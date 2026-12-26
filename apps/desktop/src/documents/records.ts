import type { ChatQuery, DocumentItem, IngestionJob } from '../platform/client';
import type { DocumentChunk } from '../platform/workspace';

/**
 * What the knowledge service sends beyond the fields `platform/client.ts` types (see `svc-knowledge/api/schemas.py`).
 * The widening lives here so the platform request shapes stay untouched.
 */
export interface DocumentRecord extends DocumentItem {
  created_at?: string | null;
  document_type?: string | null;
  owner_user_id?: string;
  ingestion?: {
    job_id: string;
    status: string;
    error?: string | null;
    chunk_count?: number | null;
    completed_at?: string | null;
  } | null;
}

export interface JobRecord extends IngestionJob {
  error?: string | null;
  chunk_count?: number | null;
}

/** What a person sees: the service's eight job states folded into six. */
export type Stage = 'waiting' | 'queued' | 'indexing' | 'summarizing' | 'ready' | 'failed';

const finished = ['PENDING', 'COMPLETED', 'FAILED'];

/** Work is still running on the service: queued, reading, chunking, embedding or summarizing. */
export const isProcessing = (status?: string | null) => Boolean(status) && !finished.includes(status!);

/** A document with no job on record was indexed before jobs were kept, so it is ready. */
export function stageOf(status?: string | null): Stage {
  if (!status || status === 'COMPLETED') return 'ready';
  if (status === 'FAILED') return 'failed';
  if (status === 'PENDING') return 'waiting';
  if (status === 'QUEUED') return 'queued';
  if (status === 'SUMMARIZING') return 'summarizing';
  return 'indexing';
}

export const isReady = (item: Pick<DocumentItem, 'status'>) => !item.status || item.status === 'COMPLETED';

/** A document without a title is shown by its file name. */
export const titleOf = (item: Pick<DocumentItem, 'title' | 'original_filename'>) => item.title || item.original_filename;

/** The first `length` characters, never cutting an emoji or other surrogate pair in half. */
export const clip = (text: string, length: number) => Array.from(text).slice(0, length).join('');

/** The Markdown header splitter stores `H1`..`H4` on each chunk: "3 Findings › 3.1 Overview". */
export function chunkPath(chunk: Pick<DocumentChunk, 'metadata'>): string {
  const metadata = chunk.metadata;
  if (!metadata) return '';
  return ['H1', 'H2', 'H3', 'H4']
    .map((level) => metadata[level])
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .map((value) => value.trim())
    .join(' › ');
}

export type Failure = 'noText' | 'scan' | 'unsupported' | 'limit' | 'queue' | 'timeout' | 'generic';

/**
 * The service records the raw reason a job failed. Known reasons become plain advice; anything else is not shown
 * as it is, because it can be an internal exception message.
 */
export function failureOf(reason?: string | null): Failure {
  const text = (reason ?? '').toLowerCase();
  if (!text) return 'generic';
  if (text.includes('scanned')) return 'scan';
  if (text.includes('no text') || text.includes('empty document')) return 'noText';
  if (text.includes('unsupported file type')) return 'unsupported';
  if (text.includes('upload limit') || text.includes('too large')) return 'limit';
  if (text.includes('could not queue')) return 'queue';
  if (text.includes('took longer')) return 'timeout';
  return 'generic';
}

/** A document whose pages are Markdown (everything the extractor converts) as opposed to plain PDF or text. */
export function readsAsMarkdown(item: Pick<DocumentRecord, 'document_type' | 'original_filename'>) {
  const type = (item.document_type ?? item.original_filename.split('.').at(-1) ?? '').toLowerCase();
  return !['pdf', 'txt', 'text', 'log'].includes(type);
}

/** `@"Supplier audit 2026"`, `@"Supplier audit 2026":4`: what the chat composer reads as a mention. */
export function mentionText(title: string, page?: number) {
  const name = title.replaceAll('"', '').trim() || 'document';
  return `@"${name}"${page ? `:${page}` : ''}`;
}

/** What the library is showing, for the assistant beside it. */
export interface LibraryView {
  /** The place the list is limited to, in words ("All documents", "Group · Procurement"). */
  scope: { label: string; type?: string };
  /** Totals for that place. Absent while the list is still loading. */
  counts?: { documents: number; ready: number; processing: number; failed: number; pages: number };
  search: string;
  only?: 'processing' | 'failed';
  /** How many documents the search and the status filter leave. */
  matching: number;
  sort: { by: string; direction: 'ascending' | 'descending' };
  /** The rows on the current page. */
  rows: Pick<DocumentRecord, 'id' | 'title' | 'original_filename' | 'status' | 'total_pages'>[];
}

const maxOnScreen = 10;

/**
 * What the library tells the agent about itself: the Documents screen, the place it is limited to, the totals, the
 * filters and the rows on screen. The service reads this as a hint for ambiguous questions ("which of these failed")
 * and caps it (summary 4,000 characters, data about 4,000). It is not a filter: the agent still searches every
 * document the person can see, because neither the chat query nor its document search takes a scope.
 */
export function libraryContext(title: string, view: LibraryView): NonNullable<ChatQuery['page_context']> {
  const { scope, counts, search, only, matching, sort, rows } = view;
  const term = clip(search.trim(), 100);
  const filters = [term && `the search “${term}”`, only && `only ${only} documents`].filter(Boolean).join(' and ');
  const summary = [
    'The Documents screen: the library of uploaded documents.',
    `Visible to: ${scope.label}.`,
    counts
      ? `${counts.documents} documents there: ${counts.ready} ready, ${counts.processing} processing, ${counts.failed} failed; ${counts.pages} pages in all.`
      : 'The list is still loading.',
    filters ? `Filtered by ${filters}: ${matching} match.` : '',
    rows.length ? `${rows.length} are on screen now (data.on_screen), sorted by ${sort.by}, ${sort.direction}.` : '',
  ].filter(Boolean).join(' ');
  return {
    pathname: '/documents',
    type: 'documents',
    title: clip(title, 200),
    summary: clip(summary, 4000),
    data: {
      scope: { label: scope.label, ...(scope.type ? { type: scope.type } : {}) },
      ...(counts ? { counts } : {}),
      filters: { ...(term ? { search: term } : {}), ...(only ? { status: only } : {}) },
      matching,
      sort,
      on_screen: rows.slice(0, maxOnScreen).map((row) => ({
        document_id: row.id,
        title: clip(titleOf(row), 120),
        status: stageOf(row.status),
        ...(row.total_pages ? { pages: row.total_pages } : {}),
      })),
    },
  };
}

export const maxBatch = 20;

/** The query key every document query sits under, so one invalidation refreshes all of them. */
export const libraryKey = ['workspace-documents'];
