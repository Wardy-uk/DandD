// What a call cost, from the API's own usage figures. Pure.
//
// Prices in US dollars per million tokens. Source: Anthropic's published model
// pricing as listed in the claude-api reference (cached 3 Nov 2026) and the
// phase 3 brief, checked 6 Dec 2026:
//   Haiku 5.5   $0.10 in / $0.50 out (prompts up to 100K tokens; $0.50 / $2.50 beyond),
//               cache reads 0.1x input.
//   Sonnet 5.5  $2 in / $10 out, cache reads $0.10.
//   Opus 5.5    $4 in / $20 out, cache reads $0.20.
// Cache writes (5-minute TTL) cost 1.25x the input price on every model.
// Re-check these when Anthropic changes its prices; the ledger keeps the cost
// worked out at the time of each call.

export const ALLOWED_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'] as const;
export type ModelId = (typeof ALLOWED_MODELS)[number];

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** Prompts above this many tokens use `long` instead (Haiku 5.5 only). */
  longAbove?: number;
  long?: { input: number; output: number; cacheRead: number };
}

export const CACHE_WRITE_MULT = 1.25;

export const PRICES: Record<ModelId, Price> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, longAbove: 100_000, long: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
};

export interface UsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export interface Tokens {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
}

export function tokensOf(u: UsageLike | null | undefined): Tokens {
  const n = (v: number | null | undefined): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  return { input: n(u?.input_tokens), cacheCreation: n(u?.cache_creation_input_tokens), cacheRead: n(u?.cache_read_input_tokens), output: n(u?.output_tokens) };
}

/** The model a response names, mapped to a priced id. Dated or suffixed ids resolve to their base; unknown is null. */
export function pricedModel(model: string | null | undefined): ModelId | null {
  if (!model) return null;
  for (const id of ALLOWED_MODELS) if (model === id || model.startsWith(`${id}-`) || model.startsWith(`${id}@`)) return id;
  return null;
}

/**
 * Cost in USD of one response. An unknown model is priced as the dearest
 * allowed model (Opus), so the cap errs on the side of stopping early.
 */
export function costUsd(model: string | null | undefined, usage: UsageLike | null | undefined): number {
  const t = tokensOf(usage);
  const id = pricedModel(model) ?? 'claude-opus-5-5';
  let p: { input: number; output: number; cacheRead: number } = PRICES[id];
  const prompt = t.input + t.cacheCreation + t.cacheRead;
  const price = PRICES[id];
  if (price.longAbove !== undefined && price.long && prompt > price.longAbove) p = price.long;
  const usd = (t.input * p.input + t.cacheCreation * p.input * CACHE_WRITE_MULT + t.cacheRead * p.cacheRead + t.output * p.output) / 1_000_000;
  return Math.round(usd * 1e8) / 1e8;
}
