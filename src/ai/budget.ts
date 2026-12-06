// Budget pacing. Pure: every function takes `now` explicitly, and day and
// month keys come from LOCAL date getters (the Pi runs on UK time), never
// from toISOString, which is UTC and would move midnight by an hour in summer.
//
// The daily allowance is what was left of the cap at the start of today,
// shared evenly over the days left in the month including today:
//   allowance = (cap - spent before today) / days left including today
// Bands:
//   full    spent today is under today's allowance: full narration
//   lean    spent today has reached today's allowance: shorter narration,
//           templates for routine lines, the naming queue paused
//   capped  spent this month has reached the cap: no AI calls at all
// Play never stops in any band.

export type Band = 'full' | 'lean' | 'capped';

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** YYYY-MM-DD in local time. */
export function dayKey(now: Date): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** YYYY-MM in local time. */
export function monthKey(now: Date): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

export function daysInMonth(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
}

/** Days left in the month, counting today. On the last day of a month this is 1. */
export function daysLeftIncludingToday(now: Date): number {
  return daysInMonth(now) - now.getDate() + 1;
}

/** Every day key of `now`'s month from the 1st up to and including today, oldest first. */
export function monthDaysSoFar(now: Date): string[] {
  const out: string[] = [];
  for (let d = 1; d <= now.getDate(); d++) out.push(`${monthKey(now)}-${pad2(d)}`);
  return out;
}

export interface BudgetInput {
  capGbp: number;
  /** Everything spent this month, today included. */
  spentMonthGbp: number;
  spentTodayGbp: number;
  now: Date;
}

export interface BudgetState {
  band: Band;
  allowanceGbp: number;
  daysLeft: number;
  capPct: number;
}

export function budgetState(inp: BudgetInput): BudgetState {
  const daysLeft = daysLeftIncludingToday(inp.now);
  const before = Math.max(0, inp.spentMonthGbp - inp.spentTodayGbp);
  const allowanceGbp = Math.max(0, inp.capGbp - before) / daysLeft;
  const capPct = inp.capGbp > 0 ? (inp.spentMonthGbp / inp.capGbp) * 100 : 100;
  let band: Band = 'full';
  if (inp.spentMonthGbp >= inp.capGbp) band = 'capped';
  else if (inp.spentTodayGbp >= allowanceGbp) band = 'lean';
  return { band, allowanceGbp, daysLeft, capPct };
}

/** Four decimal places, as a number (the admin contract never sends strings). */
export function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

// ---------------------------------------------------------------------------
// Per-player pacing: one player cannot spend the whole month in an evening.
// Each player's share of today's allowance is the allowance split between
// the players who played in the last 7 days (at least 1).

export type Pace = 'normal' | 'lean' | 'throttled';

export function playerShare(allowanceGbp: number, activePlayers: number): number {
  return allowanceGbp / Math.max(1, Math.floor(activePlayers));
}

/** Under their share: normal. Over it: lean. Over twice it: throttled. */
export function playerPace(spentTodayGbp: number, shareGbp: number): Pace {
  if (spentTodayGbp >= 2 * shareGbp) return 'throttled';
  if (spentTodayGbp >= shareGbp) return 'lean';
  return 'normal';
}

/** A throttled player gets at most one AI-run DM turn in this long; the rest are template replies. */
export const THROTTLE_MS = 60_000;

export interface TurnPlan {
  ai: boolean;
  /** Most tool rounds before the DM must narrate. */
  toolRounds: number;
  maxTokens: number;
  brief: boolean;
}

/**
 * How a DM turn runs, from the global band, the player's pace and when that
 * player last had an AI-run turn (`now` passed in, never read here).
 */
export function dmTurnPlan(inp: { band: Band; pace: Pace; now: number; lastAiTurnAt: number | null }): TurnPlan {
  const template: TurnPlan = { ai: false, toolRounds: 0, maxTokens: 0, brief: true };
  if (inp.band === 'capped') return template;
  if (inp.pace === 'throttled') {
    if (inp.lastAiTurnAt !== null && inp.now - inp.lastAiTurnAt < THROTTLE_MS) return template;
    return { ai: true, toolRounds: 1, maxTokens: 900, brief: true };
  }
  if (inp.pace === 'lean') return { ai: true, toolRounds: 1, maxTokens: 900, brief: true };
  if (inp.band === 'lean') return { ai: true, toolRounds: 2, maxTokens: 1200, brief: true };
  return { ai: true, toolRounds: 3, maxTokens: 3000, brief: false };
}

/** Routine lines (repeat arrivals, region lines): AI only when both the world and the player are under budget. */
export function routineByAi(band: Band, pace: Pace): boolean {
  return band === 'full' && pace === 'normal';
}
