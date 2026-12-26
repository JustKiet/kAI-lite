import type { Page } from '@playwright/test';

/**
 * A fake svc-identity, svc-agent-mgmt and svc-knowledge behind the Tauri HTTP plugin, for Admin. The JSON is what the Go
 * services return (services/svc-identity/internal/identity: org.go, invitations.go, me.go) and so are their rules:
 *
 * - `GET /org/members` lists active members; `?include_deactivated=true` is for organization admins only (403 otherwise).
 * - `PATCH /org/members/:id` is for organization admins; a removed account must be reactivated first (400), and the
 *   only active admin cannot be demoted (400). `DELETE` refuses yourself and the only admin (400), deactivates the
 *   account and deletes its group memberships. `POST …/reactivate` brings it back without its groups.
 * - `POST /org/groups` is for organization admins and refuses a name that exists in any letter case (400).
 *   `DELETE /org/groups/:id` keeps its sub-groups (they lose their parent).
 * - A group's members are changed by its group admins and by organization admins. Adding needs an active member (400),
 *   and removing someone records an exclusion so a later sign-in sync does not put them back.
 * - `POST /org/invitations` answers 201 with `temporary_password: null`; `create_account: true`, an existing member
 *   and a pending invitation for the same email are all 400. The list says `account_creation: false`.
 * - Group documents are listed to the group's members only, as in svc-knowledge.
 *
 * `window.__admin` also holds switches a test can flip while the window is open: `failReads`, `failShared`, `failWrites`,
 * `delay` and `storageDelay` (how long the upload to object storage takes).
 *
 * Every request is recorded on `window.__admin.requests`; one the fixture does not know answers 404 and is listed on
 * `window.__admin.unexpected`. `window.__admin.setServerRole(role)` changes the signed-in person's roles on the server
 * only, the way another administrator would, so the window's cached session is stale until it syncs again.
 */
export type AdminRole = 'org-admin' | 'group-admin' | 'member';

export interface AdminFixtureOptions {
  /** Who is signed in. Default: an organization admin who also administers Finance. */
  role?: AdminRole;
  locale?: 'en' | 'vi';
  /** Answer reads of the member list with 503 until `window.__admin.failReads = false`. */
  failReads?: boolean;
  /** Answer reads of agents, skills, connectors and documents with 503 until `window.__admin.failShared = false`. */
  failShared?: boolean;
  /** Answer every change (anything but a read) with 500 until `window.__admin.failWrites = false`. */
  failWrites?: boolean;
  /**
   * Hold back the answers of Identity, Agent management and Knowledge this many milliseconds, so a screen can be seen
   * while it loads. `window.__admin.delay` changes it while the window is open.
   */
  delay?: number;
  /** Nothing shared and nobody invited yet: no groups, invitations, agents, skills, connectors of the organization's own or documents. */
  empty?: boolean;
  /**
   * The roles the server holds once this person has signed in, when they differ from `role`: the window's session keeps
   * what it synced at sign-in, so it is stale from the first screen on (an administrator changed the role meanwhile).
   */
  changedTo?: AdminRole;
}

export interface RecordedRequest { method: string; path: string; query: Record<string, string>; body: Record<string, unknown> | null; bytes: number }

