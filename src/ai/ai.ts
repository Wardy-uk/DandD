// The single entry point for every AI call: ai.call({feature, playerId,
// adventurerId, tier, ...}). It applies the budget band, picks the model and
// effort from the settings in force, asks for server-side fallback where the
// model supports it, and writes one ledger row per call priced by the model
// that actually served it. It never throws: a refusal, an error or a skipped
// call comes back as { ok: false } and the caller uses a template.
import type { Ctx } from '../server/db.ts';
import { budgetState, playerPace, playerShare } from './budget.ts';
import type { Band, BudgetState, Pace } from './budget.ts';
import { describeError } from './client.ts';
import type { AiMessage, AiMessageParam, AiParams, AiTextBlockParam, AiTool, AiTransport } from './client.ts';
import { playerSpendTodayUsd, record, spendUsd } from './ledger.ts';
import type { Outcome } from './ledger.ts';
import { responseCost, tokensOf } from './pricing.ts';
import type { ModelId } from './pricing.ts';
import { readSettings } from './settings.ts';
import type { AiSettings } from './settings.ts';

/** dm: conversation and scenes; fast: routine lines and naming; planner (phase 4a): arc plans at accept. */
export type Tier = 'dm' | 'fast' | 'planner';

export interface CallOptions {
  feature: string;
  playerId: number | null;
  adventurerId: number | null;
  tier: Tier;
  system: AiTextBlockParam[];
  messages: AiMessageParam[];
  tools?: AiTool[];
  toolChoice?: AiParams['tool_choice'];
  maxTokens: number;
  /** A JSON schema for structured output (naming). */
  schema?: Record<string, unknown>;
  /** Phase 5c: a longer request timeout for a long call (the client's default is 90 s). */
  timeoutMs?: number;
}

export type CallResult =
  | { ok: true; message: AiMessage; band: Band }
  | { ok: false; outcome: Exclude<Outcome, 'ok'> | 'unavailable'; band: Band };

/** Models that take server-side fallback on a refusal (Haiku 5.5 has none). */
const FALLBACK_MODELS: readonly ModelId[] = ['claude-sonnet-5-5', 'claude-opus-5-5'];
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface Budget extends BudgetState {
  spentMonthUsd: number;
  spentTodayUsd: number;
  spentMonthGbp: number;
  spentTodayGbp: number;
}

export class Ai {
  private ctx: Ctx;
  private transport: AiTransport | null;

  constructor(ctx: Ctx, transport: AiTransport | null) {
    this.ctx = ctx;
    this.transport = transport;
  }

  /** Whether calls can be made at all (an API key is configured). */
  available(): boolean {
    return this.transport !== null;
  }

  settings(): AiSettings {
    return readSettings(this.ctx.db, this.ctx.config.ai);
  }

  budget(now: Date = this.ctx.clock()): Budget {
    const s = this.settings();
    const spent = spendUsd(this.ctx.db, now);
    const spentMonthGbp = spent.month * s.usdToGbp;
    const spentTodayGbp = spent.today * s.usdToGbp;
    return { ...budgetState({ capGbp: s.capGbp, spentMonthGbp, spentTodayGbp, now }), spentMonthUsd: spent.month, spentTodayUsd: spent.today, spentMonthGbp, spentTodayGbp };
  }

  band(): Band {
    return this.budget().band;
  }

  /** Players who played in the last 7 days (at least 1): today's allowance is shared between them. */
  activePlayers(now: Date = this.ctx.clock()): number {
    const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    const r = this.ctx.db
      .prepare('SELECT COUNT(DISTINCT a.player_id) AS n FROM adventurers a JOIN players p ON p.id = a.player_id WHERE p.removed_at IS NULL AND a.last_seen_at >= ?')
      .get(since) as { n: number };
    return Math.max(1, Number(r.n));
  }

  /** One player's pace today against their share of today's allowance. */
  playerBudget(playerId: number, now: Date = this.ctx.clock()): { band: Band; shareGbp: number; spentTodayGbp: number; pace: Pace } {
    const b = this.budget(now);
    const s = this.settings();
    const shareGbp = playerShare(b.allowanceGbp, this.activePlayers(now));
    const spentTodayGbp = playerSpendTodayUsd(this.ctx.db, playerId, now) * s.usdToGbp;
    return { band: b.band, shareGbp, spentTodayGbp, pace: playerPace(spentTodayGbp, shareGbp) };
  }

  /** Records that a call was not made because the cap is reached. */
  skipped(feature: string, playerId: number | null, adventurerId: number | null): void {
    record(this.ctx.db, this.ctx.clock(), { feature, playerId, adventurerId, model: null, tokens: tokensOf(null), costUsd: 0, outcome: 'skipped_budget', fallback: false });
  }

  async call(o: CallOptions): Promise<CallResult> {
    const band = this.band();
    if (!this.transport) return { ok: false, outcome: 'unavailable', band };
    if (band === 'capped') {
      this.skipped(o.feature, o.playerId, o.adventurerId);
      return { ok: false, outcome: 'skipped_budget', band };
    }
    const s = this.settings();
    const model = o.tier === 'dm' ? s.dmModel : o.tier === 'planner' ? s.plannerModel : s.fastModel;
    const effort = o.tier === 'dm' ? s.dmEffort : o.tier === 'planner' ? s.plannerEffort : s.fastEffort;
    const params: AiParams = {
      model,
      max_tokens: o.maxTokens,
      system: o.system,
      messages: o.messages,
      output_config: { effort, ...(o.schema ? { format: { type: 'json_schema', schema: o.schema } } : {}) },
    };
    if (o.tools && o.tools.length) params.tools = o.tools;
    if (o.toolChoice) params.tool_choice = o.toolChoice;
    if (FALLBACK_MODELS.includes(model)) {
      params.betas = [FALLBACK_BETA];
      params.fallbacks = 'default';
    }
    let res: AiMessage;
    try {
      res = o.timeoutMs ? await this.transport.create(params, { timeoutMs: o.timeoutMs }) : await this.transport.create(params);
    } catch (err) {
      console.error(`[quest] ai ${o.feature} failed: ${describeError(err)}`);
      record(this.ctx.db, this.ctx.clock(), { feature: o.feature, playerId: o.playerId, adventurerId: o.adventurerId, model, tokens: tokensOf(null), costUsd: 0, outcome: 'error', fallback: false });
      return { ok: false, outcome: 'error', band };
    }
    const served = typeof res.model === 'string' && res.model ? res.model : model;
    const fallback = (res.usage?.iterations ?? []).some((i) => i.type === 'fallback_message');
    const refused = res.stop_reason === 'refusal';
    const cost = responseCost(served, res.usage);
    if (cost.unknown.length) console.warn(`[quest] ai ${o.feature}: no price for ${[...new Set(cost.unknown)].join(', ')}; charged at the dearest known rate`);
    record(this.ctx.db, this.ctx.clock(), {
      feature: o.feature,
      playerId: o.playerId,
      adventurerId: o.adventurerId,
      model: served,
      tokens: cost.tokens,
      costUsd: cost.usd,
      outcome: refused ? 'refusal' : 'ok',
      fallback,
    });
    if (refused) return { ok: false, outcome: 'refusal', band };
    return { ok: true, message: res, band };
  }
}

/** The text of a response (text blocks only, joined). */
export function textOf(m: AiMessage): string {
  return m.content
    .filter((b) => b.type === 'text')
    .map((b) => (b as { text: string }).text)
    .join('\n')
    .trim();
}
