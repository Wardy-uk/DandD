// What a call cost, from the API's own usage figures. Pure.
//
// Prices in US dollars per million tokens. Source: Anthropic's published model
// pricing as listed in the claude-api reference (cached 3 Nov 2026) and the
// phase 3 brief, checked 6 Dec 2026:
//   Haiku 5.5   $0.10 in / $0.50 out (prompts up to 100K tokens; $0.50 / $2.50 beyond),
//               cache reads 0.1x input.
//   Sonnet 5.5  $2 in / $10 out, cache reads $0.10.
//   Opus 5.5    $4 in / $20 out, cache reads 0.1x input = $0.40 (Nick's brief for
//               phase 4a, 7 Dec 2026; phase 3 had $0.20 here, which was 0.05x).
// Models a server-side fallback can land on (same source):
//   Sonnet 5    $2 in / $10 out.   Opus 5 and Opus 4.8   $5 in / $25 out.
//   Their cache-read prices are not in the source; 0.1x input is ASSUMED.
// Cache writes (5-minute TTL) cost 1.25x the input price on every model.
// Re-check these when Anthropic changes its prices; the ledger keeps the cost
// worked out at the time of each call.

/** Models the admin may choose. */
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

/** Every model a response can name, chosen or fallen back to. */
export const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, longAbove: 100_000, long: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.4 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5 },
};

/** The dearest known rate: what an unknown model is charged, so the cap errs on the side of stopping early. */
export const DEAREST: Price = Object.values(PRICES).reduce((a, b) => (b.input + b.output > a.input + a.output ? b : a));

/** Longest ids first, so "claude-sonnet-5-5" is never read as "claude-sonnet-5". */
const IDS = Object.keys(PRICES).sort((a, b) => b.length - a.length);

export interface UsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export interface IterationLike extends UsageLike {
  type?: string;
  model?: string | null;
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

/** The priced id a model name maps to (dated or suffixed ids resolve to their base); unknown is null. */
export function pricedModel(model: string | null | undefined): string | null {
  if (!model) return null;
  for (const id of IDS) if (model === id || model.startsWith(`${id}-2`) || model.startsWith(`${id}@`)) return id;
  return null;
}

/** Cost in USD of one usage block on one model. An unknown model is charged at the dearest known rate. */
export function costUsd(model: string | null | undefined, usage: UsageLike | null | undefined): number {
  const t = tokensOf(usage);
  const id = pricedModel(model);
  const price = id ? PRICES[id] : DEAREST;
  let p: { input: number; output: number; cacheRead: number } = price;
  const prompt = t.input + t.cacheCreation + t.cacheRead;
  if (price.longAbove !== undefined && price.long && prompt > price.longAbove) p = price.long;
  const usd = (t.input * p.input + t.cacheCreation * p.input * CACHE_WRITE_MULT + t.cacheRead * p.cacheRead + t.output * p.output) / 1_000_000;
  return Math.round(usd * 1e8) / 1e8;
}

/**
 * The cost and tokens of a whole response. With a server-side fallback (or
 * any multi-step usage) the API lists each iteration with its own model:
 * each is priced by its own model and the parts summed, so a declined
 * attempt that was billed is never lost. Without iterations, the top-level
 * usage is priced by the model that served.
 */
export function responseCost(served: string, usage: (UsageLike & { iterations?: IterationLike[] | null }) | null | undefined): { usd: number; tokens: Tokens; unknown: string[] } {
  const its = usage?.iterations ?? [];
  const unknown: string[] = [];
  if (!its.length) {
    if (!pricedModel(served)) unknown.push(served);
    return { usd: costUsd(served, usage), tokens: tokensOf(usage), unknown };
  }
  let usd = 0;
  const tokens: Tokens = { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 };
  for (const it of its) {
    const model = it.model ?? served;
    if (!pricedModel(model)) unknown.push(model);
    usd += costUsd(model, it);
    const t = tokensOf(it);
    tokens.input += t.input;
    tokens.cacheCreation += t.cacheCreation;
    tokens.cacheRead += t.cacheRead;
    tokens.output += t.output;
  }
  return { usd: Math.round(usd * 1e8) / 1e8, tokens, unknown };
}
