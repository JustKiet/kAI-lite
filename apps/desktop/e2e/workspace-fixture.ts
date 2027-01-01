import type { Page } from '@playwright/test';

/**
 * A fake agent, skill, connector and knowledge service behind the Tauri HTTP plugin, for the Agents, Skills and Connectors
 * screens. The JSON follows services/svc-agent-mgmt (agents, skills, MCP connectors, their attachments) and the pieces of
 * services/svc-knowledge and svc-chat that the Documents and Chat tests in this spec need.
 *
 * Every request is recorded on `window.__workspace.requests`; a request the fixture doesn't know answers 404 and is listed on
 * `window.__workspace.unexpected`. The shell's own account calls (`/me`, `/users/me/…`) also answer 404 but are not listed.
 *
 * `seed` says what the service holds at the start:
 * - `minimal` (the default): one shared agent, no skills, one OAuth connector. What the original two tests are written for.
 * - `full`: a workspace with something in every list: agents in every scope, skills (one a ZIP), connectors in every state.
 * - `empty`: nothing at all.
 *
 * `behave()` makes the service misbehave on purpose and `release()` lets held answers go.
 */
export interface WorkspaceFixtureOptions {
  sheets?: boolean;
  marketInstalled?: boolean;
  marketPublic?: boolean;
  marketManyTools?: boolean;
  seed?: 'minimal' | 'full' | 'empty';
  /** Sign in as an organization admin, who may share with everyone. */
  admin?: boolean;
  /** The language in the member's profile. */
  locale?: 'en' | 'vi';
  behaviour?: Partial<Behaviour>;
}

export interface Behaviour {
  /** Keep the three lists (agents, skills, connectors) waiting until `release()`. */
  holdLists: boolean;
  /** Keep single-record reads waiting until `release()`. */
  holdDetail: boolean;
  failLists: boolean;
  failDetail: boolean;
  /** The model catalog, and what is attached to an agent (its skills and connectors), cannot be read. */
  failModels: boolean;
  failAttachments: boolean;
  /** Answer every save (create, update, attach, detach) with a server error. */
  failSave: boolean;
  failDelete: boolean;
  /** What testing a saved server answers. */
  test: 'ok' | 'rejected' | 'unreachable';
  /** What probing a new address answers. */
  probe: 'ok' | 'locked' | 'unreachable';
  /** What the suggested sign-in is for a probed address. */
  suggest: 'none' | 'header' | 'oauth2';
  /** The browser round trip: the first answers `connected`, then it waits (`auto`); or always wait, or fail. */
  oauth: 'auto' | 'wait' | 'denied';
}

export interface RecordedRequest { method: string; path: string; query: Record<string, string>; body: Record<string, unknown> | null }

interface Fixture { requests: RecordedRequest[]; unexpected: string[]; opened: string[]; invoked: string[]; data: Record<string, unknown> }

