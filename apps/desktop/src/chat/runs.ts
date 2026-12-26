import type { QueryClient } from '@tanstack/react-query';
import { createStore } from 'zustand/vanilla';
import { ApiError, type ActiveRun, type Artifact, type Citation, type Client, type ContentBlock, type TraceStep } from '../platform/client';
import { isAfter, readEvents } from './sse';
import { indexAttachment, mention, pause, type Submission } from './uploads';

export const conversationsKey = ['conversations'];
export const projectsKey = ['projects'];
export const conversationKey = (id: string) => ['conversation', id];
export const messagesKey = (id: string) => ['messages', id];
export const newChat = '';
type RunClient = Pick<Client,
  'send' | 'attach' | 'stop' | 'settled' | 'messages' | 'createConversation' | 'truncate'
  | 'documentsById' | 'reserveUpload' | 'putUpload' | 'uploadJob' | 'confirmUpload'
>;

export interface Run {
  prompt?: string;
  turn?: number;
  answer: string;
  status: 'preparing' | 'starting' | 'streaming' | 'reconnecting' | 'saving' | 'complete' | 'error';
  issue?: 'blocked' | 'not_ready' | 'denied' | 'not_confirmed' | 'interrupted' | 'failed' | 'history'
    | 'upload_failed' | 'upload_cancelled' | 'replay_failed';
  stopped?: boolean;
  stopRequested?: boolean;
  stopFailed?: boolean;
  submission?: Submission;
  citations?: Citation[];
  artifacts?: Artifact[];
  contentBlocks?: ContentBlock[];
  trace?: TraceStep[];
}

interface Job {
  key: string;
  newConversation?: boolean;
  runId?: string;
  cursor: string;
  controller: AbortController;
}

export const isRunning = (run?: Run) => run != null && run.status !== 'complete' && run.status !== 'error';

