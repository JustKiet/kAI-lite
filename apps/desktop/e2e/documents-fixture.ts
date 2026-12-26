import type { Page } from '@playwright/test';

/**
 * A fake knowledge, conversation and chat service behind the Tauri HTTP plugin, for the Documents screens and their
 * assistant. The JSON follows services/svc-knowledge (`{ documents }`, job `status`, `ingestion`, chunks, the upload
 * reservation, confirm and job polling) and services/svc-chat (`POST /chat/query` answers a server-sent event stream:
 * START, TOOL_CALL, TOOL_RESULT, DELTA, COMPLETED).
 *
 * Every request is recorded on `window.__documents.requests`; a request the fixture doesn't know answers 404 and is
 * listed on `window.__documents.unexpected`. The shell's own account and settings calls (`/me`, `/users/me/…`) also
 * answer 404 but are not listed: they are not this area's.
 *
 * What the service does with an upload follows the real one: a reservation (`PENDING` job and a storage URL), the bytes
 * `PUT` to that URL, a confirm that queues the job, then each poll of `/ingestion/jobs` moves a job one step
 * (`EXTRACTING`, then `COMPLETED`; a file whose name contains "fail" ends `FAILED` with the service's own reason).
 * `behave()` makes it misbehave on purpose and `release()` lets a held upload finish.
 */
export interface DocumentsFixtureOptions {
  /** How many documents the library holds: the eight named ones, then older filler. Default 8. */
  total?: number;
  /** A library with nothing in it yet. */
  empty?: boolean;
  /** What the service does wrong from the first request (see `behave()` to change it later). */
  behaviour?: Partial<Behaviour>;
  /** The language in the member's profile. */
  locale?: 'en' | 'vi';
}

/** What the fake service does wrong on purpose, changed while a test runs with `behave()`. */
export interface Behaviour {
  /** Answer the next N storage `PUT`s with `putStatus` instead of storing the file. */
  failPuts: number;
  putStatus: number;
  /** Keep every storage `PUT` waiting until `release()`. */
  holdPuts: boolean;
  /** Answer the chunk edit, the delete and the page text with a server error. */
  failChunk: boolean;
  failDelete: boolean;
  failPages: boolean;
  /** Fail the document list itself. */
  failList: boolean;
}

export interface RecordedRequest { method: string; path: string; query: Record<string, string>; body: Record<string, unknown> | null }

interface Fixture { requests: RecordedRequest[]; unexpected: string[]; opened: string[] }

