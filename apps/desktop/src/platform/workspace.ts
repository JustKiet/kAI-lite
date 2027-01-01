import type { Agent, DocumentItem, IngestionJob, UploadReservation } from './client';

export type Visibility = 'PERSONAL' | 'ORG' | 'GROUP';
export interface Scope {
  visibility: Visibility;
  group_id?: string | null;
  organization_id?: string | null;
  hidden_from_members?: boolean;
}

export interface AgentRecord extends Agent, Scope {
  system_prompt?: string | null;
  temperature?: number | null;
  max_tokens?: number | null;
}
export interface AgentInput {
  name: string;
  description?: string;
  model_name: string;
  system_prompt?: string;
  reasoning_effort?: string;
  temperature?: number;
  max_tokens?: number;
  hidden_from_members?: boolean;
}

export interface Skill extends Scope {
  id: string;
  name: string;
  display_name: string;
  description: string;
  source_type: string;
  allowed_tools?: string[] | null;
  skill_md?: string;
}
export interface SkillInput {
  name?: string;
  display_name: string;
  description?: string;
  instructions?: string;
  allowed_tools?: string[];
  hidden_from_members?: boolean;
}
export interface SkillFile { path: string; size: number }

export interface ConnectorInput {
  name: string;
  url: string;
  description?: string;
  transport: 'streamable_http' | 'sse';
  auth_type: 'none' | 'header' | 'oauth2';
  header_name?: string;
  header_prefix?: string;
  oauth_scopes?: string[];
}
export interface Connector extends ConnectorInput, Scope {
  id: string;
  slug: string;
  is_builtin: boolean;
  builtin_key?: string | null;
  can_manage: boolean;
  has_credential: boolean;
  auth_status: 'not_required' | 'connected' | 'needs_auth' | 'expired' | 'error';
  tools: Tool[];
  last_error?: string | null;
}
export interface Tool { name: string; title?: string; description?: string | null }
export interface AgentConnector { connector: Connector; enabled_tools?: string[] | null }
export interface Probe { status: string; tools?: Tool[] | null; error?: string | null; suggested_auth_type?: ConnectorInput['auth_type'] }

export interface DocumentScope { scope_type: Visibility; scope_id?: string }
export interface DocumentChunk { id: string; chunk_index: number; text: string; metadata?: Record<string, unknown> | null }
export interface DocumentPage { page_number: number; content: string }

type Request = (service: 'agent' | 'knowledge', path: string, init?: RequestInit) => Promise<Response>;
const segment = encodeURIComponent;
const resource = (prefix: string, id: string) => `/${prefix}/${segment(id)}`;

