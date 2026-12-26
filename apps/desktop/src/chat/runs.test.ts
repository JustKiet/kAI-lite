import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Client } from '../platform/client';
import { ChatRuns, messagesKey, newChat } from './runs';
import { readEvents } from './sse';

const stream = (text: string) => new Response(text, { headers: { 'content-type': 'text/event-stream' } });
const start = 'data: {"type":"START","conversation_id":"thread","run_id":"run","turn_seq":4}\n\n';
const delta = (id: string, content: string) => `id: ${id}\ndata: ${JSON.stringify({ type: 'DELTA', content })}\n\n`;

function setup() {
  const client = {
    send: vi.fn<Client['send']>(),
    attach: vi.fn<Client['attach']>(),
    stop: vi.fn<Client['stop']>().mockResolvedValue(),
    settled: vi.fn<Client['settled']>().mockResolvedValue({ settled: true }),
    messages: vi.fn<Client['messages']>().mockResolvedValue([]),
    createConversation: vi.fn<Client['createConversation']>(),
    truncate: vi.fn<Client['truncate']>(),
    documentsById: vi.fn<Client['documentsById']>(),
    reserveUpload: vi.fn<Client['reserveUpload']>(),
    putUpload: vi.fn<Client['putUpload']>(),
    uploadJob: vi.fn<Client['uploadJob']>(),
    confirmUpload: vi.fn<Client['confirmUpload']>(),
  };
  const queries = new QueryClient();
  const runs = new ChatRuns(client, queries);
  return { client, queries, runs };
}

