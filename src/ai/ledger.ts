// The ledger: one row per AI call (or per call the budget skipped), priced
// from the API's own usage figures by the model that actually served it.
import type { DatabaseSync } from 'node:sqlite';
import { dayKey, monthDaysSoFar, monthKey, round4 } from './budget.ts';
import type { Tokens } from './pricing.ts';

export type Outcome = 'ok' | 'refusal' | 'error' | 'skipped_budget';
export const OUTCOMES: readonly Outcome[] = ['ok', 'refusal', 'error', 'skipped_budget'];

export interface LedgerRow {
  feature: string;
  playerId: number | null;
  adventurerId: number | null;
  model: string | null;
  tokens: Tokens;
  costUsd: number;
  outcome: Outcome;
  fallback: boolean;
}

export function record(db: DatabaseSync, now: Date, r: LedgerRow): void {
  db.prepare(
    `INSERT INTO ai_ledger (ts, day, feature, player_id, adventurer_id, model, input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, cost_usd, outcome, fallback)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(now.toISOString(), dayKey(now), r.feature, r.playerId, r.adventurerId, r.model, r.tokens.input, r.tokens.cacheCreation, r.tokens.cacheRead, r.tokens.output, r.costUsd, r.outcome, r.fallback ? 1 : 0);
}

/** USD spent in the local month of `now`, and on its local day. */
export function spendUsd(db: DatabaseSync, now: Date): { month: number; today: number } {
  const m = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM ai_ledger WHERE substr(day, 1, 7) = ?').get(monthKey(now)) as { s: number };
  const d = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM ai_ledger WHERE day = ?').get(dayKey(now)) as { s: number };
  return { month: Number(m.s), today: Number(d.s) };
}

/** USD one player's calls cost on the local day of `now`. */
export function playerSpendTodayUsd(db: DatabaseSync, playerId: number, now: Date): number {
  const r = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM ai_ledger WHERE day = ? AND player_id = ?').get(dayKey(now), playerId) as { s: number };
  return Number(r.s);
}

export interface LedgerReport {
  byPlayer: Array<{ playerId: number | null; username: string | null; spentGbp: number; calls: number }>;
  byFeature: Array<{ feature: string; spentGbp: number; calls: number }>;
  daily: Array<{ day: string; spentGbp: number; calls: number }>;
  outcomes: Record<Outcome, number>;
}

/** This month's breakdowns, converted at the current dollar rate. */
export function report(db: DatabaseSync, now: Date, usdToGbp: number): LedgerReport {
  const month = monthKey(now);
  const byPlayer = (db
    .prepare(
      `SELECT l.player_id AS player_id, p.username AS username, SUM(l.cost_usd) AS usd, COUNT(*) AS n
       FROM ai_ledger l LEFT JOIN players p ON p.id = l.player_id
       WHERE substr(l.day, 1, 7) = ? GROUP BY l.player_id ORDER BY usd DESC, n DESC`,
    )
    .all(month) as Array<{ player_id: number | null; username: string | null; usd: number; n: number }>).map((r) => ({
    playerId: r.player_id === null ? null : Number(r.player_id),
    username: r.player_id === null ? null : (r.username ?? null),
    spentGbp: round4(Number(r.usd) * usdToGbp),
    calls: Number(r.n),
  }));
  const byFeature = (db
    .prepare('SELECT feature, SUM(cost_usd) AS usd, COUNT(*) AS n FROM ai_ledger WHERE substr(day, 1, 7) = ? GROUP BY feature ORDER BY usd DESC, n DESC')
    .all(month) as Array<{ feature: string; usd: number; n: number }>).map((r) => ({ feature: r.feature, spentGbp: round4(Number(r.usd) * usdToGbp), calls: Number(r.n) }));
  const perDay = new Map<string, { usd: number; n: number }>();
  for (const r of db.prepare('SELECT day, SUM(cost_usd) AS usd, COUNT(*) AS n FROM ai_ledger WHERE substr(day, 1, 7) = ? GROUP BY day').all(month) as Array<{ day: string; usd: number; n: number }>) {
    perDay.set(r.day, { usd: Number(r.usd), n: Number(r.n) });
  }
  const daily = monthDaysSoFar(now).map((day) => ({ day, spentGbp: round4((perDay.get(day)?.usd ?? 0) * usdToGbp), calls: perDay.get(day)?.n ?? 0 }));
  const outcomes = { ok: 0, refusal: 0, error: 0, skipped_budget: 0 } as Record<Outcome, number>;
  for (const r of db.prepare('SELECT outcome, COUNT(*) AS n FROM ai_ledger WHERE substr(day, 1, 7) = ? GROUP BY outcome').all(month) as Array<{ outcome: Outcome; n: number }>) {
    if (r.outcome in outcomes) outcomes[r.outcome] = Number(r.n);
  }
  return { byPlayer, byFeature, daily, outcomes };
}