export function workspaceApi(request: Request) {
  const agent = (path: string, init?: RequestInit) => request('agent', path, init);
  const knowledge = (path: string, init?: RequestInit) => request('knowledge', path, init);
  return {
    workspaceAgents: (managed = false) => agent(managed ? '/agents?manageable=true' : '/agents').then(json<AgentRecord[]>),
    agentDetail: (id: string) => agent(resource('agents', id)).then(json<AgentRecord>),
    saveAgent: (id: string | undefined, input: Partial<AgentInput & Scope>) =>
      agent(id ? resource('agents', id) : '/agents', body(id ? 'PATCH' : 'POST', input)).then(json<AgentRecord>),
    duplicateAgent: (id: string) => agent(`${resource('agents', id)}/duplicate`, body('POST', {})).then(json<AgentRecord>),
    deleteAgent: (id: string) => agent(resource('agents', id), { method: 'DELETE' }).then(discard),
    skills: (managed = false) => agent(managed ? '/skills?manageable=true' : '/skills').then(json<Skill[]>),
    skill: (id: string) => agent(resource('skills', id)).then(json<Skill>),
    saveSkill: (id: string | undefined, input: SkillInput & Partial<Scope>) =>
      agent(id ? resource('skills', id) : '/skills', body(id ? 'PATCH' : 'POST', input)).then(json<Skill>),
    deleteSkill: (id: string) => agent(resource('skills', id), { method: 'DELETE' }).then(discard),
    skillFiles: (id: string) => agent(`${resource('skills', id)}/files`).then(json<SkillFile[]>),
    skillFile: (id: string, path: string) =>
      agent(`${resource('skills', id)}/files/${path.split('/').map(segment).join('/')}`).then(json<{ url: string }>),
    reserveSkill: () => agent('/skills/upload-url', body('POST', {})).then(json<{ upload_id: string; upload_url: string }>),
    confirmSkill: (id: string, name: string, scope: Scope) =>
      agent('/skills/confirm-upload', body('POST', { upload_id: id, display_name: name, ...scope })).then(json<Skill>),
    agentSkills: (id: string) => agent(`${resource('agents', id)}/skills`).then(json<Skill[]>),
    setAgentSkill: (id: string, skill: string, enabled: boolean) =>
      agent(`${resource('agents', id)}/skills/${segment(skill)}`, { method: enabled ? 'POST' : 'DELETE' }).then(discard),
    sheets: (id: string, action: 'start' | 'status' | 'confirm' | 'confirm_composio' | 'disconnect', handle?: string, confirmation?: string) =>
      agent(`${resource('mcp-connectors', id)}/sheets`, body('POST', { action, handle, confirmation }))
        .then(json<{ phase: 'disconnected' | 'pending' | 'confirm' | 'active' | 'expired' | 'revoking';
          label?: string; confirmation?: string; composio_confirmation?: string; via_composio?: boolean; authorize_url?: string; handle?: string }>),
    marketplace: (search: string, cursor: string) =>
      agent(`/mcp-connectors/marketplace/catalog?${new URLSearchParams({ search, cursor })}`)
        .then(json<{ items: { slug: string; name: string; meta: { description?: string; tools_count?: number } }[]; next_cursor?: string }>),
    previewToolkit: (slug: string) =>
      agent(resource('mcp-connectors/marketplace/preview', slug)).then(json<{ tools: Tool[]; auth_type: 'none' | 'oauth2' }>),
    installToolkit: (slug: string) =>
      agent(resource('mcp-connectors/marketplace/install', slug), { method: 'POST' }).then(json<{ id: string; auth_type: 'none' | 'oauth2' }>),
    marketAccount: (id: string, action: 'start' | 'check' | 'disconnect' | 'remove') =>
      agent(`${resource('mcp-connectors', id)}/composio`, body('POST', { action })).then(json<{ url?: string }>),
    connectors: () => agent('/mcp-connectors').then(json<Connector[]>),
    connector: (id: string) => agent(resource('mcp-connectors', id)).then(json<Connector>),
    saveConnector: (id: string | undefined, input: ConnectorInput & Partial<Scope>) =>
      agent(id ? resource('mcp-connectors', id) : '/mcp-connectors', body(id ? 'PATCH' : 'POST', input)).then(json<Connector>),
    deleteConnector: (id: string) => agent(resource('mcp-connectors', id), { method: 'DELETE' }).then(discard),
    probeConnector: (input: ConnectorInput) => agent('/mcp-connectors/probe', body('POST', input)).then(json<Probe>),
    testConnector: (id: string) => agent(`${resource('mcp-connectors', id)}/test`, { method: 'POST' }).then(json<Probe>),
    setCredential: (id: string, secret: string) => agent(`${resource('mcp-connectors', id)}/credential`, body('PUT', { secret })).then(discard),
    deleteCredential: (id: string) => agent(`${resource('mcp-connectors', id)}/credential`, { method: 'DELETE' }).then(discard),
    startConnectorOAuth: (id: string, returnTo: string) =>
      agent(`${resource('mcp-connectors', id)}/oauth/start?${new URLSearchParams({ return_to: returnTo })}`, { method: 'POST' })
        .then(json<{ authorize_url: string }>),
    agentConnectors: (id: string) => agent(`${resource('agents', id)}/connectors`).then(json<AgentConnector[]>),
    setAgentConnector: (id: string, connector: string, tools?: string[]) =>
      agent(`${resource('agents', id)}/connectors/${segment(connector)}`, tools
        ? body('PUT', { enabled_tools: tools }) : { method: 'DELETE' }).then(discard),
    documentList: (scope?: DocumentScope) =>
      knowledge(scope ? `/documents?${new URLSearchParams({
        scope_type: scope.scope_type, ...(scope.scope_id ? { scope_id: scope.scope_id } : {}),
      })}` : '/documents')
        .then(json<{ documents: DocumentItem[] }>).then(({ documents }) => documents),
    ingestionJobs: (ids: string[], signal: AbortSignal) =>
      knowledge(`/ingestion/jobs?${new URLSearchParams({ ids: ids.join(',') })}`, { signal })
        .then(json<{ jobs: IngestionJob[] }>).then(({ jobs }) => jobs),
    reserveScopedUpload: (file: File, scope: DocumentScope, signal: AbortSignal) =>
      knowledge('/ingestion/upload', {
        ...body('POST', { filename: file.name, content_type: file.type || null, size_bytes: file.size, ...scope }),
        signal,
      }).then(json<UploadReservation>),
    deleteDocument: (id: string) => knowledge(resource('documents', id), { method: 'DELETE' }).then(discard),
    documentChunks: (id: string) => knowledge(`${resource('documents', id)}/chunks`).then(json<{ chunks: DocumentChunk[] }>),
    updateChunk: (id: string, chunk: string, text: string) =>
      knowledge(`${resource('documents', id)}/chunks/${segment(chunk)}`, body('PATCH', { text })).then(json<DocumentChunk>),
    documentPage: (id: string, page: number) =>
      knowledge(`${resource('documents', id)}/pages/${page}`).then(json<{ pages: DocumentPage[] }>),
  };
}

function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } };
}
function json<T>(response: Response): Promise<T> { return response.json(); }
async function discard(response: Response) { await response.body?.cancel(); }
