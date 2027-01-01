import type { Page } from '@playwright/test';

/**
 * The signed-in kAI session and the chat backend, answered in the page (Tauri's IPC is replaced), so the chat screens run with
 * no server. `rich` adds a project, a reviewer agent, documents, sources and generated files. Shared by chat.spec.ts and
 * any spec that needs a conversation.
 */
export async function installFixture(page: Page, rich = false) {
  await page.addInitScript((richChat) => {
    type FixtureResponse = { status: number; type: string; chunks: (string | Uint8Array)[] };
    const requests = new Map<number, FixtureResponse>();
    let nextRequest = 1;
    const id = 'test-thread';
    const projectId = 'test-project';
    const files = [
      { id: 'audit', title: 'Audit 2026', original_filename: 'audit.txt', status: 'COMPLETED', content_type: 'text/plain', size_bytes: 18 },
      { id: 'uploaded', title: 'proof.txt', original_filename: 'proof.txt', status: 'COMPLETED', content_type: 'text/plain', size_bytes: 5 },
    ];
    const artifact = {
      blob_id: 'output', name: 'summary.txt', mime: 'text/plain', size: 21,
      url: 'http://localhost:8333/conversation-artifacts/summary.txt?X-Amz-Signature=older-signature',
    };
    const thumbnails = [
      { blob_id: 'image', name: 'chart.png', mime: 'image/png', size: 68, url: 'http://localhost:8333/conversation-artifacts/chart.png' },
      { blob_id: 'archive', name: 'evidence.zip', mime: 'application/zip', size: 256, url: 'http://localhost:8333/conversation-artifacts/evidence.zip' },
    ];
    // `fixture.liveFiles` has the agent write two files while the reply is still running (before HOLD): a web page and a JSON list.
    const liveFiles = [
      { blob_id: 'page', name: 'report.html', mime: 'text/html', size: 420, url: 'http://localhost:8333/conversation-artifacts/report.html' },
      { blob_id: 'records', name: 'suppliers.json', mime: 'application/json', size: 160, url: 'http://localhost:8333/conversation-artifacts/suppliers.json' },
    ];
    const citations = [{ citation_type: 'document', title: files[0].title, source: files[0].id, content: 'Audit source passage' }];
    // `fixture.webSources` gives a reply eight web sources with long titles, for the source cards.
    const webSources = Array.from({ length: 8 }, (_, index) => ({
      citation_type: 'web', source: `https://news${index + 1}.example.com/markets/2026/a-very-long-article-path-${index + 1}`,
      title: `Source ${index + 1}: a long headline that runs well past the width of one card in the reply`,
      content: 'The start of the passage, long enough to need a second line and then to be cut short with an ellipsis at the end.',
    }));
    // `fixture.markdown` turns every reply into a Markdown document: a heading, a list, a table, code, links of every kind
    // (including ones that must stay plain text), an image that must not be fetched, and the marker of the first source.
    const markdownAnswer = (prompt: string) => [
      `## Findings for ${prompt}`,
      '',
      'The audit found **two** issues [1]. Read the [guide](https://example.com/guide), [write to us](mailto:someone@example.com) or [run this](javascript:alert(1)).',
      '',
      '![tracking pixel](https://example.com/pixel.png)',
      '',
      '- First point',
      '- Second point with `inline code`',
      '',
      '| Area | Result |',
      '| --- | --- |',
      '| Chat | Pass |',
      '',
      '```ts',
      'const answer: number = 42;',
      '```',
    ].join('\n');
    const replyTo = (prompt: string) => sessionStorage.getItem('fixture.markdown') ? markdownAnswer(prompt) : `Fixture reply to ${prompt}`;
    const access = {
      access_token: 'playwright-fixture',
      profile: { id: 'test-user', full_name: 'Linh Pham', username: 'linh', settings: { locale: sessionStorage.getItem('fixture.locale') ?? 'en' } },
      scopes: { org_role: 'member', group_ids: [] },
    };

    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: { rid: number } | Uint8Array, options?: { headers: { 'client-config': string } }) {
          const resource = 'rid' in args ? args.rid : 0;
          switch (command) {
            case 'plugin:event|listen': return 1;
            case 'plugin:event|unlisten': return;
            case 'vault_warning': return null;
            case 'session_access':
              if (sessionStorage.getItem('fixture.removed')) throw 'account_removed';
              return sessionStorage.getItem('fixture.session') ? access : null;
            case 'sign_in':
              sessionStorage.setItem('fixture.session', 'on');
              return access;
            case 'sign_out':
              sessionStorage.removeItem('fixture.session');
              return;
            case 'open_external': {
              // Links leave the app through this command, so what the person opened is what was passed here.
              const opened: string[] = JSON.parse(sessionStorage.getItem('fixture.opened') ?? '[]');
              opened.push((args as unknown as { url: string }).url);
              sessionStorage.setItem('fixture.opened', JSON.stringify(opened));
              return;
            }
            case 'plugin:http|fetch': {
              const config = JSON.parse(decodeURIComponent(options!.headers['client-config']));
              const url = new URL(config.url);
              const rid = nextRequest++;
              const prompts: string[] = JSON.parse(sessionStorage.getItem('fixture.prompts') ?? '[]');
              const completed = Number(sessionStorage.getItem('fixture.completed') ?? '0');
              const reserved = sessionStorage.getItem('fixture.threadTitle');
              const thread = { id, title: reserved || prompts[0], active_run: null, project_id: sessionStorage.getItem('fixture.threadProject') };
              const project = sessionStorage.getItem('fixture.project');
              const parseBody = () => JSON.parse(new TextDecoder().decode(args as Uint8Array));
              let response: FixtureResponse = { status: 200, type: 'application/json', chunks: ['{}'] };
              // `fixture.failQuery` and `fixture.failMessages` make those requests fail, for the error screens.
              if (url.pathname === '/chat/query' && config.method === 'POST' && sessionStorage.getItem('fixture.failQuery')) {
                response = { status: 500, type: 'application/json', chunks: [JSON.stringify({ detail: 'The model service is unavailable.' })] };
              } else if (url.pathname === `/conversations/${id}/messages/rich` && sessionStorage.getItem('fixture.failMessages')) {
                response = { status: 500, type: 'application/json', chunks: [JSON.stringify({ detail: 'Unavailable' })] };
              } else if (url.pathname === '/chat/query' && config.method === 'POST') {
                const query = parseBody();
                if (query.conversation_id !== (prompts.length || reserved ? id : undefined)) {
                  throw new Error('Chat query used the wrong conversation');
                }
                if (richChat && (!sessionStorage.getItem('fixture.indexed') || query.agent_id !== 'reviewer'
                  || query.mentioned_documents?.map((item: { document_id: string }) => item.document_id).sort().join() !== 'audit,uploaded')) {
                  throw new Error('Chat started without the selected agent or both indexed documents');
                }
                const turn = prompts.push(query.content);
                sessionStorage.setItem('fixture.prompts', JSON.stringify(prompts));
                const answer = replyTo(query.content);
                response = {
                  status: 200,
                  type: 'text/event-stream',
                  chunks: [
                    `data: ${JSON.stringify({ type: 'START', conversation_id: id, run_id: `run-${turn}`, turn_seq: turn })}\n\n`,
                    // `fixture.tools` runs one finished tool step (a web search) before the text.
                    ...(sessionStorage.getItem('fixture.tools') ? [
                      `id: ${turn}-t0\ndata: ${JSON.stringify({ type: 'TOOL_CALL', tool_calls: [{ id: `call-${turn}`, name: 'exa_web_search', connector_name: 'Web Search (EXA)' }] })}\n\n`,
                      `id: ${turn}-t1\ndata: ${JSON.stringify({ type: 'TOOL_RESULT', tool_call_id: `call-${turn}` })}\n\n`,
                    ] : []),
                    `id: ${turn}-0\ndata: ${JSON.stringify({ type: 'DELTA', content: answer })}\n\n`,
                    ...(sessionStorage.getItem('fixture.webSources') ? [
                      `id: ${turn}-w\ndata: ${JSON.stringify({ type: 'CITATIONS', citations: webSources })}\n\n`,
                    ] : []),
                    ...(sessionStorage.getItem('fixture.liveFiles') ? [
                      `id: ${turn}-f\ndata: ${JSON.stringify({ type: 'ARTIFACT', artifacts: liveFiles })}\n\n`,
                    ] : []),
                    // A held reply stays open until the test calls window.__release().
                    ...(sessionStorage.getItem('fixture.hold') ? ['HOLD'] : []),
                    // `fixture.citations` gives a reply its source without the rest of the rich project flow.
                    ...(richChat || sessionStorage.getItem('fixture.citations') ? [
                      `id: ${turn}-1\ndata: ${JSON.stringify({ type: 'CITATIONS', citations })}\n\n`,
                    ] : []),
                    ...(richChat ? [
                      `id: ${turn}-2\ndata: ${JSON.stringify({ type: 'ARTIFACT', artifacts: [artifact, ...thumbnails] })}\n\n`,
                    ] : []),
                    `id: ${turn}-3\ndata: ${JSON.stringify({ type: 'COMPLETED', content: answer })}\n\n`,
                  ],
                };
              } else if (url.pathname.startsWith('/chat/runs/') && url.pathname.endsWith('/cancel') && config.method === 'POST') {
                // Stopping ends a held reply the way the server does: a completed event that carries a stop reason.
                const cancelled: number[] = JSON.parse(sessionStorage.getItem('fixture.cancelled') ?? '[]');
                sessionStorage.setItem('fixture.cancelled', JSON.stringify([...cancelled, prompts.length]));
                const held = (window as unknown as { __held?: FixtureResponse }).__held;
                if (held) {
                  held.chunks.splice(0, held.chunks.length, `id: stop\ndata: ${JSON.stringify({
                    type: 'COMPLETED', content: replyTo(prompts[prompts.length - 1]), stop_reason: 'user_cancelled',
                  })}\n\n`);
                  (window as unknown as { __release?: () => void }).__release?.();
                }
                response = { status: 200, type: 'application/json', chunks: [JSON.stringify({})] };
              } else if (url.pathname === `/conversations/${id}/truncate` && config.method === 'POST') {
                // Editing or retrying deletes the turn and everything after it before the prompt is sent again.
                const { from_turn_seq: from } = parseBody();
                const kept = prompts.slice(0, from - 1);
                // The conversation keeps existing, and keeps its title, even when every turn is deleted.
                if (!reserved) sessionStorage.setItem('fixture.threadTitle', prompts[0]);
                sessionStorage.setItem('fixture.prompts', JSON.stringify(kept));
                sessionStorage.setItem('fixture.completed', String(Math.min(completed, kept.length)));
                sessionStorage.setItem('fixture.truncates', String(Number(sessionStorage.getItem('fixture.truncates') ?? 0) + 1));
                response.chunks = [JSON.stringify({ run_ids: [] })];
              } else if (url.pathname === '/conversations' && config.method === 'POST') {
                const fields = parseBody();
                sessionStorage.setItem('fixture.threadTitle', fields.title);
                if (fields.project_id) sessionStorage.setItem('fixture.threadProject', fields.project_id);
                response.chunks = [JSON.stringify({ ...thread, title: fields.title, project_id: fields.project_id })];
              } else if (url.pathname === '/conversations') {
                response.chunks = [JSON.stringify(prompts.length || reserved ? [thread] : [])];
              } else if (url.pathname === `/conversations/${id}`) {
                if (config.method === 'PATCH') {
                  const fields = parseBody();
                  if (fields.title) sessionStorage.setItem('fixture.threadTitle', thread.title = fields.title);
                  if ('project_id' in fields) {
                    thread.project_id = fields.project_id;
                    if (fields.project_id) sessionStorage.setItem('fixture.threadProject', fields.project_id);
                    else sessionStorage.removeItem('fixture.threadProject');
                  }
                }
                if (config.method === 'DELETE') {
                  for (const key of ['completed', 'prompts', 'threadTitle', 'threadProject']) sessionStorage.removeItem(`fixture.${key}`);
                  response = { status: 204, type: 'application/json', chunks: [] };
                } else {
                  response.chunks = [JSON.stringify(thread)];
                }
              } else if (url.pathname === `/conversations/${id}/turns/settled`) {
                response.chunks = [JSON.stringify({ settled: completed >= Number(url.searchParams.get('before_turn_seq')) - 1 })];
              } else if (url.pathname === `/conversations/${id}/messages/rich`) {
                const artifactRead = Number(sessionStorage.getItem('fixture.artifactReads') ?? 0);
                const cancelled: number[] = JSON.parse(sessionStorage.getItem('fixture.cancelled') ?? '[]');
                if (completed && richChat) sessionStorage.setItem('fixture.artifactReads', String(artifactRead + 1));
                const messages = prompts.flatMap((prompt, index) => {
                  const turn = index + 1;
                  const result: Record<string, unknown>[] = [{
                    id: `q-${turn}`, role: 'user', turn_seq: turn, content: prompt,
                    ...(richChat ? { mentioned_document_ids: files.map((file) => file.id) } : {}),
                  }];
                  if (completed >= turn) {
                    result.push({
                      id: `a-${turn}`, role: 'assistant', turn_seq: turn, content: replyTo(prompt),
                      ...(richChat || sessionStorage.getItem('fixture.citations') ? { citations } : {}),
                      ...(richChat || cancelled.includes(turn) ? {
                        metadata: {
                          ...(richChat ? { artifacts: [
                            artifactRead > 0 ? { ...artifact, url: artifact.url.replace('older-signature', 'fresh-signature') } : artifact,
                            ...thumbnails,
                          ] } : {}),
                          // A reply the person stopped is saved with the reason, so it is shown as incomplete.
                          ...(cancelled.includes(turn) ? { stopReason: 'user_cancelled' } : {}),
                        },
                      } : {}),
                    });
                  }
                  return result;
                });
                response.chunks = [JSON.stringify(messages)];
              } else if (url.pathname === '/agents') {
                response.chunks = [JSON.stringify([{ id: 'reviewer', name: 'Research assistant', model_name: 'reasoner', reasoning_effort: 'high' }])];
              } else if (url.pathname === '/models') {
                response.chunks = [JSON.stringify({ models: [{
                  id: 'reasoner', display_name: 'Reasoning model', supports_reasoning_effort: true,
                  default_reasoning_effort: 'medium', reasoning_effort_levels: ['medium', 'high'],
                }], default_model_id: 'reasoner' })];
              } else if (url.pathname === '/projects') {
                if (config.method === 'POST') {
                  const { name } = parseBody();
                  sessionStorage.setItem('fixture.project', name);
                  response.chunks = [JSON.stringify({ id: projectId, name })];
                } else {
                  response.chunks = [JSON.stringify(project ? [{ id: projectId, name: project }] : [])];
                }
              } else if (url.pathname === `/projects/${projectId}` && config.method === 'DELETE') {
                sessionStorage.removeItem('fixture.project');
                sessionStorage.removeItem('fixture.threadProject');
                response = { status: 204, type: 'application/json', chunks: [] };
              } else if (url.pathname === `/projects/${projectId}` && config.method === 'PATCH') {
                const { name } = parseBody();
                sessionStorage.setItem('fixture.project', name);
                response.chunks = [JSON.stringify({ id: projectId, name })];
              } else if (url.pathname === '/documents/search') {
                response.chunks = [JSON.stringify({ documents: files.filter((file) => file.title.toLowerCase().includes(url.searchParams.get('q')!.toLowerCase())) })];
              } else if (url.pathname === '/documents') {
                response.chunks = [JSON.stringify({ documents: files.filter((file) => url.searchParams.get('ids')?.split(',').includes(file.id)) })];
              } else if (url.pathname === '/documents/audit') {
                response.chunks = [JSON.stringify(files[0])];
              } else if (url.pathname === '/documents/audit/download') {
                response.chunks = [JSON.stringify({ url: 'http://localhost:8333/knowledge/audit.txt?X-Amz-Signature=valid', filename: 'audit.txt' })];
              } else if (url.pathname === '/ingestion/upload') {
                const file = parseBody();
                if (file.scope_type !== 'CONVERSATION' || file.scope_id !== id) throw new Error('Upload used the wrong scope');
                response.chunks = [JSON.stringify({
                  job_id: 'job', upload_url: 'http://localhost:8333/knowledge/proof.txt?X-Amz-Signature=valid', content_type: 'text/plain',
                })];
              } else if (url.pathname === '/knowledge/proof.txt' && config.method === 'PUT') {
                if (config.headers.some(([key]: string[]) => key.toLowerCase() === 'authorization')) throw new Error('Unexpected bearer on storage PUT');
                // `fixture.failUpload` makes storage refuse the file.
                if (sessionStorage.getItem('fixture.failUpload')) response = { status: 500, type: 'text/plain', chunks: ['Storage unavailable'] };
                else sessionStorage.setItem('fixture.uploaded', 'on');
              } else if (url.pathname === '/ingestion/job/confirm') {
                if (!sessionStorage.getItem('fixture.uploaded')) throw new Error('Confirm ran before the upload');
                sessionStorage.setItem('fixture.confirmed', 'on');
                response.chunks = [JSON.stringify({ job_id: 'job', filename: 'proof.txt', status: 'QUEUED' })];
              } else if (url.pathname === '/ingestion/jobs/job') {
                const ready = sessionStorage.getItem('fixture.confirmed');
                if (ready) sessionStorage.setItem('fixture.indexed', 'on');
                // `fixture.holdJob` keeps the file being read until the switch is removed.
                const reading = ready && sessionStorage.getItem('fixture.holdJob');
                response.chunks = [JSON.stringify({
                  job_id: 'job', filename: 'proof.txt', status: reading ? 'PROCESSING' : ready ? 'COMPLETED' : 'PENDING', document_id: ready && !reading ? 'uploaded' : null,
                })];
              } else if (url.pathname === '/knowledge/audit.txt') {
                response = { status: 200, type: 'text/plain', chunks: ['Full audit preview'] };
              } else if (url.pathname === '/conversation-artifacts/summary.txt') {
                if (url.searchParams.get('X-Amz-Signature') === 'older-signature') sessionStorage.setItem('fixture.retriedArtifact', 'on');
                response = url.searchParams.get('X-Amz-Signature') === 'fresh-signature'
                  ? { status: 200, type: 'text/plain', chunks: ['Generated preview text'] }
                  : { status: 403, type: 'text/plain', chunks: ['Expired URL'] };
              } else if (url.pathname === '/conversation-artifacts/report.html') {
                // A page that tries everything the preview must stop: a script, an outside image and style sheet, a form.
                response = { status: 200, type: 'text/html', chunks: [[
                  '<!doctype html><html><head><title>Report</title>',
                  '<link rel="stylesheet" href="https://outside.example/style.css">',
                  '<style>h1 { color: rgb(0, 128, 0); }</style></head>',
                  '<body><h1>Quarterly report</h1><p id="note">Static text</p>',
                  '<img src="https://outside.example/pixel.png" alt="outside">',
                  '<script>document.getElementById("note").textContent = "Script ran"; parent.postMessage("script ran", "*");</script>',
                  '<form action="https://outside.example/post"><button>Send</button></form></body></html>',
                ].join('')] };
              } else if (url.pathname === '/conversation-artifacts/suppliers.json') {
                response = { status: 200, type: 'application/json', chunks: [JSON.stringify([
                  { name: 'Acme', country: 'VN', score: 92 },
                  { name: 'Globex', country: 'SG', score: 78, tags: ['audit', 'late'] },
                ])] };
              } else if (url.pathname === '/conversation-artifacts/chart.png') {
                response = {
                  status: 200, type: 'image/png',
                  chunks: [Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII='), (byte) => byte.charCodeAt(0))],
                };
              } else {
                throw new Error(`Unexpected request ${config.method} ${url.pathname}`);
              }
              requests.set(rid, response);
              return rid;
            }
            case 'plugin:http|fetch_send': {
              const response = requests.get(resource)!;
              return { rid: resource, status: response.status, statusText: 'OK', headers: [['content-type', response.type]] };
            }
            case 'plugin:http|fetch_read_body': {
              const response = requests.get(resource);
              const chunk = response?.chunks.shift();
              if (chunk === 'HOLD') {
                (window as unknown as { __held?: FixtureResponse }).__held = response;
                return new Promise((resolve) => {
                  (window as unknown as { __release?: () => void }).__release = () => {
                    const next = response!.chunks.shift();
                    if (typeof next === 'string' && next.includes('"type":"COMPLETED"')) {
                      sessionStorage.setItem('fixture.completed', String(JSON.parse(sessionStorage.getItem('fixture.prompts')!).length));
                    }
                    resolve(next == null ? [1] : [...(typeof next === 'string' ? new TextEncoder().encode(next) : next), 0]);
                  };
                });
              }
              if (response?.type === 'text/event-stream' && typeof chunk === 'string' && chunk.includes('"type":"COMPLETED"')) {
                sessionStorage.setItem('fixture.completed', String(JSON.parse(sessionStorage.getItem('fixture.prompts')!).length));
              }
              if (chunk == null) requests.delete(resource);
              return chunk == null ? [1] : [...(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk), 0];
            }
            case 'plugin:http|fetch_cancel':
            case 'plugin:http|fetch_cancel_body':
              requests.delete(resource);
              return;
            default:
              throw new Error(`Unexpected IPC command ${command}`);
          }
        },
      },
    });
  }, rich);
}
