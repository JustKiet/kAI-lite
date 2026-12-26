import type { Artifact, Citation, ContentBlock, ToolCall } from '../platform/client';

export interface StreamEvent {
  type: string;
  content?: string | null;
  conversation_id?: string;
  run_id?: string;
  turn_seq?: number;
  stop_reason?: string | null;
  artifacts?: Artifact[] | null;
  citations?: Citation[] | null;
  content_blocks?: ContentBlock[] | null;
  tool_calls?: ToolCall[] | null;
  tool_call_id?: string | null;
  tool_name?: string | null;
  connector_name?: string | null;
}

interface Packet {
  id?: string;
  event: StreamEvent | '[DONE]';
}

/** The server emits an unnumbered START and resumable Redis IDs for worker frames. */
export async function* readEvents(response: Response): AsyncGenerator<Packet> {
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('Expected a chat event stream');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let id: string | undefined;
  let data: string[] = [];

  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return;
      pending += decoder.decode(part.value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/, '');
        pending = pending.slice(newline + 1);
        if (line === '') {
          if (data.length > 0) {
            const text = data.join('\n');
            yield { id, event: text === '[DONE]' ? text : JSON.parse(text) };
          }
          data = [];
          id = undefined;
          continue;
        }
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'id' && /^\d+-\d+$/.test(value)) id = value;
        if (field === 'data') data.push(value);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function isAfter(id: string, cursor: string) {
  const [time, sequence] = id.split('-').map(BigInt);
  const [lastTime, lastSequence = 0n] = cursor.split('-').map(BigInt);
  return time > lastTime || (time === lastTime && sequence > lastSequence);
}