export async function workspaceFixture(page: Page, options: WorkspaceFixtureOptions = {}) {
  await page.addInitScript((config) => {
    type Body = Record<string, unknown>;
    type Row = Body & { id: string };
    type Reply = { status: number; type: string; chunks: string[]; hold?: 'lists' | 'detail' };
    const seed = config.seed ?? 'minimal';
    const full = seed === 'full';
    const empty = seed === 'empty';
    const personal = { visibility: 'PERSONAL', group_id: null };
    const behave: Behaviour = {
      holdLists: false, holdDetail: false, failLists: false, failDetail: false, failModels: false, failAttachments: false,
      failSave: false, failDelete: false,
      test: 'ok', probe: 'ok', suggest: 'none', oauth: 'auto', ...config.behaviour,
    };

    // ---- the signed-in member ----
    const profile = {
      id: 'member', username: 'linh', full_name: 'Linh Pham', settings: { locale: config.locale ?? 'en' },
      // In the full workspace the member runs the Procurement group, so they may share with it and change what it owns.
      ...(full ? { group_memberships: [{ group_id: 'group', role: 'GROUP_ADMIN' }] } : {}),
    };
    const scopes = {
      org_role: config.admin ? 'ORG_ADMIN' : 'ORG_MEMBER', group_ids: ['group'],
      scopes: [
        { scope_type: 'PERSONAL', scope_id: 'member', label: 'Personal' },
        { scope_type: 'GROUP', scope_id: 'group', label: 'Procurement' },
        { scope_type: 'ORG', scope_id: 'org', label: full ? 'Northwind' : 'Workspace' },
      ],
    };
    /** What the member may change: their own, their group's, and everyone's for an admin. */
    const manageable = (row: Row) => config.admin || row.visibility === 'PERSONAL' || (row.visibility === 'GROUP' && row.group_id === 'group');

    // ---- models ----
    const reasoner = full
      ? {
        id: 'reasoner', display_name: 'Reasoning model', provider: 'openai', supports_reasoning_effort: true,
        reasoning_effort_levels: ['minimal', 'low', 'medium', 'high'], default_reasoning_effort: 'medium', supports_temperature: false,
        context_window: 128_000, max_output_tokens: 16_000, supports_vision: true, supports_tool_use: true, status: 'active',
      }
      : { id: 'reasoner', display_name: 'Reasoning model', supports_reasoning_effort: true, reasoning_effort_levels: ['medium', 'high'] };
    const models: Body[] = [
      reasoner,
      ...(full ? [
        {
          id: 'fast', display_name: 'Fast model', provider: 'openai', supports_reasoning_effort: false, reasoning_effort_levels: [],
          supports_temperature: true, temperature_min: 0, temperature_max: 2, default_temperature: 1, context_window: 1_000_000,
          max_output_tokens: 32_000, supports_vision: false, supports_tool_use: true, status: 'active',
        },
      ] : []),
    ];

    // ---- connectors ----
    const tool = (name: string, description: string) => ({ name, description });
    const docTools = [
      tool('search_pages', 'Search the pages of the documentation'), tool('read_page', 'Read one page by its path'),
      tool('list_sections', 'List the sections of a space'), tool('read_summary', 'Read a summary'),
      tool('find_owner', 'Find who owns a page'), tool('recent_changes', 'Pages changed in the last week'),
      tool('open_issue', 'Open an issue about a page'), tool('export_page', 'Export a page as Markdown'),
    ];
    const connector = (id: string, name: string, slug: string, extra: Body): Row => ({
      id, name, slug, url: `https://${slug}.example/mcp`, auth_type: 'oauth2', transport: 'streamable_http', auth_status: 'needs_auth',
      has_credential: false, can_manage: false, is_builtin: false, tools: [], description: '', ...personal, ...extra,
    });
    let connectors: Row[] = empty ? [] : full ? [
      connector('docs', 'Documentation server', 'docs', {
        auth_type: 'header', auth_status: 'connected', has_credential: true, secret_hint: 'k3f9', can_manage: true, tools: docTools,
        description: 'Search and read the engineering handbook.', owner_user_id: 'member', created_at: '2026-11-03T09:12:00Z',
        last_checked_at: new Date(Date.now() - 12 * 60_000).toISOString(), tools_fetched_at: new Date(Date.now() - 3_600_000).toISOString(),
        visibility: 'GROUP', group_id: 'group',
      }),
      connector('provider', 'Provider connector', 'provider', { tools: [tool('list_orders', 'List recent orders')], visibility: 'ORG', can_manage: false }),
      connector('jira', 'Jira', 'jira', {
        auth_status: 'expired', has_credential: true, secret_hint: 'x7q2', can_manage: true, visibility: 'ORG',
        last_error: '401 Unauthorized', last_checked_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        tools: [tool('search_issues', 'Search issues with a query'), tool('create_issue', 'Create an issue')],
      }),
      connector('web', 'Web search', 'web-search', {
        is_builtin: true, auth_type: 'none', auth_status: 'not_required', visibility: 'ORG', url: '',
        tools: [tool('search', 'Search the web'), tool('fetch_page', 'Fetch a page')],
      }),
      connector('documents', 'Documents', 'document-search', {
        is_builtin: true, auth_type: 'none', auth_status: 'not_required', visibility: 'ORG', url: '',
        tools: [tool('retrieve_relevant_documents', 'Find passages in your documents')],
      }),
    ] : [connector('oauth', 'Provider connector', 'provider', { tools: [] })];

    if (config.marketInstalled) connectors.push(connector('market-test', 'GitHub · Composio', 'cp-github', {
      is_builtin: true, builtin_key: 'composio:github', has_credential: true, auth_status: 'connected',
      tools: [
        ...(config.marketManyTools
          ? Array.from({ length: 8 }, (_, i) => tool(`FETCH_MESSAGE_BY_MESSAGE_ID_WITH_ATTACHMENTS_${i}`, 'Read message'))
          : []),
        tool('GET_ISSUE', 'Read issue'), tool('DELETE_ISSUE', 'Delete issue'),
      ],
    }));
    let sheetsConnected = Boolean(config.sheets);
    if (config.sheets) connectors.push(connector('sheets', 'Google Sheets', 'sheets', {
      is_builtin: true, builtin_key: 'sheets', url: '', tools: [tool('read_range', 'Read cells')],
    }));

    // ---- skills ----
    const skillMd = (name: string, text: string) => `---\nname: ${name}\n---\n${text}`;
    let skills: Row[] = empty || !full ? [] : [
      {
        id: 'review', name: 'review', display_name: 'Review notes', description: 'Review a document', source_type: 'authored',
        allowed_tools: ['read_summary'], skill_md: skillMd('review', '# Review\n\nRead and summarize the notes.\n\n- Quote the source\n- Keep it short'), ...personal,
      },
      {
        id: 'brand', name: 'brand-voice', display_name: 'Brand voice', description: 'Write the way the company writes',
        source_type: 'authored', allowed_tools: [], skill_md: skillMd('brand-voice', 'Write in short, direct sentences.'),
        visibility: 'ORG', group_id: null,
      },
      {
        id: 'bundle', name: 'contract-bundle', display_name: 'Contract bundle', description: 'Clause library and review checklist',
        source_type: 'zip', allowed_tools: [], skill_md: skillMd('contract-bundle', 'Use the clause library to review a contract.'),
        visibility: 'GROUP', group_id: 'group', hidden_from_members: true,
      },
    ];
    const skillFiles: Record<string, { path: string; size: number }[]> = {
      bundle: [
        { path: 'SKILL.md', size: 482 }, { path: 'clauses/payment-terms.md', size: 1_840 }, { path: 'checklist.json', size: 920 },
        { path: 'assets/template.docx', size: 38_400 },
      ],
    };
    const stored: Record<string, string> = {
      'SKILL.md': 'Stored skill contents', 'clauses/payment-terms.md': '# Payment terms\n\nNet 30 unless agreed otherwise.',
      'checklist.json': '{ "items": ["payment", "renewal", "liability"] }',
    };

    // ---- agents ----
    const agent = (id: string, name: string, extra: Body): Row => ({
      id, name, model_name: 'reasoner', description: '', system_prompt: 'Review source documents', organization_id: 'org', ...personal, ...extra,
    });
    let agents: Row[] = empty ? [] : full ? [
      agent('research', 'Research assistant', {
        visibility: 'ORG', description: 'Answers questions from the document library', reasoning_effort: 'medium',
        system_prompt: [
          'You answer questions using the documents the person can see.', 'Cite every source.', 'Say when the documents do not cover it.',
          'Keep answers short unless the person asks for detail.', 'Quote the passage you rely on.', 'Name the document and the page.',
          'Never guess a figure.', 'Ask which document is meant when two documents disagree.',
        ].join('\n'),
      }),
      agent('contracts', 'Contract reviewer', {
        visibility: 'GROUP', group_id: 'group', description: 'Checks supplier contracts against the clause library', reasoning_effort: 'high',
        system_prompt: 'Review the contract clause by clause.\nFlag anything that differs from the clause library.',
      }),
      agent('pilot', 'Hidden pilot', { visibility: 'GROUP', group_id: 'group', hidden_from_members: true, model_name: 'fast', temperature: 0.4, max_tokens: 2_000 }),
      agent('drafts', 'My drafts', { model_name: 'fast', description: 'Rough notes before they go anywhere' }),
    ] : [{
      id: 'shared', name: 'Shared reviewer', model_name: 'reasoner', visibility: 'ORG', system_prompt: 'Review source documents', organization_id: 'org',
    }];
    // What each agent has attached.
    const attachedSkills: Record<string, string[]> = full ? { contracts: ['bundle'], drafts: ['review'] } : {};
    const attachedConnectors: Record<string, { connector: string; enabled_tools: string[] | null }[]> = full
      ? { research: [{ connector: 'documents', enabled_tools: null }], contracts: [{ connector: 'docs', enabled_tools: ['search_pages', 'read_page'] }, { connector: 'jira', enabled_tools: null }] }
      : {};
    if (config.marketInstalled) (attachedConnectors.research ??= []).push({ connector: 'market-test', enabled_tools: ['GET_ISSUE'] });

    // ---- documents, uploads and chat (the Documents tests in this spec) ----
    let archiveStored = false;
    let documentStored = false;
    let documentQueued = false;
    let documentPolls = 0;
    let chunk = { id: 'part', chunk_index: 0, text: 'Original passage' };
    let answer = '';
    let prompt = '';
    let access = false;
    let outcome: ((value: string) => void) | undefined;
    let callback = 'connected';
    let created = 0;
    let servers = 0;
    /** The connector whose sign-in was started last: the browser round trip belongs to it. */
    let signingIn = '';
    const audit = {
      id: 'audit', title: 'Supplier audit', original_filename: 'audit.txt', status: 'COMPLETED',
      scope_type: 'GROUP', scope_id: 'group', size_bytes: 18, can_manage: true, total_pages: 2, summary: 'Audit summary.',
    };
    const upload = {
      id: 'uploaded', title: 'New notes', original_filename: 'notes.txt', status: 'COMPLETED',
      scope_type: 'PERSONAL', scope_id: 'member', size_bytes: 13, can_manage: true, total_pages: 1, summary: null,
    };

    // ---- bookkeeping for the tests ----
    const fixture: Fixture & { behave: Behaviour; release: () => void } = {
      requests: [], unexpected: [], opened: [], invoked: [], behave, release: () => { behave.holdLists = false; behave.holdDetail = false; open(); },
      data: {},
    };
    Object.defineProperty(fixture, 'data', { get: () => ({ agents, skills, connectors, attachedSkills, attachedConnectors }) });
    Object.assign(window, { __workspace: fixture });
    const gates: Record<string, Promise<void> | undefined> = {};
    let open: () => void = () => undefined;
    const wait = (kind: 'lists' | 'detail') => {
      gates[kind] ??= new Promise<void>((resolve) => {
        const previous = open;
        open = () => { previous(); gates[kind] = undefined; resolve(); };
      });
      return gates[kind]!;
    };
    void wait;

    const json = (value: unknown, status = 200): Reply => ({
      status, type: 'application/json', chunks: status === 204 ? [] : [JSON.stringify(value)],
    });
    const lastOf = (path: string) => decodeURIComponent(path.split('/').at(-1)!);
    const failed = (): Reply => json({ detail: 'Unavailable' }, 503);
    const created_id = (prefix: string) => `${prefix}${created ? `-${created + 1}` : ''}`;

    function route(method: string, url: URL, body: Body | null, binary: Uint8Array): Reply {
      const path = url.pathname;
      const read = method === 'GET';
      const patch = (record: Row) => { if (body) Object.assign(record, body); return record; };

      // ---- agents ----
      if (path === '/agents') {
        if (read) {
          if (behave.failLists) return failed();
          const rows = url.searchParams.has('manageable') ? agents.filter(manageable) : agents;
          return behave.holdLists ? { ...json(rows), hold: 'lists' } : json(rows);
        }
        if (behave.failSave) return failed();
        created += 1;
        const row = { ...personal, ...body, id: created === 1 ? 'created-agent' : `created-agent-${created}` } as Row;
        agents.push(row);
        return json(row, 201);
      }
      if (path === '/models') return behave.failModels ? failed() : json({ models, default_model_id: 'reasoner' });
      const duplicate = path.match(/^\/agents\/([^/]+)\/duplicate$/);
      if (duplicate) {
        const source = agents.find((row) => row.id === duplicate[1]);
        if (!source || behave.failSave) return failed();
        const copyId = agents.some((row) => row.id === 'copy') ? `copy-${agents.length}` : 'copy';
        const copy = { ...source, ...personal, id: copyId, name: `${source.name} (copy)`, hidden_from_members: false };
        agents.push(copy);
        return json(copy, 201);
      }
      const agentSkill = path.match(/^\/agents\/([^/]+)\/skills\/([^/]+)$/);
      if (agentSkill) {
        if (behave.failSave) return failed();
        const list = (attachedSkills[agentSkill[1]] ??= []);
        if (method === 'POST') { if (!list.includes(agentSkill[2])) list.push(agentSkill[2]); } else attachedSkills[agentSkill[1]] = list.filter((item) => item !== agentSkill[2]);
        return json(null, 204);
      }
      const agentSkills = path.match(/^\/agents\/([^/]+)\/skills$/);
      if (agentSkills) {
        if (behave.failDetail || behave.failAttachments) return failed();
        return json((attachedSkills[agentSkills[1]] ?? []).map((id) => skills.find((row) => row.id === id)).filter(Boolean));
      }
      const agentConnector = path.match(/^\/agents\/([^/]+)\/connectors\/([^/]+)$/);
      if (agentConnector) {
        if (behave.failSave) return failed();
        const list = (attachedConnectors[agentConnector[1]] ??= []).filter((item) => item.connector !== agentConnector[2]);
        if (method === 'PUT') list.push({ connector: agentConnector[2], enabled_tools: (body?.enabled_tools as string[] | undefined) ?? null });
        attachedConnectors[agentConnector[1]] = list;
        return json(method === 'PUT' ? list.at(-1) : null, method === 'PUT' ? 200 : 204);
      }
      const agentConnectors = path.match(/^\/agents\/([^/]+)\/connectors$/);
      if (agentConnectors) {
        if (behave.failDetail || behave.failAttachments) return failed();
        return json((attachedConnectors[agentConnectors[1]] ?? []).map((item) => ({
          connector: connectors.find((row) => row.id === item.connector), enabled_tools: item.enabled_tools,
        })));
      }
      const agentPath = path.match(/^\/agents\/([^/]+)$/);
      if (agentPath) {
        const record = agents.find((row) => row.id === agentPath[1]);
        if (method === 'DELETE') {
          if (behave.failDelete) return failed();
          agents = agents.filter((row) => row.id !== agentPath[1]);
          return json(null, 204);
        }
        if (!record) return json({ detail: 'Not found' }, 404);
        if (method === 'PATCH') {
          if (behave.failSave) return failed();
          return json(patch(record));
        }
        if (behave.failDetail) return failed();
        return behave.holdDetail ? { ...json(record), hold: 'detail' } : json(record);
      }

      // ---- skills ----
      if (path === '/skills' && read) {
        if (behave.failLists) return failed();
        const rows = url.searchParams.has('manageable') ? skills.filter(manageable) : skills;
        return behave.holdLists ? { ...json(rows), hold: 'lists' } : json(rows);
      }
      if (path === '/skills' && method === 'POST') {
        if (behave.failSave) return failed();
        const fields = body!;
        const row = {
          id: 'review-skill', ...personal, ...fields, source_type: 'authored',
          skill_md: skillMd(String(fields.name), String(fields.instructions ?? '')),
        } as Row;
        skills.push(row);
        return json(row, 201);
      }
      if (path === '/skills/upload-url') return json({ upload_id: 'archive-skill', upload_url: 'http://localhost:8333/agent-skills/bundle.zip' }, 201);
      if (path === '/agent-skills/bundle.zip' && method === 'PUT') {
        archiveStored = new TextDecoder().decode(binary) === 'fixture archive';
        return json(null, 204);
      }
      if (path === '/skills/confirm-upload') {
        if (!archiveStored) return json({ detail: 'Upload missing' }, 400);
        const row = {
          id: 'archive-skill', ...personal, display_name: body!.display_name, name: 'bundle', description: 'Imported skill description',
          source_type: 'zip', skill_md: skillMd('bundle', 'Imported instructions'),
        } as Row;
        skills.push(row);
        return json(row, 201);
      }
      const skillFile = path.match(/^\/skills\/([^/]+)\/files\/(.+)$/);
      if (skillFile) return json({ url: `http://localhost:8333/agent-skills/${skillFile[1]}/${skillFile[2]}` });
      const files = path.match(/^\/skills\/([^/]+)\/files$/);
      if (files) return json(skillFiles[files[1]] ?? [{ path: 'SKILL.md', size: 21 }]);
      const stash = path.match(/^\/agent-skills\/[^/]+\/(.+)$/);
      if (stash || path === '/agent-skills/SKILL.md') {
        const name = stash ? decodeURIComponent(stash[1]) : 'SKILL.md';
        return { status: 200, type: 'text/plain', chunks: [stored[name] ?? 'Stored skill contents'] };
      }
      const skillPath = path.match(/^\/skills\/([^/]+)$/);
      if (skillPath) {
        const record = skills.find(({ id }) => id === skillPath[1]);
        if (method === 'DELETE') {
          if (behave.failDelete) return failed();
          skills = skills.filter(({ id }) => id !== skillPath[1]);
          return json(null, 204);
        }
        if (!record) return json({ detail: 'Not found' }, 404);
        if (method === 'PATCH') {
          if (behave.failSave) return failed();
          const fields = { ...body! };
          if ('instructions' in fields) record.skill_md = skillMd(record.name as string, String(fields.instructions));
          delete fields.instructions;
          return json(patch({ ...record, ...fields } as Row) && Object.assign(record, fields));
        }
        if (behave.failDetail) return failed();
        return behave.holdDetail ? { ...json(record), hold: 'detail' } : json(record);
      }

      // ---- connectors ----
      const tools = [tool('read_summary', 'Read a summary')];
      if (path === '/mcp-connectors/marketplace/catalog' && config.marketPublic) {
        return json({ items: [{ slug: 'weather', name: 'Weather', meta: { description: 'Forecasts' } }] });
      }
      if (path === '/mcp-connectors/marketplace/preview/weather' && read) {
        return json({ auth_type: 'none', tools: [tool('FORECAST', 'Daily forecast')] });
      }
      if (path === '/mcp-connectors/marketplace/install/weather') {
        connectors.push(connector('weather-test', 'Weather · Composio', 'cp-weather', {
          is_builtin: true, builtin_key: 'composio:weather', auth_type: 'none', auth_status: 'not_required',
          tools: [tool('FORECAST', 'Daily forecast')],
        }));
        return json({ id: 'weather-test', auth_type: 'none' });
      }
      if (path === '/mcp-connectors/marketplace/catalog') {
        const response = json({ items: [{ slug: 'github', name: 'GitHub', meta: { description: 'Manage repositories' } }] });
        return behave.holdLists ? { ...response, hold: 'lists' } : response;
      }
      if (path === '/mcp-connectors/marketplace/preview/github' && read) {
        const tools = [tool('GET_ISSUE', 'Read issue'), tool('DELETE_ISSUE', 'Delete issue')];
        if (config.marketManyTools) {
          for (let i = 1; i <= 24; i++) tools.push(tool(`ACTION_${i}`, `Repository action ${i}`));
        }
        const response = json({ auth_type: 'oauth2', tools });
        return behave.holdDetail ? { ...response, hold: 'detail' } : response;
      }
      if (path === '/mcp-connectors/marketplace/install/github') {
        connectors.push(connector('market-test', 'GitHub · Composio', 'cp-github', {
          is_builtin: true, builtin_key: 'composio:github', tools: [tool('GET_ISSUE', 'Read issue'), tool('DELETE_ISSUE', 'Delete issue')],
        }));
        return json({ id: 'market-test', auth_type: 'oauth2' });
      }
      if (path === '/mcp-connectors/market-test/composio') {
        const app = connectors.find((row) => row.id === 'market-test')!;
        app.has_credential = body?.action !== 'disconnect';
        app.auth_status = body?.action === 'check' ? 'connected' : 'needs_auth';
        return json(body?.action === 'start' ? { url: 'https://connect.composio.dev/link/test' } : {});
      }
      if (path === '/mcp-connectors/sheets/sheets' && config.sheets) {
        if (body?.action === 'disconnect') sheetsConnected = false;
        return json(sheetsConnected ? { phase: 'active', label: 'l***@example.com' } : { phase: 'disconnected' });
      }
      if (path === '/mcp-connectors') {
        if (read) {
          if (behave.failLists) return failed();
          return behave.holdLists ? { ...json(connectors), hold: 'lists' } : json(connectors);
        }
        if (behave.failSave) return failed();
        servers += 1;
        const row: Row = {
          ...personal, ...body, id: servers === 1 ? 'header' : `header-${servers}`, slug: String(body?.slug ?? (servers === 1 ? 'private-header' : `private-header-${servers}`)), can_manage: true, is_builtin: false,
          has_credential: false, auth_status: body?.auth_type === 'none' ? 'not_required' : 'needs_auth', tools, owner_user_id: 'member',
          created_at: new Date().toISOString(),
        };
        connectors.push(row);
        return json(row, 201);
      }
      if (path === '/mcp-connectors/probe') {
        if (behave.probe === 'unreachable') return json({ status: 'unreachable', error: 'Connection refused' });
        if (behave.probe === 'locked') return json({ status: 'unauthorized', suggested_auth_type: behave.suggest === 'none' ? 'oauth2' : behave.suggest });
        return json({
          status: 'ok', tools, suggested_auth_type: behave.suggest, server_name: 'Docs server', suggested_slug: 'docs-server',
        });
      }
      const test = path.match(/^\/mcp-connectors\/([^/]+)\/test$/);
      if (test) {
        const record = connectors.find(({ id }) => id === test[1]);
        if (behave.test === 'unreachable') return json({ status: 'unreachable', error: 'Connection refused' });
        if (behave.test === 'rejected') {
          if (record) { record.auth_status = 'expired'; record.last_error = '401 Unauthorized'; }
          return json({ status: 'unauthorized', error: 'The server rejected the token' });
        }
        if (record && record.has_credential) { record.auth_status = 'connected'; record.last_error = null; }
        record && (record.last_checked_at = new Date().toISOString());
        return json({ status: 'ok', tools: (record?.tools as unknown[] | undefined)?.length ? record!.tools : tools });
      }
      const oauthStart = path.match(/^\/mcp-connectors\/([^/]+)\/oauth\/start$/);
      if (oauthStart) {
        if (!url.searchParams.get('return_to')?.startsWith('http://localhost:1420/connector-oauth?')) throw new Error('Unexpected OAuth return target');
        signingIn = oauthStart[1];
        return json({ authorize_url: 'https://provider.example/authorize' });
      }
      const credential = path.match(/^\/mcp-connectors\/([^/]+)\/credential$/);
      if (credential) {
        const selected = connectors.find((row) => row.id === credential[1])!;
        if (method === 'PUT' && !body?.secret) throw new Error('Credential missing');
        selected.has_credential = method === 'PUT';
        selected.auth_status = method === 'PUT' ? 'connected' : 'needs_auth';
        if (method === 'PUT') selected.secret_hint = String(body!.secret).slice(-4);
        return json(selected);
      }
      const connectorPath = path.match(/^\/mcp-connectors\/([^/]+)$/);
      if (connectorPath) {
        const record = connectors.find(({ id }) => id === connectorPath[1]);
        if (method === 'DELETE') {
          if (behave.failDelete) return failed();
          connectors = connectors.filter(({ id }) => id !== connectorPath[1]);
          return json(null, 204);
        }
        if (!record) return json({ detail: 'Not found' }, 404);
        if (method === 'PATCH') {
          if (behave.failSave) return failed();
          return json(patch(record));
        }
        if (behave.failDetail) return failed();
        return behave.holdDetail ? { ...json(record), hold: 'detail' } : json(record);
      }

      // ---- documents, uploads and chat ----
      if (path === '/documents') {
        const filter = url.searchParams.get('scope_id');
        return json({ documents: !filter || filter === 'group' ? [audit] : [] });
      }
      if (path === '/documents/audit') return json(audit);
      if (path === '/documents/uploaded') return json(upload);
      if (path === '/documents/restricted') return json({ detail: 'Not found' }, 404);
      if (path === '/documents/audit/chunks') return json({ chunks: [chunk] });
      if (path === '/documents/audit/chunks/part') {
        chunk = { ...chunk, text: body!.text as string };
        return json(chunk);
      }
      if (path.startsWith('/documents/audit/pages/')) return json({ pages: [{
        page_number: Number(lastOf(path)), content: 'Extracted procurement page',
      }] });
      if (path === '/ingestion/upload') {
        if (body!.scope_type !== 'PERSONAL') throw new Error('Upload used the wrong scope');
        return json({ job_id: 'upload-job', upload_url: 'http://localhost:8333/knowledge/notes.txt', content_type: 'text/plain' }, 201);
      }
      if (path === '/knowledge/notes.txt' && method === 'PUT') {
        documentStored = binary.length > 0;
        return json(null, 204);
      }
      if (path === '/ingestion/jobs/upload-job') return json({ job_id: 'upload-job', filename: 'notes.txt', status: 'PENDING' });
      if (path === '/ingestion/upload-job/confirm') {
        if (!documentStored) throw new Error('Missing uploaded file');
        documentQueued = true;
        return json({ job_id: 'upload-job', filename: 'notes.txt', status: 'QUEUED' });
      }
      if (path === '/ingestion/jobs') {
        if (!documentQueued || url.searchParams.get('ids') !== 'upload-job') throw new Error('Missing tracked upload ID');
        return json({ jobs: [{
          job_id: 'upload-job', filename: 'notes.txt', status: documentPolls++ ? 'COMPLETED' : 'EXTRACTING', document_id: 'uploaded',
        }] });
      }
      if (path === '/chat/query') {
        const request = body!;
        const context = request.page_context as Body;
        const mentions = request.mentioned_documents as Body[];
        if (request.conversation_id || context.pathname !== '/documents/audit' ||
          (context.data as Body).page_number !== 2 || mentions[0].document_id !== 'audit' || mentions[0].page_number !== 2) {
          throw new Error('Incorrect document context');
        }
        prompt = request.content as string;
        answer = 'Answer using the selected page';
        return { status: 200, type: 'text/event-stream', chunks: [
          'data: {"type":"START","conversation_id":"assistant-thread","run_id":"assistant-run","turn_seq":1}\n\n',
          `id: 1-0\ndata: ${JSON.stringify({ type: 'COMPLETED', content: answer })}\n\n`,
        ] };
      }
      if (path === '/conversations/assistant-thread') return json({ id: 'assistant-thread', title: prompt, active_run: null });
      if (path === '/conversations/assistant-thread/turns/settled') return json({ settled: true });
      if (path === '/conversations/assistant-thread/messages/rich') return json([
        { id: 'q', turn_seq: 1, role: 'user', content: prompt, mentioned_document_ids: ['audit'] },
        { id: 'a', turn_seq: 1, role: 'assistant', content: answer, citations: [{ citation_type: 'document', source: 'audit', title: audit.title, content: 'Cited page' }] },
      ]);
      if (path === '/conversations' || path === '/projects') return json([]);
      // The account and its settings belong to the shell, not to this area: they answer quietly.
      if (/^\/(me|users\/me)(\/|$)/.test(path)) return json({ detail: 'Not found' }, 404);
      fixture.unexpected.push(`${method} ${path}`);
      return json({ detail: `Unexpected request: ${method} ${path}` }, 404);
    }
    void created_id;

    type Active = Reply & { gate?: Promise<void> };
    const active = new Map<number, Active>();
    let next = 1;
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: Body | Uint8Array, invokeOptions?: { headers: Record<string, string> }) {
          const result = () => ({ access_token: 'workspace-fixture', profile, scopes });
          const rid = Number('rid' in args ? args.rid : 0);
          switch (command) {
            case 'plugin:event|listen': return 1;
            case 'plugin:event|unlisten': return;
            case 'vault_warning': return null;
            case 'session_access': return access ? result() : null;
            case 'sign_in': access = true; return result();
            case 'sign_out': access = false; return;
            case 'prepare_connector_return': fixture.invoked.push(command); return { id: 'pending', url: 'http://localhost:1420/connector-oauth?state=expected' };
            case 'open_external': fixture.opened.push(String((args as Body).url)); return;
            case 'wait_connector_return':
              fixture.invoked.push(command);
              if (behave.oauth === 'denied') return 'denied';
              if (behave.oauth === 'auto' && callback === 'connected') {
                const record = connectors.find((row) => row.id === signingIn);
                if (record) { record.auth_status = 'connected'; record.has_credential = true; record.last_error = null; }
                callback = 'wait';
                return 'connected';
              }
              return new Promise<string>((resolve) => { outcome = resolve; });
            case 'cancel_connector_return': fixture.invoked.push(command); outcome?.('cancelled'); return;
            case 'plugin:http|fetch': {
              const request = JSON.parse(decodeURIComponent(invokeOptions!.headers['client-config']));
              const url = new URL(request.url);
              let body: Body | null = null;
              try { body = JSON.parse(new TextDecoder().decode(args as Uint8Array)); } catch { body = null; }
              fixture.requests.push({ method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
              const requestId = next++;
              const reply = route(request.method, url, body, args as Uint8Array) as Active;
              if (reply.hold) reply.gate = wait(reply.hold);
              active.set(requestId, reply);
              return requestId;
            }
            case 'plugin:http|fetch_send': {
              const response = active.get(rid)!;
              if (response.gate) await response.gate;
              return { rid, status: response.status, statusText: 'Fixture', headers: [['content-type', response.type]] };
            }
            case 'plugin:http|fetch_read_body': {
              const chunkOf = active.get(rid)?.chunks.shift();
              if (chunkOf == null) active.delete(rid);
              return chunkOf == null ? [1] : [...new TextEncoder().encode(chunkOf), 0];
            }
            case 'plugin:http|fetch_cancel':
            case 'plugin:http|fetch_cancel_body': active.delete(rid); return;
            default: throw new Error(`Unexpected command ${command}`);
          }
        },
      },
    });
  }, options);
}

