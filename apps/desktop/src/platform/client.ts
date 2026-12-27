import { fetch as desktopFetch } from '@tauri-apps/plugin-http';
import { adminApi } from './admin';
import { calendarApi } from './calendar';
import { identityApi } from './identity';
import { sessionAccess, type Access } from './session';
import { workspaceApi } from './workspace';

const serviceUrls = {
  chat: 'http://127.0.0.1:8000',
  conversation: 'http://127.0.0.1:8001',
  agent: 'http://127.0.0.1:8002',
  identity: 'http://127.0.0.1:8003',
  knowledge: 'http://127.0.0.1:8004',
  calendar: 'http://127.0.0.1:8005',
};

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code?: string) {
    super(code ?? `HTTP ${status}`);
  }
}

export function createClient(onAccess: (access: Access) => void, onAccessError: (error: unknown) => void) {
  async function request(service: keyof typeof serviceUrls, path: string, init?: RequestInit) {
    // Aborting the stream should stop the response reader independently from Stop.
    async function send(refresh: boolean) {
      try {
        const access = await sessionAccess(refresh);
        if (!access) throw 'session_expired';
        onAccess(access);
        const headers = new Headers(init?.headers);
        headers.set('Authorization', `Bearer ${access.access_token}`);
        return desktopFetch(serviceUrls[service] + path, {
          ...init,
          maxRedirections: 0,
          headers,
        });
      } catch (error) {
        onAccessError(error);
        throw error;
      }
    }

    let response = await send(false);
    if (response.status === 401) {
      await response.body?.cancel();
      response = await send(true);
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => undefined);
      const code = payload?.code ?? payload?.detail?.code;
      if (response.status === 401) onAccessError('session_expired');
      if (response.status === 403 && code === 'ACCOUNT_DEACTIVATED') onAccessError('account_removed');
      throw new ApiError(response.status, code);
    }
    return response;
  }

  return {
    ...workspaceApi(request),
    ...calendarApi(request),
    ...identityApi(request),
    ...adminApi(request, onAccess, onAccessError),
    agents: () => request('agent', '/agents').then(json<Agent[]>),
    models: () => request('agent', '/models').then(json<{ models: Model[] | null }>).then(({ models }) => models ?? []),
    conversations: () => request('conversation', '/conversations').then(json<Conversation[]>),
    conversation: (id: string) => request('conversation', conversationPath(id)).then(json<Conversation>),
    createConversation: (title: string, projectId: string | undefined, signal: AbortSignal) =>
      request('conversation', '/conversations', body('POST', { title, project_id: projectId }, signal))
        .then(json<Conversation>),
    updateConversation: (id: string, patch: { title?: string; project_id?: string | null; metadata?: Conversation['metadata'] }) =>
      request('conversation', conversationPath(id), body('PATCH', patch)).then(json<Conversation>),
    deleteConversation: (id: string) => request('conversation', conversationPath(id), { method: 'DELETE' }),
    messages: (id: string, signal?: AbortSignal) =>
      request('conversation', `${conversationPath(id)}/messages/rich`, { signal }).then(json<Message[]>),
    truncate: (id: string, fromTurn: number) =>
      request('conversation', `${conversationPath(id)}/truncate`, body('POST', { from_turn_seq: fromTurn }))
        .then(json<{ run_ids: string[] }>),
    projects: () => request('conversation', '/projects').then(json<Project[]>),
    createProject: (name: string) => request('conversation', '/projects', body('POST', { name })).then(json<Project>),
    updateProject: (id: string, name: string) =>
      request('conversation', `/projects/${encodeURIComponent(id)}`, body('PATCH', { name })).then(json<Project>),
    deleteProject: (id: string) => request('conversation', `/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    settled: (id: string, turn: number, signal: AbortSignal) =>
      request('conversation', `${conversationPath(id)}/turns/settled?before_turn_seq=${turn + 1}`, { signal })
        .then(json<{ settled: boolean }>),
    send: (query: ChatQuery, signal: AbortSignal) => request('chat', '/chat/query', body('POST', query, signal)),
    attach: (run: string, cursor: string, signal: AbortSignal) =>
      request('chat', `/chat/runs/${encodeURIComponent(run)}/stream?from_id=${encodeURIComponent(cursor)}`, {
        headers: { Accept: 'text/event-stream' },
        signal,
      }),
    stop: (run: string) => request('chat', `/chat/runs/${encodeURIComponent(run)}/cancel`, { method: 'POST' })
      .then(async (response) => { await response.body?.cancel(); }),
    searchDocuments: (query: string, signal: AbortSignal) =>
      request('knowledge', `/documents/search?${new URLSearchParams({ q: query, limit: '10' })}`, { signal })
        .then(json<{ documents: DocumentItem[] }>).then(({ documents }) => documents),
    documentsById: (ids: string[], signal: AbortSignal) =>
      request('knowledge', `/documents?${new URLSearchParams({ ids: ids.join(',') })}`, { signal })
        .then(json<{ documents: DocumentItem[] }>).then(({ documents }) => documents),
    document: (id: string, signal: AbortSignal) =>
      request('knowledge', `/documents/${encodeURIComponent(id)}`, { signal }).then(json<DocumentItem>),
    documentDownload: (id: string, signal?: AbortSignal) =>
      request('knowledge', `/documents/${encodeURIComponent(id)}/download`, { signal })
        .then(json<{ url: string; filename: string }>),
    reserveUpload: (file: File, conversationId: string, signal: AbortSignal) =>
      request('knowledge', '/ingestion/upload', body('POST', {
        filename: file.name, content_type: file.type || null, size_bytes: file.size,
        scope_type: 'CONVERSATION', scope_id: conversationId,
      }, signal)).then(json<UploadReservation>),
    putUpload: async (reservation: UploadReservation, file: File, signal: AbortSignal) => {
      const headers = reservation.content_type ? { 'Content-Type': reservation.content_type } : undefined;
      const payload = reservation.content_type ? file : file.slice(0, file.size, '');
      const response = await storageRequest(reservation.upload_url, { method: 'PUT', body: payload, headers, signal });
      await response.body?.cancel();
    },
    confirmUpload: (id: string, signal: AbortSignal) =>
      request('knowledge', `/ingestion/${encodeURIComponent(id)}/confirm`, { method: 'POST', signal })
        .then(json<IngestionJob>),
    uploadJob: (id: string, signal: AbortSignal) =>
      request('knowledge', `/ingestion/jobs/${encodeURIComponent(id)}`, { signal }).then(json<IngestionJob>),
  };
}

function body(method: string, value: unknown, signal?: AbortSignal): RequestInit {
  return { method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' }, signal };
}

// Standalone and hosted gateways. Keep in step with src-tauri/capabilities/default.json.
const storageRoutes = [
  { hosts: ['localhost:8333', '127.0.0.1:8333'], buckets: ['knowledge', 'conversation-artifacts', 'agent-skills'] },
  { hosts: ['127.0.0.1:8334'], buckets: ['kai-knowledge', 'kai-conversation-artifacts', 'kai-agent-skills'] },
];

export async function storageRequest(rawUrl: string, init: RequestInit) {
  const url = new URL(rawUrl);
  const allowed = storageRoutes.some(({ hosts, buckets }) =>
    hosts.includes(url.host) && buckets.some((bucket) => url.pathname.startsWith(`/${bucket}/`)));
  if (url.protocol !== 'http:' || url.username || url.password || !allowed) {
    throw new Error('Unexpected object storage endpoint');
  }
  const response = await desktopFetch(url.href, { ...init, maxRedirections: 0 });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ApiError(response.status);
  }
  return response;
}

function json<T>(response: Response): Promise<T> {
  return response.json();
}

function conversationPath(id: string) {
  return `/conversations/${encodeURIComponent(id)}`;
}

export interface ActiveRun {
  run_id: string;
  turn_seq: number;
}

export interface Conversation {
  id: string;
  title: string;
  project_id?: string | null;
  metadata?: Record<string, unknown>;
  active_run: ActiveRun | null;
  created_at?: string;
  updated_at?: string;
}

export interface Project { id: string; name: string }

export interface Agent {
  id: string;
  name: string;
  description?: string | null;
  model_name: string;
  reasoning_effort?: string | null;
}

export interface Model {
  id: string;
  display_name: string;
  supports_reasoning_effort: boolean;
  reasoning_effort_levels: string[];
  default_reasoning_effort?: string | null;
  supports_temperature?: boolean;
  temperature_min?: number;
  temperature_max?: number;
  max_output_tokens?: number;
}

export interface DocumentItem {
  id: string;
  title: string;
  original_filename: string;
  content_type?: string | null;
  size_bytes: number;
  status?: string | null;
  scope_type?: string;
  scope_id?: string | null;
  total_pages?: number | null;
  can_manage?: boolean;
  updated_at?: string | null;
  summary?: string | null;
}

export interface DocumentMention {
  document_id: string;
  document_name: string;
  mention_type: 'summary' | 'page' | 'page_range';
  page_number?: number;
  start_page?: number;
  end_page?: number;
}

export interface ChatQuery {
  content: string;
  conversation_id?: string;
  project_id?: string;
  agent_id?: string;
  mentioned_documents?: DocumentMention[];
  page_context?: {
    pathname: string;
    type: string;
    title: string;
    summary: string;
    data: Record<string, unknown>;
  };
}

export interface UploadReservation {
  job_id: string;
  upload_url: string;
  content_type?: string | null;
}

export interface IngestionJob {
  job_id: string;
  document_id?: string | null;
  filename: string;
  status: 'PENDING' | 'QUEUED' | 'EXTRACTING' | 'CHUNKING' | 'EMBEDDING' | 'SUMMARIZING' | 'COMPLETED' | 'FAILED';
}

export interface Citation {
  citation_type: string;
  title?: string | null;
  source?: string | null;
  content?: string | null;
}

export interface Artifact {
  blob_id: string;
  name: string;
  mime: string;
  size: number;
  url?: string | null;
}

export interface ToolCall {
  id: string;
  name: string;
  connector_name?: string | null;
}

export interface TraceStep {
  id: string;
  toolName: string;
  status: 'pending' | 'resolved';
  connectorName?: string | null;
}

export type ContentBlock =
  | { kind: 'text'; id: string; content: string }
  | { kind: 'trace'; id: string; steps: TraceStep[] }
  | { kind: 'image'; id: string; blobId: string; alt?: string };

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  turn_seq: number;
  content: string;
  citations?: Citation[] | null;
  tool_calls?: ToolCall[] | null;
  tool_call_id?: string | null;
  mentioned_document_ids?: string[] | null;
  metadata?: {
    contentBlocks?: ContentBlock[] | null;
    artifacts?: Artifact[] | null;
    stopReason?: string | null;
  } | null;
}

export type Client = ReturnType<typeof createClient>;