export async function documentsFixture(page: Page, options: DocumentsFixtureOptions = {}) {
  await page.addInitScript((config) => {
    type Body = Record<string, unknown>;
    type Reply = { status: number; type: string; chunks: string[]; hold?: Promise<void> };
    // The member administers the Procurement group, so uploads may go there as well as to themselves.
    const profile = {
      id: 'member', username: 'amy', full_name: 'Amy Le', settings: { locale: config.locale ?? 'en' },
      group_memberships: [{ group_id: 'group', role: 'GROUP_ADMIN' }],
    };
    const scopes = {
      org_role: 'ORG_MEMBER', group_ids: ['group'],
      scopes: [
        { scope_type: 'PERSONAL', scope_id: 'member', label: 'Personal' },
        { scope_type: 'GROUP', scope_id: 'group', label: 'Procurement' },
        { scope_type: 'ORG', scope_id: 'org', label: 'Northwind' },
      ],
    };

    // ---- documents: the board's eight rows, then older filler ----
    const now = Date.now();
    const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    const mime: Record<string, string> = {
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', csv: 'text/csv',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf', md: 'text/markdown',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const doc = (id: string, title: string, file: string, size: number, status: string, scope: string, scopeId: string,
      pages: number | null, minutes: number): Body => {
      const type = file.split('.').at(-1)!;
      return {
        id, title, original_filename: file, content_type: mime[type] ?? 'text/plain', size_bytes: size, status, scope_type: scope,
        scope_id: scopeId, total_pages: pages, can_manage: true, updated_at: ago(minutes), created_at: ago(minutes),
        document_type: type, owner_user_id: 'member', summary: status === 'COMPLETED' ? `Summary of ${title}.` : null,
        ingestion: {
          job_id: `job-${id}`, status, chunk_count: status === 'COMPLETED' ? 12 : null,
          error: status === 'FAILED' ? 'No text could be extracted (empty document?)' : null,
          completed_at: status === 'COMPLETED' ? ago(minutes) : null,
        },
      };
    };
    const named = [
      doc('q3', 'Q3 board pack', 'q3-board-pack.pptx', 13_100_000, 'EXTRACTING', 'ORG', 'org', null, 0),
      doc('release', 'Release checklist', 'release-checklist.csv', 12_000, 'QUEUED', 'PROJECT', 'project-onboarding', null, 0),
      doc('pricing', 'Pricing model v4', 'pricing-model-v4.xlsx', 820_000, 'SUMMARIZING', 'PERSONAL', 'member', 6, 1),
      doc('risk', 'risk_scores.csv', 'risk_scores.csv', 182_000, 'COMPLETED', 'CONVERSATION', 'chat-supplier', null, 15),
      doc('audit', 'Supplier audit 2026', 'supplier-audit-2026.pdf', 3_200_000, 'COMPLETED', 'GROUP', 'group', 48, 120),
      doc('interview', 'Interview notes', 'interview-notes.md', 0, 'FAILED', 'PERSONAL', 'member', null, 1_440),
      // Somebody else's: the member can read it but not edit or delete it.
      { ...doc('arcadia', 'Arcadia contract 2024', 'arcadia-contract-2024.docx', 410_000, 'COMPLETED', 'GROUP', 'group', 22, 1_500),
        can_manage: false, owner_user_id: 'colleague' },
      doc('handbook', 'Onboarding handbook', 'onboarding-handbook.pdf', 5_600_000, 'COMPLETED', 'ORG', 'org', 64, 4_320),
    ];
    const total = Math.max(named.length, config.total ?? named.length);
    const documents: Body[] = config.empty ? [] : [
      ...named,
      ...Array.from({ length: total - named.length }, (_, index) => doc(
        `filler-${index + 1}`, `Archive note ${String(index + 1).padStart(3, '0')}`, `archive-${index + 1}.pdf`, 90_000, 'COMPLETED',
        'ORG', 'org', 3, 5_000 + index * 10,
      )),
    ];

    // ---- conversations: one thread per assistant, kept for the session ----
    interface Turn { prompt: string; answer: string; blocks: unknown[] }
    const threads = new Map<string, { title: string; turns: Turn[] }>();
    const failed = [
      '**Three failed:**',
      '**Interview notes** — the file is empty. Upload the saved version.',
      '**scan_0921.pdf** — no text layer. Run it through OCR first.',
      '**Q2 survey.xlsx** — the workbook is password-protected. Remove the password and upload again.',
    ].join('\n\n');
    const reply = (prompt: string) => /fail/i.test(prompt) ? failed : `Reply to: ${prompt}`;

    // ---- chunks, uploads and what the person may do ----
    const chunkTexts = [
      'Suppliers are audited once a year. The audit covers payment terms, delivery performance and the quality of what was delivered.',
      'Findings are graded low, medium or high.\nA high finding opens a corrective action that must close within thirty days.',
      'Contracts renew automatically unless the buyer gives notice ninety days before the end of the term.',
    ];
    const chunks = new Map<string, Body[]>();
    const chunksOf = (id: string) => {
      const found = documents.find((item) => item.id === id);
      if (!found || found.status !== 'COMPLETED') return [];
      if (!chunks.has(id)) {
        chunks.set(id, chunkTexts.map((text, index) => ({
          id: `${id}-c${index + 1}`, chunk_index: index, text,
          metadata: index === 0 ? { H1: 'Audit scope' } : { H1: 'Findings', H2: index === 1 ? 'Grading' : 'Renewals' },
        })));
      }
      return chunks.get(id)!;
    };
    interface Job { job_id: string; filename: string; status: string; document_id: string | null; error: string | null; size: number; scope: Body; polls: number }
    const jobs = new Map<string, Job>();
    let reservations = 0;
    const behave: Behaviour = {
      failPuts: 0, putStatus: 500, holdPuts: false, failChunk: false, failDelete: false, failPages: false, failList: false,
      ...config.behaviour,
    };
    // Held uploads all wait on one gate, which `release()` opens (and closes behind them: `holdPuts` goes off).
    let gate: Promise<void> | undefined;
    let open: () => void = () => undefined;
    const hold = () => {
      gate ??= new Promise<void>((resolve) => { open = () => { gate = undefined; resolve(); }; });
      return gate;
    };

    const fixture: { requests: unknown[]; unexpected: string[]; opened: string[]; behave: Behaviour; release: () => void } = {
      requests: [], unexpected: [], opened: [], behave, release: () => { behave.holdPuts = false; open(); },
    };
    Object.assign(window, { __documents: fixture });

    const json = (value: unknown, status = 200): Reply => ({
      status, type: 'application/json', chunks: status === 204 ? [] : [JSON.stringify(value)],
    });
    const frame = (event: Body, id?: string) => `${id ? `id: ${id}\n` : ''}data: ${JSON.stringify(event)}\n\n`;

    function route(method: string, url: URL, body: Body | null): Reply {
      const path = url.pathname;
      const params = url.searchParams;
      if (path === '/documents/search') {
        const term = (params.get('q') ?? '').toLowerCase();
        return json({ documents: documents.filter((item) => String(item.title).toLowerCase().includes(term)).slice(0, 10) });
      }
      if (path === '/documents' && method === 'GET') {
        if (behave.failList) return json({ detail: 'Unavailable' }, 503);
        const type = params.get('scope_type');
        const scopeId = params.get('scope_id');
        const ids = params.get('ids')?.split(',');
        return json({ documents: documents.filter((item) => (!type || item.scope_type === type) && (!scopeId || item.scope_id === scopeId)
          && (!ids || ids.includes(String(item.id)))) });
      }
      const pages = path.match(/^\/documents\/([^/]+)\/pages\/(\d+)$/);
      if (pages) {
        if (behave.failPages) return json({ detail: 'Unavailable' }, 503);
        return json({ pages: [{ page_number: Number(pages[2]), content: `Text of page ${pages[2]}.` }] });
      }
      const chunkList = path.match(/^\/documents\/([^/]+)\/chunks$/);
      if (chunkList) return json({ chunks: chunksOf(chunkList[1]) });
      const chunk = path.match(/^\/documents\/([^/]+)\/chunks\/([^/]+)$/);
      if (chunk && method === 'PATCH' && body) {
        if (behave.failChunk) return json({ detail: 'Could not re-embed the chunk; nothing was changed' }, 502);
        const found = chunksOf(chunk[1]).find((part) => part.id === chunk[2]);
        if (!found) return json({ detail: 'Not found' }, 404);
        found.text = String(body.text);
        return json(found);
      }
      const download = path.match(/^\/documents\/([^/]+)\/download$/);
      if (download) {
        const found = documents.find((item) => item.id === download[1]);
        return found ? json({ url: `https://files.example/${found.original_filename}`, filename: found.original_filename }) : json({ detail: 'Not found' }, 404);
      }
      const one = path.match(/^\/documents\/([^/]+)$/);
      if (one && method === 'DELETE') {
        if (behave.failDelete) return json({ detail: 'Unavailable' }, 503);
        const at = documents.findIndex((item) => item.id === one[1]);
        if (at < 0) return json({ detail: 'Not found' }, 404);
        documents.splice(at, 1);
        return json(null, 204);
      }
      if (one) {
        const found = documents.find((item) => item.id === one[1]);
        return found ? json(found) : json({ detail: 'Not found' }, 404);
      }

      // ---- uploads: reserve, put the bytes, confirm, then poll ----
      if (path === '/ingestion/upload' && method === 'POST' && body) {
        const jobId = `job-upload-${++reservations}`;
        jobs.set(jobId, {
          job_id: jobId, filename: String(body.filename), status: 'PENDING', document_id: null, error: null,
          size: Number(body.size_bytes), scope: { scope_type: body.scope_type, scope_id: body.scope_id }, polls: 0,
        });
        return json({
          job_id: jobId, content_type: body.content_type ?? 'text/plain',
          upload_url: `http://localhost:8333/knowledge/${jobId}/${encodeURIComponent(String(body.filename))}`,
        }, 201);
      }
      const stored = path.match(/^\/knowledge\/([^/]+)\//);
      if (stored && method === 'PUT') {
        if (behave.failPuts > 0) {
          behave.failPuts -= 1;
          return json({ detail: 'Storage refused the file' }, behave.putStatus);
        }
        const reply = json(null, 200);
        return behave.holdPuts ? { ...reply, hold: hold() } : reply;
      }
      const job = path.match(/^\/ingestion\/jobs\/([^/]+)$/);
      if (job) {
        const found = jobs.get(job[1]);
        return found ? json({ job_id: found.job_id, filename: found.filename, status: found.status }) : json({ detail: 'Not found' }, 404);
      }
      const confirm = path.match(/^\/ingestion\/([^/]+)\/confirm$/);
      if (confirm && method === 'POST') {
        const found = jobs.get(confirm[1]);
        if (!found) return json({ detail: 'Not found' }, 404);
        found.status = 'QUEUED';
        found.document_id = `uploaded-${found.job_id}`;
        const created = doc(found.document_id, found.filename.replace(/\.[^.]+$/, ''), found.filename, found.size, 'QUEUED',
          String(found.scope.scope_type), String(found.scope.scope_id ?? 'member'), null, 0);
        created.id = found.document_id;
        documents.unshift(created);
        return json({ job_id: found.job_id, filename: found.filename, status: found.status });
      }
      if (path === '/ingestion/jobs') {
        const ids = (params.get('ids') ?? '').split(',').filter(Boolean);
        return json({
          jobs: ids.flatMap((id) => {
            const found = jobs.get(id);
            if (!found) return [];
            // Each poll moves a running job one step: QUEUED, then EXTRACTING, then done (or failed).
            if (found.status === 'QUEUED' || found.status === 'EXTRACTING') {
              found.polls += 1;
              found.status = found.polls < 2 ? 'EXTRACTING' : /fail/i.test(found.filename) ? 'FAILED' : 'COMPLETED';
              const record = documents.find((item) => item.id === found.document_id);
              if (record) {
                const ingestion = record.ingestion as Body;
                record.status = found.status;
                ingestion.status = found.status;
                if (found.status === 'COMPLETED') {
                  record.total_pages = 3;
                  record.summary = `Summary of ${record.title}.`;
                  ingestion.chunk_count = 3;
                  ingestion.completed_at = new Date().toISOString();
                }
                if (found.status === 'FAILED') {
                  found.error = 'No text could be extracted (empty document?)';
                  ingestion.error = found.error;
                }
              }
            }
            return [{ job_id: found.job_id, filename: found.filename, status: found.status, document_id: found.document_id, error: found.error }];
          }),
        });
      }

      if (path === '/agents') return json([{ id: 'default', name: 'Default agent', model_name: 'reasoner', visibility: 'ORG' }]);
      if (path === '/models') return json({ models: [{ id: 'reasoner', display_name: 'Reasoning model' }], default_model_id: 'reasoner' });
      if (path === '/projects') return json([]);
      if (path === '/conversations') {
        return json(Array.from(threads, ([id, thread]) => ({
          id, title: thread.title, project_id: null, created_at: ago(0), updated_at: ago(0), active_run: null,
        })));
      }
      const thread = path.match(/^\/conversations\/([^/]+)(\/turns\/settled|\/messages\/rich)?$/);
      if (thread && thread[1] !== 'undefined') {
        const known = threads.get(thread[1]);
        if (!known) return json({ detail: 'Not found' }, 404);
        if (thread[2] === '/turns/settled') return json({ settled: true });
        if (thread[2] === '/messages/rich') {
          return json(known.turns.flatMap((turn, index) => [
            { id: `q-${thread[1]}-${index}`, role: 'user', turn_seq: index + 1, content: turn.prompt },
            {
              id: `a-${thread[1]}-${index}`, role: 'assistant', turn_seq: index + 1, content: turn.answer,
              metadata: { contentBlocks: turn.blocks },
            },
          ]));
        }
        return json({ id: thread[1], title: known.title, project_id: null, created_at: ago(0), updated_at: ago(0), active_run: null });
      }

      if (path === '/chat/query' && method === 'POST' && body) {
        const content = String(body.content);
        const context = body.page_context as { pathname?: string } | undefined;
        const id = typeof body.conversation_id === 'string' ? body.conversation_id
          : context?.pathname === '/documents' ? 'list-thread' : 'doc-thread';
        const known = threads.get(id) ?? { title: content.slice(0, 60), turns: [] };
        threads.set(id, known);
        const answer = reply(content);
        const blocks = [
          { kind: 'trace', id: `trace-${known.turns.length}`, steps: [
            { id: `call-${known.turns.length}`, toolName: 'retrieve_relevant_documents', status: 'resolved' },
          ] },
          { kind: 'text', id: `text-${known.turns.length}`, content: answer },
        ];
        known.turns.push({ prompt: content, answer, blocks });
        const turn = known.turns.length;
        const call = `call-${turn - 1}`;
        return {
          status: 200, type: 'text/event-stream', chunks: [
            frame({ type: 'START', conversation_id: id, run_id: `run-${id}-${turn}`, turn_seq: turn }),
            frame({ type: 'TOOL_CALL', tool_calls: [{ id: call, name: 'retrieve_relevant_documents' }] }, `${turn}-0`),
            frame({ type: 'TOOL_RESULT', tool_call_id: call }, `${turn}-1`),
            frame({ type: 'DELTA', content: answer }, `${turn}-2`),
            frame({ type: 'COMPLETED', content: answer, content_blocks: blocks }, `${turn}-3`),
          ],
        };
      }
      // The account and its settings (`/me`, `/users/me/…`) belong to the shell, not to Documents. Nothing here answers
      // them: the app stays quiet when it can't load them, and they don't count as unexpected.
      if (/^\/(me|users\/me)(\/|$)/.test(path)) return json({ detail: 'Not found' }, 404);
      fixture.unexpected.push(`${method} ${path}`);
      return json({ detail: `Unexpected request: ${method} ${path}` }, 404);
    }

    let signedIn = false;
    let next = 1;
    const active = new Map<number, Reply>();
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: Body | Uint8Array, invokeOptions?: { headers: Record<string, string> }) {
          const result = () => ({ access_token: 'documents-fixture', profile, scopes });
          const rid = Number('rid' in args ? args.rid : 0);
          switch (command) {
            case 'session_access': return signedIn ? result() : null;
            case 'sign_in': signedIn = true; return result();
            case 'sign_out': signedIn = false; return;
            case 'open_external': fixture.opened.push(String((args as Body).url)); return;
            case 'plugin:http|fetch': {
              const request = JSON.parse(decodeURIComponent(invokeOptions!.headers['client-config']));
              const url = new URL(request.url);
              let body: Body | null = null;
              try { body = JSON.parse(new TextDecoder().decode(args as Uint8Array)); } catch { body = null; }
              fixture.requests.push({ method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
              const requestId = next++;
              active.set(requestId, route(request.method, url, body));
              return requestId;
            }
            case 'plugin:http|fetch_send': {
              const response = active.get(rid)!;
              if (response.hold) await response.hold;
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

/** Makes the fake service misbehave from now on (merged into what is already set). */
export function behave(page: Page, change: Partial<Behaviour>) {
  return page.evaluate((patch) => {
    const fixture = (window as unknown as { __documents: { behave: Record<string, unknown> } }).__documents;
    Object.assign(fixture.behave, patch);
  }, change);
}

/** Lets uploads that `holdPuts` kept waiting finish. */
export function release(page: Page) {
  return page.evaluate(() => (window as unknown as { __documents: { release: () => void } }).__documents.release());
}

const read = (page: Page): Promise<Fixture> => page.evaluate(() => (window as unknown as { __documents: Fixture }).__documents);

/** Requests the fake service saw, oldest first. */
export async function requests(page: Page): Promise<RecordedRequest[]> {
  return (await read(page)).requests;
}

/** The bodies of the chat queries sent so far, oldest first. */
export async function chatQueries(page: Page): Promise<Record<string, unknown>[]> {
  return (await requests(page)).filter((item) => item.method === 'POST' && item.path === '/chat/query').map((item) => item.body!);
}

/** The addresses the app asked the system to open (downloads, links), oldest first. */
export async function openedExternally(page: Page): Promise<string[]> {
  return (await read(page)).opened;
}

/** Requests the fake service didn't know. */
export async function unexpectedRequests(page: Page): Promise<string[]> {
  return (await read(page)).unexpected;
}
