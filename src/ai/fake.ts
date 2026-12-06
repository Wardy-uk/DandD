// A fake AI transport for tests: scripted replies, every request recorded.
// Not a test file itself. Tests never touch the network.
import type { AiMessage, AiParams, AiTransport } from './client.ts';

export interface FakeReply {
  text?: string;
  tools?: Array<{ name: string; input: Record<string, unknown> }>;
  stop?: 'end_turn' | 'tool_use' | 'refusal' | 'max_tokens';
  model?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  fallback?: boolean;
  /** Throw instead of answering. */
  error?: boolean;
}

export interface FakeTransport extends AiTransport {
  requests: AiParams[];
  /** Replies still to give; when empty, a plain short reply is given. */
  script: Array<FakeReply | ((p: AiParams) => FakeReply)>;
}

let seq = 0;

export function fakeMessage(p: AiParams, r: FakeReply): AiMessage {
  const content: unknown[] = [];
  if (r.text) content.push({ type: 'text', text: r.text, citations: null });
  for (const t of r.tools ?? []) content.push({ type: 'tool_use', id: `toolu_${++seq}`, name: t.name, input: t.input, caller: null });
  const stop = r.stop ?? (r.tools && r.tools.length ? 'tool_use' : 'end_turn');
  return {
    id: `msg_${++seq}`,
    type: 'message',
    role: 'assistant',
    model: r.model ?? p.model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    stop_details: null,
    container: null,
    context_management: null,
    usage: {
      input_tokens: r.usage?.input_tokens ?? 1000,
      output_tokens: r.usage?.output_tokens ?? 100,
      cache_creation_input_tokens: r.usage?.cache_creation_input_tokens ?? 0,
      cache_read_input_tokens: r.usage?.cache_read_input_tokens ?? 0,
      iterations: r.fallback ? [{ type: 'fallback_message' }] : null,
    },
  } as unknown as AiMessage;
}

export function fakeTransport(script: FakeTransport['script'] = []): FakeTransport {
  const t: FakeTransport = {
    requests: [],
    script,
    async create(p: AiParams): Promise<AiMessage> {
      t.requests.push(structuredClone(p));
      const next = t.script.shift() ?? { text: 'The wind moves in the grass.' };
      const r = typeof next === 'function' ? next(p) : next;
      if (r.error) throw new Error('fake failure');
      return fakeMessage(p, r);
    },
  };
  return t;
}
