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
