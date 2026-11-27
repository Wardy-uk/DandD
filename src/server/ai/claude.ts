/**
 * Claude (Anthropic API) client for Quest.
 *
 * Replaced the Ollama client on 27 Nov 2026, when Quest moved off pi5 (whose
 * local Ollama it used) to pi-apps. The exports and their shapes match the old
 * ollama.ts, so the callers only changed their import.
 *
 *   QUEST_AI_MODEL       main model (default claude-opus-5-5)
 *   QUEST_AI_FAST_MODEL  quick decisions (default claude-haiku-5-5)
 *   QUEST_AI_EFFORT      low | medium | high | xhigh | max (default low)
 *   ANTHROPIC_API_KEY    read by the SDK
 */
import Anthropic from '@anthropic-ai/sdk';

export const AI_MODEL = process.env.QUEST_AI_MODEL || 'claude-opus-5-5';
export const AI_FAST_MODEL = process.env.QUEST_AI_FAST_MODEL || 'claude-haiku-5-5';

// A player waits on every narrated line, so default to low effort for speed.
// Raise QUEST_AI_EFFORT if the prose gets thin.
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT: Effort = EFFORTS.includes(process.env.QUEST_AI_EFFORT as Effort)
  ? (process.env.QUEST_AI_EFFORT as Effort)
  : 'low';

const JSON_RULE = 'Respond with only a single valid JSON object: no prose before or after it, no code fences.';

type Msg = { role: string; content: string };
type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

let client: Anthropic | null = null;
function api(): Anthropic {
  // Created on first use, so a missing key fails that call (every caller has a
  // fallback) rather than the server start.
  if (!client) client = new Anthropic();
  return client;
}

/**
 * Callers size maxTokens for the reply they want (it was Ollama's num_predict).
 * On these models thinking shares the max_tokens budget, so leave room above
 * it; the prompts themselves set the length of the reply.
 */
function budget(maxTokens?: number): number {
  return Math.max(1024, (maxTokens ?? 256) * 4);
}

function request(o: { model?: string; system?: string; messages: Msg[]; maxTokens?: number; json?: boolean }): Params {
  // Only Claude model ids are honoured; anything else (an old Ollama name) gets the default.
  const model = o.model && o.model.startsWith('claude-') ? o.model : AI_MODEL;
  const system = [o.system, o.json ? JSON_RULE : ''].filter(Boolean).join('\n\n');
  const params: Params = {
    model,
    max_tokens: budget(o.maxTokens),
    messages: toApiMessages(o.messages),
    output_config: { effort: EFFORT },
  };
  if (system) params.system = system;
  // If a safety classifier declines, the API re-runs the request on a fallback
  // model inside the same call. Haiku has no server-side fallback.
  if (!model.startsWith('claude-haiku')) {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }
  return params;
}

/** user/assistant only; the conversation must open with a user turn. */
function toApiMessages(messages: Msg[]): Anthropic.Beta.Messages.BetaMessageParam[] {
  const out = messages
    .filter(m => m.role !== 'system')
    .map(m => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, content: m.content }));
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

function textOf(msg: Anthropic.Beta.Messages.BetaMessage): string {
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request');
  return msg.content.map(b => (b.type === 'text' ? b.text : '')).join('').trim();
}

function stripFences(s: string): string {
  const m = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1].trim() : s;
}

/** Generate a completion (non-chat mode). `temperature` is accepted and ignored: current models reject sampling settings. */
export async function generate(params: {
  prompt: string;
  system?: string;
  model?: string;
  format?: 'json';
  temperature?: number;
  maxTokens?: number;
}): Promise<string> {
  const { prompt, system, model, format, maxTokens } = params;
  const msg = await api().beta.messages.create(
    request({ model, system, maxTokens, json: format === 'json', messages: [{ role: 'user', content: prompt }] }),
    { timeout: 90_000, maxRetries: 1 },
  );
  const text = textOf(msg);
  return format === 'json' ? stripFences(text) : text;
}

/** Streaming generation: calls onChunk for each piece of text as it arrives, returns the full text. */
export async function generateStream(params: {
  prompt: string;
  system?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  onChunk: (chunk: string) => void;
  timeoutMs?: number;
}): Promise<string> {
  const { prompt, system, model, maxTokens, onChunk, timeoutMs = 60_000 } = params;
  // No retries: a retry after some text has gone to the player would repeat it.
  const stream = api().beta.messages.stream(
    request({ model, system, maxTokens, messages: [{ role: 'user', content: prompt }] }),
    { timeout: timeoutMs, maxRetries: 0 },
  );
  stream.on('text', (delta) => onChunk(delta));
  return textOf(await stream.finalMessage());
}

/** Chat completion (multi-turn). Leading `system` messages become the system prompt. */
export async function chat(params: {
  messages: Msg[];
  model?: string;
  format?: 'json';
  temperature?: number;
  maxTokens?: number;
}): Promise<string> {
  const { messages, model, format, maxTokens } = params;
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n') || undefined;
  const msg = await api().beta.messages.create(
    request({ model, system, maxTokens, json: format === 'json', messages }),
    { timeout: 20_000, maxRetries: 1 },
  );
  const text = textOf(msg);
  return format === 'json' ? stripFences(text) : text;
}

/** Quick generation with the fast model (for simple decisions). */
export async function quickGenerate(prompt: string, system?: string): Promise<string> {
  return generate({ prompt, system, model: AI_FAST_MODEL, maxTokens: 256 });
}

// /api/health is public, so remember the answer for a minute rather than asking
// Anthropic on every hit. Reading the model costs nothing; no tokens are used.
let health: { ok: boolean; at: number } | null = null;

/** Check the API key works and the model exists. */
export async function healthCheck(): Promise<boolean> {
  if (health && Date.now() - health.at < 60_000) return health.ok;
  let ok = false;
  try {
    await api().models.retrieve(AI_MODEL, null, { timeout: 10_000, maxRetries: 0 });
    ok = true;
  } catch {
    ok = false;
  }
  health = { ok, at: Date.now() };
  return ok;
}

/** The models Quest uses. */
export async function listModels(): Promise<string[]> {
  return [AI_MODEL, AI_FAST_MODEL];
}