export class ChatRuns {
  readonly store = createStore<Record<string, Run>>(() => ({}));
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly client: RunClient, private readonly queries: QueryClient) {}

  send(id: string, prompt: string, navigate: (id: string) => void, submission: Submission = {}, pendingKey = newChat) {
    const status = submission.files?.length ? 'preparing' : 'starting';
    const job = this.start(id || pendingKey, { prompt, answer: '', status, submission });
    if (!job) return;
    job.newConversation = !id;
    if (status === 'preparing') void this.prepareAndSend(job, prompt, navigate, submission);
    else void this.sendPrepared(job, prompt, submission, navigate);
  }

  replay(id: string, prompt: string, fromTurn: number, submission: Submission, documentIds: string[]) {
    const job = this.start(id, { prompt, answer: '', status: 'starting', submission });
    if (job) void this.truncateAndSend(job, prompt, fromTurn, submission, documentIds);
  }

  private async truncateAndSend(job: Job, prompt: string, fromTurn: number, submission: Submission, ids: string[]) {
    const { signal } = job.controller;
    try {
      const documents = ids.length ? await this.client.documentsById(ids, signal) : [];
      if (documents.length !== new Set(ids).size) throw new Error('The saved documents are unavailable');
      const { run_ids } = await this.client.truncate(job.key, fromTurn);
      for (const runId of run_ids) void this.client.stop(runId).catch(() => undefined);
      await this.queries.invalidateQueries({ queryKey: messagesKey(job.key) });
      signal.throwIfAborted();
      await this.sendPrepared(job, prompt, {
        ...submission,
        mentions: uniqueBy([
          ...documents.map((document) => mention(document.id, document.title)),
          ...(submission.mentions ?? []),
        ], (entry) => entry.document_id),
      });
    } catch {
      this.update(job, { status: 'error', issue: 'replay_failed' });
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    }
  }

  private async prepareAndSend(job: Job, prompt: string, navigate: (id: string) => void, draft: Submission) {
    const { signal } = job.controller;
    const files = [...(draft.files ?? [])];
    const mentions = [...(draft.mentions ?? [])];
    try {
      if (job.newConversation) {
        const thread = await this.client.createConversation(Array.from(prompt).slice(0, 60).join(''), draft.projectId, signal);
        signal.throwIfAborted();
        this.move(job, thread.id);
        this.queries.setQueryData(conversationKey(thread.id), thread);
        navigate(thread.id);
        void this.queries.invalidateQueries({ queryKey: conversationsKey });
      }
      for (const [index, file] of files.entries()) {
        mentions.push(await indexAttachment(this.client, job.key, file, (updated) => {
          files[index] = updated;
          this.update(job, { submission: { ...draft, files: [...files] } });
        }, signal));
      }
      signal.throwIfAborted();
      this.update(job, { status: 'starting' });
      const unique = [...new Map(mentions.map((item) => [item.document_id, item])).values()];
      await this.sendPrepared(job, prompt, { ...draft, mentions: unique });
    } catch {
      this.update(job, { status: 'error', issue: 'upload_failed' });
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    }
  }

  private sendPrepared(job: Job, prompt: string, draft: Submission, navigate?: (id: string) => void) {
    const query = {
      content: prompt, conversation_id: job.newConversation ? undefined : job.key,
      agent_id: draft.agentId, project_id: job.newConversation ? draft.projectId : undefined,
      mentioned_documents: draft.mentions?.length ? draft.mentions : undefined,
      ...(draft.pageContext ? { page_context: draft.pageContext } : {}),
    };
    return this.watch(job, this.client.send(query, job.controller.signal), navigate);
  }

  attach(id: string, active: ActiveRun) {
    const previous = this.store.getState()[id];
    if (previous && (isRunning(previous) || previous.turn === active.turn_seq)) return;
    const job = this.start(id, { turn: active.turn_seq, answer: '', status: 'streaming' }, active.run_id);
    if (job) void this.watch(job, this.resume(job));
  }

  stop(id: string) {
    const job = this.jobs.get(id);
    if (!job || this.store.getState()[id]?.status === 'saving') return;
    if (this.store.getState()[id]?.status === 'preparing') {
      this.update(job, { status: 'error', issue: 'upload_cancelled' });
      job.controller.abort();
      this.jobs.delete(id);
      return;
    }
    this.update(job, { stopRequested: true, stopFailed: false });
    if (job.runId) void this.cancel(job);
  }

  dispose() {
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
  }

  forget(id: string) {
    this.jobs.get(id)?.controller.abort();
    this.jobs.delete(id);
    this.store.setState((state) => {
      const { [id]: _removed, ...rest } = state;
      return rest;
    }, true);
  }

  private start(key: string, run: Run, runId?: string) {
    if (this.jobs.has(key)) return;
    const job: Job = { key, runId, cursor: '0', controller: new AbortController() };
    this.jobs.set(key, job);
    this.store.setState({ [key]: run });
    return job;
  }

  private update(job: Job, patch: Partial<Run>) {
    if (!job.controller.signal.aborted) {
      this.store.setState((state) => ({ [job.key]: { ...state[job.key], ...patch } }));
    }
  }

  private move(job: Job, id: string) {
    job.newConversation = false;
    if (id === job.key) return;
    const previous = job.key;
    job.key = id;
    this.jobs.delete(previous);
    this.jobs.set(id, job);
    this.store.setState((state) => {
      const { [previous]: run, ...otherRuns } = state;
      return { ...otherRuns, [id]: run };
    }, true);
  }

  private cancel(job: Job) {
    return this.client.stop(job.runId!).catch(() => {
      this.update(job, { stopRequested: false, stopFailed: true });
    });
  }

  private resume(job: Job) {
    return this.client.attach(job.runId!, job.cursor, job.controller.signal);
  }

  private async watch(job: Job, firstResponse: Promise<Response>, navigate?: (id: string) => void) {
    const { signal } = job.controller;
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const response = attempt === 0 ? await firstResponse : await this.resume(job);
          for await (const { id, event } of readEvents(response)) {
            if (signal.aborted) return;
            if (id && !isAfter(id, job.cursor)) continue;
            if (id) job.cursor = id;
            if (event === '[DONE]') break;
            if (event.type === 'START' && event.run_id && event.conversation_id && !job.runId) {
              const isNew = job.newConversation;
              job.runId = event.run_id;
              this.move(job, event.conversation_id);
              this.update(job, { turn: event.turn_seq, status: 'streaming', submission: undefined });
              if (isNew) navigate?.(job.key);
              if (this.store.getState()[job.key]?.stopRequested) void this.cancel(job);
              void this.queries.invalidateQueries({ queryKey: conversationsKey });
            } else if (event.type === 'DELTA' && event.content) {
              const current = this.store.getState()[job.key];
              this.update(job, { status: 'streaming', answer: current.answer + event.content });
            } else if (event.type === 'CITATIONS' && event.citations?.length) {
              const current = this.store.getState()[job.key].citations ?? [];
              this.update(job, { citations: uniqueBy([...current, ...event.citations], (citation) => citation.source || citation.title || '') });
            } else if (event.type === 'ARTIFACT' && event.artifacts?.length) {
              const current = this.store.getState()[job.key].artifacts ?? [];
              this.update(job, { artifacts: uniqueBy([...current, ...event.artifacts], (item) => item.blob_id) });
            } else if (event.type === 'TOOL_CALL' && event.tool_calls?.length) {
              const current = this.store.getState()[job.key].trace ?? [];
              const steps: TraceStep[] = event.tool_calls.map((call) => ({
                id: call.id, toolName: call.name, connectorName: call.connector_name, status: 'pending',
              }));
              this.update(job, { trace: uniqueBy([...current, ...steps], (step) => step.id) });
            } else if (event.type === 'TOOL_RESULT' && event.tool_call_id) {
              const current = this.store.getState()[job.key].trace ?? [];
              const step = current.find((item) => item.id === event.tool_call_id);
              if (step) this.update(job, { trace: uniqueBy([...current, { ...step, status: 'resolved' }], (item) => item.id) });
            } else if (event.type === 'ERROR' || event.type === 'COMPLETED') {
              const complete = event.type === 'COMPLETED';
              this.update(job, {
                status: 'saving',
                ...(complete && typeof event.content === 'string' ? { answer: event.content } : {}),
                stopped: Boolean(event.stop_reason),
                ...(event.artifacts?.length ? { artifacts: event.artifacts } : {}),
                ...(event.citations?.length ? { citations: event.citations } : {}),
                ...(event.content_blocks?.length ? { contentBlocks: event.content_blocks } : {}),
              });
              const persisted = await this.reconcile(job);
              // Free the slot before the screen hears the reply is over. Leaving this loop closes the stream first, which
              // takes a moment, and a draft that was waiting sends the instant it hears: with the slot still taken that
              // send would be dropped without a word.
              if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
              this.update(job, {
                status: complete && persisted ? 'complete' : 'error',
                issue: complete ? (persisted ? undefined : 'history') : 'failed',
              });
              return;
            }
          }
        } catch (error) {
          if (signal.aborted) return;
          if (!job.runId || error instanceof ApiError && error.status < 500) throw error;
        }
        if (signal.aborted) return;
        if (!job.runId) {
          this.update(job, { status: 'error', issue: 'not_confirmed' });
          break;
        }
        if (attempt === 4) {
          this.update(job, { status: 'error', issue: 'interrupted' });
          break;
        }
        this.update(job, { status: 'reconnecting' });
        await pause(350 * (attempt + 1), signal);
        if (signal.aborted) return;
      }
    } catch (error) {
      if (signal.aborted) return;
      let issue: Run['issue'] = job.runId ? 'interrupted' : 'not_confirmed';
      if (error instanceof ApiError) {
        if (error.code === 'CONTENT_BLOCKED') issue = 'blocked';
        else if (error.code === 'DOCUMENTS_NOT_READY') issue = 'not_ready';
        else if (error.status === 403) issue = 'denied';
      }
      this.update(job, { status: 'error', issue });
    } finally {
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
      if (!signal.aborted) {
        void this.queries.invalidateQueries({ queryKey: conversationsKey });
        if (!job.newConversation) void this.queries.invalidateQueries({ queryKey: conversationKey(job.key) });
      }
    }
  }

  reconnect(id: string, active: ActiveRun | null) {
    const run = this.store.getState()[id];
    if (!active || !id || !run || isRunning(run) || run.turn !== active.turn_seq) return;
    const job = this.start(id, {
      ...run, answer: '', issue: undefined, status: 'reconnecting', trace: [], artifacts: [], citations: [], contentBlocks: [],
    }, active.run_id);
    if (job) void this.watch(job, this.resume(job));
  }

  private async reconcile(job: Job) {
    const { signal } = job.controller;
    const turn = this.store.getState()[job.key]?.turn;
    if (!job.key || turn == null) return false;
    for (let attempt = 0; attempt < 8 && !signal.aborted; attempt++) {
      try {
        if ((await this.client.settled(job.key, turn, signal)).settled) {
          const messages = await this.client.messages(job.key, signal);
          if (signal.aborted) return false;
          this.queries.setQueryData(messagesKey(job.key), messages);
          return true;
        }
      } catch {
        if (signal.aborted) return false;
      }
      await pause(Math.min(350 * 2 ** attempt, 1_500), signal);
    }
    return false;
  }
}

function uniqueBy<T>(items: T[], key: (item: T) => string) {
  return [...new Map(items.map((item) => [key(item), item])).values()];
}