export async function adminFixture(page: Page, options: AdminFixtureOptions = {}) {
  await page.addInitScript((config) => {
    type Body = Record<string, unknown>;
    type Reply = { status: number; type: string; chunks: string[]; delay?: number };
    type Role = 'org-admin' | 'group-admin' | 'member';

    const now = Date.now();
    const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    const state = {
      requests: [] as unknown[], unexpected: [] as string[], failReads: Boolean(config.failReads), failShared: Boolean(config.failShared), failWrites: Boolean(config.failWrites),
      delay: config.delay ?? 0, storageDelay: 0, syncs: 0,
    };

    // ---- the signed-in person (user id `linh`), and what the server believes about their roles ----
    let role: Role = config.role ?? 'org-admin';
    const orgRole = () => role === 'org-admin' ? 'ORG_ADMIN' : 'MEMBER';

    // ---- people ----
    interface Person { user_id: string; username: string; email: string; full_name: string; role: 'ORG_ADMIN' | 'MEMBER'; status: 'active' | 'deactivated'; deactivated_at: string | null }
    const person = (id: string, name: string, orgRoleOf: 'ORG_ADMIN' | 'MEMBER' = 'MEMBER', status: 'active' | 'deactivated' = 'active'): Person => ({
      user_id: id, username: id, email: `${id}@northwind.example`, full_name: name, role: orgRoleOf, status,
      deactivated_at: status === 'deactivated' ? ago(60 * 24 * 3) : null,
    });
    const people: Person[] = [
      person('an', 'An Tran'), person('bao', 'Bao Le'), person('chi', 'Chi Vo'), person('dung', 'Dung Hoang'),
      person('em', 'Em Ngo'), person('giang', 'Giang Do'), person('ha', 'Ha Bui'), person('hieu', 'Hieu Phan'),
      person('linh', 'Linh Pham', 'ORG_ADMIN'), person('minh', 'Minh Nguyen'), person('nam', 'Nam Dang'),
      person('oanh', 'Oanh Vu'), person('phuc', 'Phuc Ly', 'MEMBER', 'deactivated'), person('quy', 'Quy Truong', 'MEMBER', 'deactivated'),
    ];
    const self = () => people.find((item) => item.user_id === 'linh')!;
    self().role = orgRole();

    // ---- groups, memberships, exclusions ----
    interface Group { id: string; organization_id: string; parent_group_id: string | null; name: string; description: string | null; created_by: string }
    const group = (id: string, name: string, description: string | null, parent: string | null = null): Group => ({
      id, organization_id: 'org', parent_group_id: parent, name, description, created_by: 'linh',
    });
    let groups: Group[] = [
      group('finance', 'Finance', 'Accounts payable, budgets and audits'),
      group('procurement', 'Procurement', 'Supplier contracts and audits', 'finance'),
      group('operations', 'Operations', 'Facilities, travel and IT requests'),
      group('engineering', 'Engineering', 'Product and platform'),
    ];
    interface Membership { group_id: string; user_id: string; role: 'GROUP_ADMIN' | 'MEMBER'; source: 'IDP' | 'MANUAL' }
    let memberships: Membership[] = [
      { group_id: 'finance', user_id: 'bao', role: 'GROUP_ADMIN', source: 'IDP' },
      { group_id: 'finance', user_id: 'an', role: 'MEMBER', source: 'MANUAL' },
      { group_id: 'finance', user_id: 'chi', role: 'MEMBER', source: 'IDP' },
      { group_id: 'procurement', user_id: 'minh', role: 'GROUP_ADMIN', source: 'MANUAL' },
      { group_id: 'procurement', user_id: 'dung', role: 'MEMBER', source: 'MANUAL' },
      { group_id: 'operations', user_id: 'chi', role: 'GROUP_ADMIN', source: 'MANUAL' },
      { group_id: 'operations', user_id: 'em', role: 'MEMBER', source: 'IDP' },
      { group_id: 'engineering', user_id: 'giang', role: 'GROUP_ADMIN', source: 'MANUAL' },
      { group_id: 'engineering', user_id: 'ha', role: 'MEMBER', source: 'MANUAL' },
    ];
    const seedSelf = () => {
      memberships = memberships.filter((item) => item.user_id !== 'linh');
      if (config.empty) return;
      if (role === 'org-admin') {
        memberships.unshift({ group_id: 'finance', user_id: 'linh', role: 'GROUP_ADMIN', source: 'MANUAL' }, { group_id: 'operations', user_id: 'linh', role: 'MEMBER', source: 'MANUAL' });
      } else if (role === 'group-admin') {
        memberships.unshift({ group_id: 'finance', user_id: 'linh', role: 'GROUP_ADMIN', source: 'MANUAL' });
      } else memberships.unshift({ group_id: 'procurement', user_id: 'linh', role: 'MEMBER', source: 'MANUAL' });
    };
    seedSelf();
    const exclusions: { group_id: string; user_id: string }[] = [];

    // ---- invitations ----
    interface Invitation {
      id: string; email: string; role: 'ORG_ADMIN' | 'MEMBER'; group_ids: string[]; status: 'pending' | 'accepted' | 'revoked';
      invited_by: string; account_created: boolean; created_at: string; accepted_at: string | null;
    }
    let invitations: Invitation[] = [
      { id: 'inv-anna', email: 'anna.ho@northwind.example', role: 'MEMBER', group_ids: ['finance', 'procurement'], status: 'pending', invited_by: 'linh', account_created: false, created_at: '2026-10-08T03:00:00Z', accepted_at: null },
      { id: 'inv-tom', email: 'tom.ly@northwind.example', role: 'ORG_ADMIN', group_ids: [], status: 'pending', invited_by: 'linh', account_created: false, created_at: '2026-10-07T03:00:00Z', accepted_at: null },
    ];
    let counter = 1;
    let uploaded: { filename: string; scope_type: string; scope_id: string } | undefined;
    let archive = '';

    // ---- shared resources (svc-agent-mgmt) ----
    interface Agent { id: string; name: string; description: string | null; model_name: string; reasoning_effort: string | null; visibility: string; group_id: string | null; organization_id: string | null; hidden_from_members: boolean }
    let agents: Agent[] = [
      { id: 'a-mine', name: 'My scratchpad', description: null, model_name: 'gpt-5.4-mini', reasoning_effort: null, visibility: 'PERSONAL', group_id: null, organization_id: 'org', hidden_from_members: false },
      { id: 'a-research', name: 'Research assistant', description: null, model_name: 'gpt-5.4-mini', reasoning_effort: null, visibility: 'ORG', group_id: null, organization_id: 'org', hidden_from_members: false },
      { id: 'a-contract', name: 'Contract reviewer', description: null, model_name: 'claude-sonnet', reasoning_effort: null, visibility: 'ORG', group_id: null, organization_id: 'org', hidden_from_members: true },
      { id: 'a-ledger', name: 'Ledger helper', description: null, model_name: 'gpt-5.4-mini', reasoning_effort: null, visibility: 'GROUP', group_id: 'finance', organization_id: 'org', hidden_from_members: false },
      { id: 'a-runbook', name: 'Runbook guide', description: null, model_name: 'gpt-5.4-mini', reasoning_effort: null, visibility: 'GROUP', group_id: 'engineering', organization_id: 'org', hidden_from_members: false },
    ];
    interface Skill { id: string; name: string; display_name: string; description: string; source_type: string; visibility: string; group_id: string | null; organization_id: string | null; hidden_from_members: boolean; allowed_tools: string[] | null }
    let skills: Skill[] = [
      { id: 's-meeting', name: 'meeting-notes', display_name: 'Meeting notes', description: 'Turn a transcript into minutes.', source_type: 'zip', visibility: 'ORG', group_id: null, organization_id: 'org', hidden_from_members: false, allowed_tools: null },
      { id: 's-release', name: 'release-notes', display_name: 'Release notes', description: 'Draft release notes.', source_type: 'form', visibility: 'ORG', group_id: null, organization_id: 'org', hidden_from_members: true, allowed_tools: null },
      { id: 's-close', name: 'month-end', display_name: 'Month-end close', description: 'Checklist for the close.', source_type: 'form', visibility: 'GROUP', group_id: 'finance', organization_id: 'org', hidden_from_members: false, allowed_tools: null },
    ];
    interface Connector {
      id: string; slug: string; name: string; url: string; description: string; transport: string; auth_type: string; is_builtin: boolean;
      builtin_key: string | null; can_manage: boolean; has_credential: boolean; auth_status: string; tools: { name: string }[];
      visibility: string; group_id: string | null; organization_id: string | null; last_error: string | null; last_checked_at: string | null;
    }
    const tools = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `tool_${index + 1}` }));
    let connectors: Connector[] = [
      { id: 'c-github', slug: 'github', name: 'GitHub', url: 'https://mcp.github.example', description: '', transport: 'streamable_http', auth_type: 'oauth2', is_builtin: false, builtin_key: null, can_manage: true, has_credential: false, auth_status: 'needs_auth', tools: tools(18), visibility: 'ORG', group_id: null, organization_id: 'org', last_error: null, last_checked_at: null },
      { id: 'c-sentry', slug: 'sentry', name: 'Sentry', url: 'https://mcp.sentry.example', description: '', transport: 'streamable_http', auth_type: 'header', is_builtin: false, builtin_key: null, can_manage: true, has_credential: false, auth_status: 'needs_auth', tools: tools(7), visibility: 'GROUP', group_id: 'engineering', organization_id: 'org', last_error: null, last_checked_at: null },
      { id: 'c-documents', slug: 'documents', name: 'Documents', url: '', description: 'Search and read the knowledge base.', transport: 'streamable_http', auth_type: 'none', is_builtin: true, builtin_key: 'documents', can_manage: false, has_credential: false, auth_status: 'not_required', tools: tools(4), visibility: 'PERSONAL', group_id: null, organization_id: 'org', last_error: null, last_checked_at: null },
      { id: 'c-calendar', slug: 'calendar', name: 'Calendar', url: '', description: 'Calendar events, attendees and recurrence.', transport: 'streamable_http', auth_type: 'none', is_builtin: true, builtin_key: 'calendar', can_manage: false, has_credential: false, auth_status: 'not_required', tools: tools(6), visibility: 'PERSONAL', group_id: null, organization_id: 'org', last_error: null, last_checked_at: null },
      { id: 'c-exa', slug: 'exa', name: 'Web Search (EXA)', url: '', description: 'Web search using EXA with source URLs.', transport: 'streamable_http', auth_type: 'none', is_builtin: true, builtin_key: 'exa', can_manage: false, has_credential: false, auth_status: 'not_required', tools: tools(1), visibility: 'PERSONAL', group_id: null, organization_id: 'org', last_error: null, last_checked_at: null },
    ];
    const mime = 'application/octet-stream';
    interface Doc { id: string; title: string; original_filename: string; content_type: string; size_bytes: number; status: string; scope_type: string; scope_id: string; total_pages: number | null; can_manage: boolean; updated_at: string; created_at: string; document_type: string; owner_user_id: string; ingestion: Body }
    const doc = (id: string, title: string, file: string, size: number, status: string, scope: string, scopeId: string, minutes: number, owner = 'linh'): Doc => ({
      id, title, original_filename: file, content_type: mime, size_bytes: size, status, scope_type: scope, scope_id: scopeId, total_pages: null,
      can_manage: true, updated_at: ago(minutes), created_at: ago(minutes), document_type: file.split('.').at(-1)!, owner_user_id: owner,
      ingestion: { job_id: `job-${id}`, status, chunk_count: status === 'COMPLETED' ? 12 : null, completed_at: status === 'COMPLETED' ? ago(minutes) : null,
        error: status === 'FAILED' ? 'No text could be extracted (empty document?)' : null },
    });
    let documents: Doc[] = [
      doc('d-q3', 'Q3 board pack', 'q3-board-pack.pptx', 13_100_000, 'EXTRACTING', 'ORG', 'org', 0),
      doc('d-holiday', 'Holiday calendar 2027', 'holiday.csv', 64_000, 'QUEUED', 'ORG', 'org', 0),
      doc('d-brand', 'Brand guidelines', 'brand.pdf', 2_400_000, 'FAILED', 'ORG', 'org', 12, 'an'),
      doc('d-handbook', 'Employee handbook', 'handbook.docx', 840_000, 'COMPLETED', 'ORG', 'org', 60 * 5, 'bao'),
      doc('d-audit', 'Supplier audit 2026', 'audit.pdf', 1_900_000, 'COMPLETED', 'GROUP', 'finance', 60 * 30, 'bao'),
      doc('d-design', 'Platform design notes', 'design.md', 22_000, 'COMPLETED', 'GROUP', 'engineering', 60 * 2, 'giang'),
    ];

    if (config.empty) {
      groups = [];
      memberships = [];
      invitations = [];
      agents = agents.filter((item) => item.visibility === 'PERSONAL');
      skills = [];
      connectors = connectors.filter((item) => item.is_builtin);
      documents = [];
    }

    // ---- plumbing ----
    const active = new Map<number, Reply>();
    let nextRequest = 1;
    Object.assign(window, {
      __admin: state,
      /** Change the signed-in person's roles on the server only. The window's session stays as it was until it syncs. */
      __setServerRole: (next: Role) => { role = next; self().role = orgRole(); seedSelf(); },
    });

    const reply = (value: unknown, status = 200): Reply => ({ status, type: 'application/json', chunks: status === 204 ? [] : [JSON.stringify(value)] });
    const refuse = (status: number, detail: unknown) => reply({ detail }, status);
    const forbidden = () => refuse(403, 'Insufficient role');

    const isOrgAdmin = () => role === 'org-admin';
    const groupRoleOf = (groupId: string) => memberships.find((item) => item.group_id === groupId && item.user_id === 'linh')?.role;
    const canManageGroup = (groupId: string) => isOrgAdmin() || groupRoleOf(groupId) === 'GROUP_ADMIN';
    const inGroup = (groupId: string) => memberships.some((item) => item.group_id === groupId && item.user_id === 'linh');
    const activePerson = (id: string) => people.find((item) => item.user_id === id && item.status === 'active');
    const member = (item: Membership) => {
      const base = people.find((entry) => entry.user_id === item.user_id)!;
      return { user_id: base.user_id, username: base.username, email: base.email, full_name: base.full_name, role: item.role, source: item.source };
    };

    function me() {
      return {
        id: 'linh', username: 'linh', email: 'linh@northwind.example', organization_id: 'org', org_role: orgRole(),
        group_memberships: memberships.filter((item) => item.user_id === 'linh').map((item) => ({ group_id: item.group_id, role: item.role })),
        full_name: 'Linh Pham', date_of_birth: null, created_at: '2026-01-05T03:00:00Z', settings: { locale: config.locale ?? 'en', week_start: null, hour_cycle: null },
      };
    }
    function scopes() {
      const own = memberships.filter((item) => item.user_id === 'linh');
      return {
        org_role: orgRole(), group_ids: own.map((item) => item.group_id),
        scopes: [
          { scope_type: 'PERSONAL', scope_id: 'linh', label: 'Personal' },
          ...own.map((item) => ({ scope_type: 'GROUP', scope_id: item.group_id, label: groups.find((entry) => entry.id === item.group_id)?.name ?? '' })),
          { scope_type: 'ORG', scope_id: 'org', label: 'Northwind' },
        ],
      };
    }

    function route(method: string, url: URL, binary: Uint8Array): Reply {
      const path = url.pathname;
      const text = new TextDecoder().decode(binary);
      // The services take JSON; object storage takes the file's bytes, which are not.
      let parsed: Body | null = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
      const body = (): Body => parsed ?? {};
      const query = Object.fromEntries(url.searchParams);
      state.requests.push({ method, path, query, body: parsed, bytes: binary.length });
      const parts = path.split('/').filter(Boolean).map(decodeURIComponent);

      // The shell's own reads.
      if (path === '/conversations' || path === '/projects') return reply([]);
      if (/^\/users\/me(\/|$)/.test(path)) return refuse(404, 'Not found');
      if (path === '/me') return reply(me());
      if (path === '/models') {
        return reply({ models: [
          { id: 'gpt-5.4-mini', display_name: 'GPT‑5.4 mini', supports_reasoning_effort: false, reasoning_effort_levels: [] },
          { id: 'claude-sonnet', display_name: 'Claude Sonnet', supports_reasoning_effort: false, reasoning_effort_levels: [] },
        ] });
      }

      if (state.failWrites && method !== 'GET' && /^\/(org|agents|skills|mcp-connectors|documents)(\/|$)/.test(path)) return refuse(500, 'Something went wrong');

      // ---- identity: the organization ----
      if (path === '/org') {
        if (method === 'GET') return reply({ id: 'org', name: orgName, slug: 'northwind' });
        if (!isOrgAdmin()) return forbidden();
        const name = String(body().name ?? '').trim();
        if (!name) return refuse(422, 'name is required');
        orgName = name;
        return reply({ id: 'org', name: orgName, slug: 'northwind' });
      }
      if (path === '/org/groups') {
        if (method === 'GET') return reply({ groups });
        if (!isOrgAdmin()) return forbidden();
        const input = body() as { name?: string; description?: string; parent_group_id?: string };
        const name = String(input.name ?? '').trim();
        if (!name || name.length > 255) return refuse(422, 'name must be 1–255 characters');
        if (groups.some((item) => item.name.toLowerCase() === name.toLowerCase())) return refuse(400, 'An identity record with these values already exists');
        const created = group(`g-${counter++}`, name, input.description ?? null, input.parent_group_id ?? null);
        groups = [...groups, created];
        return reply(created, 201);
      }
      if (parts[0] === 'org' && parts[1] === 'groups' && parts.length === 3) {
        const target = groups.find((item) => item.id === parts[2]);
        if (!target) return refuse(404, 'Group not found');
        if (method === 'PATCH') {
          if (!canManageGroup(target.id)) return forbidden();
          const input = body() as { name?: string; description?: string };
          if (input.name != null) {
            const name = input.name.trim();
            if (groups.some((item) => item.id !== target.id && item.name.toLowerCase() === name.toLowerCase())) return refuse(400, 'An identity record with these values already exists');
            target.name = name;
          }
          if (input.description != null) target.description = input.description || null;
          return reply(target);
        }
        if (method === 'DELETE') {
          if (!isOrgAdmin()) return forbidden();
          groups = groups.filter((item) => item.id !== target.id).map((item) => item.parent_group_id === target.id ? { ...item, parent_group_id: null } : item);
          memberships = memberships.filter((item) => item.group_id !== target.id);
          return reply(null, 204);
        }
      }

      // ---- identity: members ----
      if (path === '/org/members' && method === 'GET') {
        if (state.failReads) return refuse(503, 'Unavailable');
        if (query.include_deactivated === 'true' && !isOrgAdmin()) return forbidden();
        return reply({ members: people.filter((item) => item.status === 'active' || query.include_deactivated === 'true') });
      }
      if (parts[0] === 'org' && parts[1] === 'members' && parts.length >= 3) {
        const target = people.find((item) => item.user_id === parts[2]);
        if (!isOrgAdmin()) return forbidden();
        if (!target) return refuse(404, 'Member not found');
        const admins = people.filter((item) => item.status === 'active' && item.role === 'ORG_ADMIN');
        if (parts.length === 4 && parts[3] === 'reactivate' && method === 'POST') {
          target.status = 'active';
          target.deactivated_at = null;
          return reply(target);
        }
        if (parts.length === 3 && method === 'PATCH') {
          const next = String(body().role ?? '');
          if (!['MEMBER', 'ORG_ADMIN'].includes(next)) return refuse(422, 'role must be MEMBER or ORG_ADMIN');
          if (target.status === 'deactivated') return refuse(400, 'Reactivate this account before changing its role');
          if (next === 'MEMBER' && admins.length === 1 && admins[0].user_id === target.user_id) return refuse(400, 'The organization needs at least one admin');
          target.role = next as Person['role'];
          return reply(target);
        }
        if (parts.length === 3 && method === 'DELETE') {
          if (target.user_id === 'linh') return refuse(400, 'You cannot remove yourself');
          if (target.role === 'ORG_ADMIN' && admins.length === 1) return refuse(400, 'The organization needs at least one admin');
          target.status = 'deactivated';
          target.deactivated_at = ago(0);
          memberships = memberships.filter((item) => item.user_id !== target.user_id);
          return reply(target);
        }
      }

      // ---- identity: a group's members ----
      if (parts[0] === 'org' && parts[1] === 'groups' && parts[3] === 'members') {
        const target = groups.find((item) => item.id === parts[2]);
        if (!target) return refuse(404, 'Group not found');
        if (parts.length === 4 && method === 'GET') {
          return reply({ members: memberships.filter((item) => item.group_id === target.id && activePerson(item.user_id)).map(member) });
        }
        if (!canManageGroup(target.id)) return forbidden();
        if (parts.length === 4 && method === 'POST') {
          const input = body() as { user_id?: string; role?: string };
          if (!input.user_id || !activePerson(input.user_id)) return refuse(400, 'Only active organization members can join its groups');
          const roleName = input.role === 'GROUP_ADMIN' ? 'GROUP_ADMIN' : 'MEMBER';
          memberships = memberships.filter((item) => !(item.group_id === target.id && item.user_id === input.user_id));
          const added: Membership = { group_id: target.id, user_id: input.user_id, role: roleName, source: 'MANUAL' };
          memberships.push(added);
          const gone = exclusions.findIndex((item) => item.group_id === target.id && item.user_id === input.user_id);
          if (gone >= 0) exclusions.splice(gone, 1);
          return reply(member(added), 201);
        }
        const found = memberships.find((item) => item.group_id === target.id && item.user_id === parts[4]);
        if (parts.length === 5 && !found) return refuse(404, 'Member not found');
        if (parts.length === 5 && method === 'PATCH') {
          const next = String(body().role ?? '');
          if (!['MEMBER', 'GROUP_ADMIN'].includes(next)) return refuse(422, 'role must be MEMBER or GROUP_ADMIN');
          found!.role = next as Membership['role'];
          found!.source = 'MANUAL';
          return reply(member(found!));
        }
        if (parts.length === 5 && method === 'DELETE') {
          memberships = memberships.filter((item) => item !== found);
          exclusions.push({ group_id: target.id, user_id: found!.user_id });
          return reply(null, 204);
        }
      }

      // ---- identity: invitations ----
      if (path === '/org/invitations') {
        if (!isOrgAdmin()) return forbidden();
        if (method === 'GET') return reply({ invitations: invitations.filter((item) => query.include_closed === 'true' || item.status === 'pending'), account_creation: false });
        const input = body() as { email?: string; role?: string; group_ids?: string[]; create_account?: boolean };
        const email = String(input.email ?? '').trim().toLowerCase();
        if (!/^\S+@\S+\.\S+$/.test(email) || !['MEMBER', 'ORG_ADMIN'].includes(String(input.role)) || !Array.isArray(input.group_ids)) return refuse(422, 'Invalid invitation');
        if (input.create_account) return refuse(400, 'Create the sign-in account in Authelia, then invite its email address.');
        if (people.some((item) => item.email.toLowerCase() === email) || invitations.some((item) => item.status === 'pending' && item.email === email)) {
          return refuse(400, 'This email already belongs to a member or has a pending invitation.');
        }
        if (input.group_ids.some((id) => !groups.some((item) => item.id === id))) return refuse(400, 'Unknown group');
        const created: Invitation = {
          id: `inv-${counter++}`, email, role: input.role as Invitation['role'], group_ids: input.group_ids, status: 'pending', invited_by: 'linh',
          account_created: false, created_at: ago(0), accepted_at: null,
        };
        invitations = [created, ...invitations];
        return reply({ ...created, temporary_password: null, account_setup_url: null }, 201);
      }
      if (parts[0] === 'org' && parts[1] === 'invitations' && parts.length === 3 && method === 'DELETE') {
        if (!isOrgAdmin()) return forbidden();
        const found = invitations.find((item) => item.id === parts[2]);
        if (!found) return refuse(404, 'Invitation not found');
        if (found.status === 'accepted') return refuse(400, 'This invitation was already accepted');
        found.status = 'revoked';
        return reply(null, 204);
      }

      // ---- agents, skills, connectors ----
      if (state.failShared && method === 'GET' && ['/agents', '/skills', '/mcp-connectors', '/documents'].includes(path)) return refuse(503, 'Unavailable');
      if (path === '/agents' && method === 'GET') {
        return reply(agents.filter((item) => item.visibility === 'PERSONAL' || isOrgAdmin() || (item.visibility === 'GROUP' && canManageGroup(item.group_id!))));
      }
      if (parts[0] === 'agents' && parts.length === 2) {
        const found = agents.find((item) => item.id === parts[1]);
        if (!found) return refuse(404, 'Agent not found');
        if (method === 'PATCH') {
          if (found.visibility === 'ORG' ? !isOrgAdmin() : found.visibility === 'GROUP' && !canManageGroup(found.group_id!)) return forbidden();
          const input = body() as { hidden_from_members?: boolean };
          if (input.hidden_from_members != null) found.hidden_from_members = input.hidden_from_members;
          return reply(found);
        }
        if (method === 'DELETE') { agents = agents.filter((item) => item !== found); return reply(null, 204); }
      }
      if (path === '/skills' && method === 'GET') {
        return reply(skills.filter((item) => isOrgAdmin() || (item.visibility === 'GROUP' && canManageGroup(item.group_id!))));
      }
      if (parts[0] === 'skills' && parts.length === 2 && !['upload-url', 'confirm-upload'].includes(parts[1])) {
        const found = skills.find((item) => item.id === parts[1]);
        if (!found) return refuse(404, 'Skill not found');
        if (method === 'PATCH') {
          const input = body() as { hidden_from_members?: boolean };
          if (input.hidden_from_members != null) found.hidden_from_members = input.hidden_from_members;
          return reply(found);
        }
        if (method === 'DELETE') { skills = skills.filter((item) => item !== found); return reply(null, 204); }
      }
      if (path === '/mcp-connectors' && method === 'GET') {
        return reply(connectors.filter((item) => item.is_builtin || isOrgAdmin() || (item.visibility === 'GROUP' && canManageGroup(item.group_id!))));
      }
      if (parts[0] === 'mcp-connectors' && parts.length >= 2) {
        const found = connectors.find((item) => item.id === parts[1]);
        if (!found) return refuse(404, 'Connector not found');
        if (parts[2] === 'test' && method === 'POST') {
          return found.id === 'c-sentry' ? reply({ status: 'unreachable', error: 'Connection refused', tools: null }) : reply({ status: 'ok', tools: found.tools });
        }
        if (parts.length === 2 && method === 'DELETE') { connectors = connectors.filter((item) => item !== found); return reply(null, 204); }
      }

      // ---- documents: a group's are listed to its members only ----
      if (path === '/documents' && method === 'GET') {
        return reply({ documents: documents.filter((item) => item.scope_type === 'ORG' || (item.scope_type === 'GROUP' && inGroup(item.scope_id))) });
      }
      if (parts[0] === 'documents' && parts.length === 2 && method === 'DELETE') {
        documents = documents.filter((item) => item.id !== parts[1]);
        return reply(null, 204);
      }
      // ---- skill packages and uploads: object storage (:8333) takes the bytes, the services take the paperwork ----
      if (path === '/skills/upload-url' && method === 'POST') return reply({ upload_id: 'upload-1', upload_url: 'http://localhost:8333/agent-skills/bundle.zip' }, 201);
      if (path === '/agent-skills/bundle.zip' && method === 'PUT') { archive = text; return { status: 200, type: 'text/plain', chunks: [] }; }
      if (path === '/skills/confirm-upload' && method === 'POST') {
        const input = body() as { upload_id?: string; display_name?: string; visibility?: string; group_id?: string };
        if (input.upload_id !== 'upload-1' || !input.display_name) return refuse(400, 'Unknown upload');
        // Agent management checks who may add to the place when the package is confirmed, then opens the archive.
        if (input.visibility === 'ORG' ? !isOrgAdmin() : !canManageGroup(String(input.group_id))) return forbidden();
        if (archive === 'invalid archive') return refuse(400, 'The package has no SKILL.md');
        const slug = input.display_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const created: Skill = {
          id: `s-${counter++}`, name: slug, display_name: input.display_name, description: '', source_type: 'zip', visibility: input.visibility ?? 'PERSONAL',
          group_id: input.group_id ?? null, organization_id: 'org', hidden_from_members: false, allowed_tools: null,
        };
        skills = [...skills, created];
        return reply(created, 201);
      }
      if (path === '/ingestion/upload' && method === 'POST') {
        const input = body() as { filename?: string; scope_type?: string; scope_id?: string };
        // The Knowledge service lists and accepts a group's documents for its members and admins only.
        if (input.scope_type === 'ORG' ? !isOrgAdmin() : input.scope_type === 'GROUP' ? !(canManageGroup(String(input.scope_id)) && (inGroup(String(input.scope_id)) || groupRoleOf(String(input.scope_id)) === 'GROUP_ADMIN')) : true) {
          return refuse(403, 'You cannot add documents there');
        }
        uploaded = { filename: input.filename ?? 'file', scope_type: input.scope_type!, scope_id: String(input.scope_id) };
        return reply({ job_id: 'job-up', upload_url: 'http://localhost:8333/knowledge/up/proof.txt', content_type: 'text/plain' }, 201);
      }
      if (path === '/knowledge/up/proof.txt' && method === 'PUT') return { status: 200, type: 'text/plain', chunks: [], delay: state.storageDelay };
      if (path === '/ingestion/job-up/confirm' && method === 'POST' && uploaded) {
        documents = [doc('d-up', uploaded.filename.replace(/\.[^.]+$/, ''), uploaded.filename, 5, 'QUEUED', uploaded.scope_type, uploaded.scope_id, 0), ...documents];
        return reply({ job_id: 'job-up', document_id: 'd-up', filename: uploaded.filename, status: 'QUEUED' });
      }
      // Uploading asks after the job once the bytes have arrived, and confirms it while it is still PENDING.
      if (path === '/ingestion/jobs/job-up' && method === 'GET' && uploaded) {
        return reply({ job_id: 'job-up', document_id: null, filename: uploaded.filename, status: 'PENDING' });
      }
      if (path === '/ingestion/jobs') {
        const ids = (query.ids ?? '').split(',');
        const found = documents.find((item) => item.id === 'd-up');
        if (!ids.includes('job-up') || !found) return reply({ jobs: [] });
        found.status = 'COMPLETED';
        found.ingestion = { ...found.ingestion, status: 'COMPLETED', chunk_count: 3 };
        return reply({ jobs: [{ job_id: 'job-up', document_id: 'd-up', filename: found.original_filename, status: 'COMPLETED' }] });
      }

      state.unexpected.push(`${method} ${path}`);
      return refuse(404, 'Not found');
    }
    let orgName = 'Northwind';

    // The native session keeps the profile it loaded until it is asked to sync again (`session_access` with `refresh`).
    let signedIn = false;
    let cached: { profile: ReturnType<typeof me>; scopes: ReturnType<typeof scopes> } | undefined;
    const session = (refresh: boolean) => {
      if (!cached || refresh) cached = { profile: me(), scopes: scopes() };
      return { access_token: 'admin-fixture', ...cached };
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: Body | Uint8Array, options?: { headers: Record<string, string> }) {
          const rid = Number('rid' in args ? args.rid : 0);
          switch (command) {
            case 'session_access': {
              const refresh = Boolean((args as Body).refresh);
              if (refresh) state.syncs += 1;
              return signedIn ? session(refresh) : null;
            }
            case 'sign_in': {
              signedIn = true;
              const signedInAs = session(true);
              if (config.changedTo) { role = config.changedTo; self().role = orgRole(); seedSelf(); }
              return signedInAs;
            }
            case 'sign_out': signedIn = false; cached = undefined; return;
            case 'plugin:http|fetch': {
              const request = JSON.parse(decodeURIComponent(options!.headers['client-config']));
              const id = nextRequest++;
              const url = new URL(request.url);
              const answer = route(request.method, url, args as Uint8Array);
              if (state.delay && /^\/(org|agents|skills|mcp-connectors|documents)(\/|$)/.test(url.pathname)) answer.delay = state.delay;
              active.set(id, answer);
              return id;
            }
            case 'plugin:http|fetch_send': {
              const response = active.get(rid)!;
              if (response.delay) await new Promise((resolve) => setTimeout(resolve, response.delay));
              return { rid, status: response.status, statusText: 'Fixture', headers: [['content-type', response.type]] };
            }
            case 'plugin:http|fetch_read_body': {
              const chunk = active.get(rid)?.chunks.shift();
              if (chunk == null) active.delete(rid);
              return chunk == null ? [1] : [...new TextEncoder().encode(chunk), 0];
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

/** The requests received so far, optionally only one method and path. */
export async function received(page: Page, method?: string, path?: string | RegExp): Promise<RecordedRequest[]> {
  const all = await page.evaluate(() => (window as unknown as { __admin: { requests: RecordedRequest[] } }).__admin.requests);
  return all.filter((request) => (!method || request.method === method)
    && (!path || (typeof path === 'string' ? request.path === path : new RegExp(path.source, path.flags).test(request.path))));
}

/** Requests the fixture did not recognise. A test that expects none checks this is empty. */
export const unexpected = (page: Page) => page.evaluate(() => (window as unknown as { __admin: { unexpected: string[] } }).__admin.unexpected);

/** Flips one of the fixture's failure switches while the window is open. */
export const flip = (page: Page, key: 'failReads' | 'failShared' | 'failWrites', on: boolean) =>
  page.evaluate(([name, value]) => { (window as unknown as { __admin: Record<string, unknown> }).__admin[name as string] = value; }, [key, on] as const);

/** How many times the window asked the session to sync roles with Identity again. */
export const syncs = (page: Page) => page.evaluate(() => (window as unknown as { __admin: { syncs: number } }).__admin.syncs);

/** Changes the signed-in person's roles on the server only: the window's session is stale until it syncs again. */
export const setServerRole = (page: Page, role: AdminRole) => page.evaluate((next) => (window as unknown as { __setServerRole: (role: string) => void }).__setServerRole(next), role);
