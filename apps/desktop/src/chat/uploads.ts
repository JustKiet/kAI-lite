import { ApiError, type ChatQuery, type Client, type DocumentMention, type UploadReservation } from '../platform/client';

export const maxFileBytes = 100 * 1024 * 1024;
export const maxMentions = 20;
type UploadClient = Pick<Client, 'reserveUpload' | 'putUpload' | 'uploadJob' | 'confirmUpload'>;

export interface Attachment {
  id: string;
  file: File;
  state: 'staged' | 'uploading' | 'processing' | 'ready' | 'failed';
  reservation?: UploadReservation;
  uploaded?: boolean;
  documentId?: string;
  /** The ingestion job reported FAILED: the file can't be read, so sending it again won't help. */
  unreadable?: boolean;
}

export interface Submission {
  agentId?: string;
  projectId?: string;
  mentions?: DocumentMention[];
  files?: Attachment[];
  pageContext?: ChatQuery['page_context'];
}

export function mention(id: string, name: string): DocumentMention {
  return { document_id: id, document_name: name, mention_type: 'summary' };
}

export async function indexAttachment(
  client: UploadClient, conversationId: string, initial: Attachment, update: (file: Attachment) => void, signal: AbortSignal,
): Promise<DocumentMention> {
  let file = initial;
  function progress(patch: Partial<Attachment>) {
    file = { ...file, ...patch };
    update(file);
  }
  if (file.documentId) return mention(file.documentId, file.file.name);
  try {
    const reservation = file.reservation ?? await client.reserveUpload(file.file, conversationId, signal);
    progress({ reservation, state: 'uploading', unreadable: undefined });
    if (!file.uploaded) {
      await client.putUpload(reservation, file.file, signal);
      progress({ uploaded: true });
    }
    let job = await client.uploadJob(reservation.job_id, signal);
    if (job.status === 'PENDING') job = await client.confirmUpload(reservation.job_id, signal);
    progress({ state: 'processing' });
    const until = Date.now() + 120_000;
    while (job.status !== 'COMPLETED' && job.status !== 'FAILED' && Date.now() < until) {
      await pause(1_000, signal);
      signal.throwIfAborted();
      job = await client.uploadJob(reservation.job_id, signal);
    }
    if (job.status === 'FAILED') progress({ reservation: undefined, uploaded: false, unreadable: true });
    if (job.status !== 'COMPLETED' || !job.document_id) throw new Error('Document is unavailable');
    progress({ documentId: job.document_id, reservation: undefined, state: 'ready' });
    return mention(job.document_id, job.filename);
  } catch (error) {
    if (!file.uploaded && error instanceof ApiError && [403, 404].includes(error.status)) {
      progress({ reservation: undefined });
    }
    progress({ state: 'failed' });
    throw error;
  }
}

export function pause(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish, { once: true });
  });
}