/** Makes the fake service misbehave from now on (merged into what is already set). */
export function behave(page: Page, change: Partial<Behaviour>) {
  return page.evaluate((patch) => {
    const fixture = (window as unknown as { __workspace: { behave: Record<string, unknown> } }).__workspace;
    Object.assign(fixture.behave, patch);
  }, change);
}

/** Lets answers that `holdLists` or `holdDetail` kept waiting go, and stops holding. */
export function release(page: Page) {
  return page.evaluate(() => (window as unknown as { __workspace: { release: () => void } }).__workspace.release());
}

const read = (page: Page): Promise<Fixture> => page.evaluate(() => (window as unknown as { __workspace: Fixture }).__workspace);

/** Requests the fake service saw, oldest first. */
export async function requests(page: Page): Promise<RecordedRequest[]> {
  return (await read(page)).requests;
}

/** The addresses the app asked the system to open (downloads, the sign-in page of a provider), oldest first. */
export async function openedExternally(page: Page): Promise<string[]> {
  return (await read(page)).opened;
}

/** Requests the fake service didn't know. */
export async function unexpectedRequests(page: Page): Promise<string[]> {
  return (await read(page)).unexpected;
}

/** What the fake service holds now: agents, skills, connectors and what is attached to which agent. */
export async function stored(page: Page): Promise<{
  agents: Record<string, unknown>[]; skills: Record<string, unknown>[]; connectors: Record<string, unknown>[];
  attachedSkills: Record<string, string[]>; attachedConnectors: Record<string, { connector: string; enabled_tools: string[] | null }[]>;
}> {
  return (await read(page)).data as never;
}