describe('chat streams', () => {
  it('reads split UTF-8 and CRLF frames and ignores comments', async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(': ready\r\nid: 5-0\r\ndata: {"type":"DELTA",\r\ndata: "content":"Chào"}\r\n\r\ndata: [DONE]\n\n');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const events = [];
    for await (const packet of readEvents(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))) {
      events.push(packet);
    }
    expect(events).toEqual([
      { id: '5-0', event: { type: 'DELTA', content: 'Chào' } },
      { id: undefined, event: '[DONE]' },
    ]);
  });

  it('resumes at the last delivered cursor, deduplicates replay, and reconciles history', async () => {
    const { client, queries, runs } = setup();
    client.send.mockResolvedValue(stream(start + delta('5-1', 'first')));
    client.attach.mockResolvedValue(stream(
      delta('5-1', 'first') + delta('5-2', ' second') + 'id: 5-3\ndata: {"type":"COMPLETED"}\n\n',
    ));
    const saved = [{ id: 'reply', role: 'assistant' as const, turn_seq: 4, content: 'first second' }];
    client.messages.mockResolvedValue(saved);
    const navigate = vi.fn();
    runs.send(newChat, 'example', navigate);
    await vi.waitFor(() => expect(runs.store.getState().thread?.status).toBe('complete'));

    expect(navigate).toHaveBeenCalledExactlyOnceWith('thread');
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(client.attach).toHaveBeenCalledExactlyOnceWith('run', '5-1', expect.any(AbortSignal));
    expect(runs.store.getState().thread.answer).toBe('first second');
    expect(queries.getQueryData(messagesKey('thread'))).toEqual(saved);
  });

  it('queues Stop until START provides the run ID, then preserves the partial response', async () => {
    const { client, runs } = setup();
    let respond!: (value: Response) => void;
    client.send.mockReturnValue(new Promise((resolve) => { respond = resolve; }));
    runs.send(newChat, 'example', vi.fn());
    runs.stop(newChat);
    expect(client.stop).not.toHaveBeenCalled();
    respond(stream(start + 'data: {"type":"COMPLETED","content":"partial","stop_reason":"user"}\n\n'));
    await vi.waitFor(() => expect(runs.store.getState().thread?.status).toBe('complete'));
    expect(client.stop).toHaveBeenCalledExactlyOnceWith('run');
    expect(runs.store.getState().thread).toMatchObject({ answer: 'partial', stopped: true });
  });

  it('replays an existing active run without sending another turn', async () => {
    const { client, runs } = setup();
    client.attach.mockResolvedValue(stream(
      delta('7-0', 'Previous reply') + 'id: 7-1\ndata: {"type":"COMPLETED"}\n\n',
    ));
    runs.attach('existing', { turn_seq: 2, run_id: 'existing-run' });
    runs.attach('existing', { turn_seq: 2, run_id: 'existing-run' });
    await vi.waitFor(() => expect(runs.store.getState().existing?.status).toBe('complete'));
    expect(client.attach).toHaveBeenCalledExactlyOnceWith('existing-run', '0', expect.any(AbortSignal));
    expect(runs.store.getState().existing.answer).toBe('Previous reply');
    expect(client.send).not.toHaveBeenCalled();
  });

  it('keeps a running thread isolated while another thread finishes', async () => {
    const { client, runs } = setup();
    let foreground!: ReadableStreamDefaultController<Uint8Array>;
    const encode = (frame: string) => new TextEncoder().encode(frame);
    const pending = new ReadableStream<Uint8Array>({ start: (controller) => { foreground = controller; } });
    client.send.mockResolvedValueOnce(new Response(pending, { headers: { 'content-type': 'text/event-stream' } }))
      .mockResolvedValueOnce(stream(start.replace('"thread"', '"other"') + 'data: {"type":"COMPLETED","content":"other reply"}\n\n'));
    runs.send('thread', 'First chat', vi.fn());
    foreground.enqueue(encode(start + delta('5-0', 'first')));
    runs.send('other', 'Second chat', vi.fn());
    await vi.waitFor(() => expect(runs.store.getState().other?.status).toBe('complete'));
    expect(runs.store.getState().thread).toMatchObject({ status: 'streaming', answer: 'first' });
    foreground.enqueue(encode('id: 5-1\ndata: {"type":"COMPLETED","content":"first reply"}\n\n'));
    foreground.close();
    await vi.waitFor(() => expect(runs.store.getState().thread).toMatchObject({ status: 'complete', answer: 'first reply' }));
  });

  it('keeps the original prompt after a rejected preflight', async () => {
    const { client, runs } = setup();
    client.send.mockRejectedValue(new ApiError(400, 'CONTENT_BLOCKED'));
    runs.send(newChat, 'example', vi.fn());
    await vi.waitFor(() => expect(runs.store.getState()[newChat]).toMatchObject({
      prompt: 'example', status: 'error', issue: 'blocked',
    }));
    expect(client.attach).not.toHaveBeenCalled();
  });

  it('sends the document assistant context without using its local draft key as a conversation ID', async () => {
    const { client, runs } = setup();
    client.send.mockResolvedValue(stream(start + 'data: {"type":"COMPLETED","content":"done"}\n\n'));
    const navigate = vi.fn();
    const context = {
      pathname: '/documents/audit', type: 'document', title: 'Audit',
      summary: 'Page text', data: { document_id: 'audit', page_number: 2 },
    };
    runs.send('', 'Summarize this page', navigate, { pageContext: context }, 'document:audit');
    await vi.waitFor(() => expect(runs.store.getState().thread.status).toBe('complete'));
    expect(client.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      conversation_id: undefined, page_context: context,
    }), expect.any(AbortSignal));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('thread');
    expect(runs.store.getState()['document:audit']).toBeUndefined();
  });

  it('reuses an uploaded file after a confirmation response is lost', async () => {
    const { client, runs } = setup();
    client.reserveUpload.mockResolvedValue({ job_id: 'job', upload_url: 'http://localhost:8333/knowledge/test' });
    client.putUpload.mockResolvedValue();
    client.confirmUpload.mockRejectedValue(new Error('Connection lost'));
    client.uploadJob
      .mockResolvedValueOnce({ job_id: 'job', filename: 'notes.txt', status: 'PENDING' })
      .mockResolvedValueOnce({ job_id: 'job', filename: 'notes.txt', status: 'COMPLETED', document_id: 'document' });
    client.send.mockResolvedValue(stream(start + 'data: {"type":"COMPLETED","content":"done"}\n\n'));
    const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    runs.send('thread', 'Review', vi.fn(), { files: [{ id: 'file', file, state: 'staged' }], agentId: 'agent' });
    await vi.waitFor(() => expect(runs.store.getState().thread.issue).toBe('upload_failed'));

    runs.send('thread', 'Review', vi.fn(), runs.store.getState().thread.submission);
    await vi.waitFor(() => expect(runs.store.getState().thread.status).toBe('complete'));
    expect(client.reserveUpload).toHaveBeenCalledTimes(1);
    expect(client.putUpload).toHaveBeenCalledTimes(1);
    expect(client.confirmUpload).toHaveBeenCalledTimes(1);
    expect(client.send).toHaveBeenCalledExactlyOnceWith({
      content: 'Review', conversation_id: 'thread', agent_id: 'agent', project_id: undefined,
      mentioned_documents: [{ document_id: 'document', document_name: 'notes.txt', mention_type: 'summary' }],
    }, expect.any(AbortSignal));
  });

  it('replays from the selected turn and cancels affected older runs', async () => {
    const { client, runs } = setup();
    client.documentsById.mockResolvedValue([{
      id: 'audit', title: 'Audit', original_filename: 'audit.txt', size_bytes: 5,
    }]);
    client.truncate.mockResolvedValue({ run_ids: ['obsolete-run'] });
    client.send.mockResolvedValue(stream(start + 'data: {"type":"COMPLETED","content":"updated"}\n\n'));
    runs.replay('thread', 'Edited message', 3, { agentId: 'agent' }, ['audit']);
    await vi.waitFor(() => expect(runs.store.getState().thread.status).toBe('complete'));
    expect(client.truncate).toHaveBeenCalledExactlyOnceWith('thread', 3);
    expect(client.stop).toHaveBeenCalledExactlyOnceWith('obsolete-run');
    expect(client.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      content: 'Edited message', conversation_id: 'thread',
      mentioned_documents: [{ document_id: 'audit', document_name: 'Audit', mention_type: 'summary' }],
    }), expect.any(AbortSignal));
  });

  it('starts a send made the instant a reply is reported complete', async () => {
    const { client, runs } = setup();
    client.send
      .mockResolvedValueOnce(stream(start + 'id: 4-1\ndata: {"type":"COMPLETED","content":"first"}\n\n'))
      .mockResolvedValueOnce(stream(
        'data: {"type":"START","conversation_id":"thread","run_id":"run-2","turn_seq":5}\n\n'
        + 'id: 5-1\ndata: {"type":"COMPLETED","content":"second"}\n\n',
      ));
    client.messages.mockResolvedValue([
      { id: 'first-reply', role: 'assistant' as const, turn_seq: 4, content: 'first' },
      { id: 'second-reply', role: 'assistant' as const, turn_seq: 5, content: 'second' },
    ]);
    let waiting = true;
    runs.store.subscribe((state) => {
      // A draft written during the reply sends the moment the reply is reported complete. The stream is still being
      // closed at that point, so the slot for this conversation must already be free or the send is dropped silently.
      if (waiting && state.thread?.status === 'complete') {
        waiting = false;
        runs.send('thread', 'second', vi.fn());
      }
    });
    runs.send(newChat, 'first', vi.fn());
    await vi.waitFor(() => expect(client.send).toHaveBeenCalledTimes(2));
    expect(client.send).toHaveBeenLastCalledWith(expect.objectContaining({ content: 'second', conversation_id: 'thread' }), expect.any(AbortSignal));
    await vi.waitFor(() => expect(runs.store.getState().thread?.answer).toBe('second'));
  });
});
