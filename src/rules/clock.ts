// Phase 5c: the world clock (spec "5c decisions" 1, "Time (5f)"). One shared
// clock derived from real time and never moved by anything: game time = a
// fixed game epoch + (real now - a fixed real epoch) x CLOCK_SPEED. Both
// epochs live on the world row, so a restart never shifts the clock. Pure.
//
// Game time is in milliseconds from the start of day 1 (00:00). Only what
// mysteries need is here: the time, the phase of day, the day number and the
// midnights between two moments. Weather, durations and "wait until" are 5f.

/** One game day per 4 real hours. */
export const CLOCK_SPEED = 6;
export const GAME_DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** A new world's clock starts at day 1, 08:00. */
export const CLOCK_START_MS = 8 * HOUR_MS;

export type Phase = 'dawn' | 'day' | 'dusk' | 'night';
export const PHASES: readonly Phase[] = ['dawn', 'day', 'dusk', 'night'];

/** The two epochs: the real moment (ms) the game clock read `gameMs`. */
export interface ClockEpoch {
  epochAt: number;
  gameMs: number;
}

/** Game time (ms from day 1, 00:00) at a real moment. */
export function gameTime(e: ClockEpoch, realNow: number): number {
  return e.gameMs + (realNow - e.epochAt) * CLOCK_SPEED;
}

/** The real moment the game clock reads `gameMs`. */
export function realAt(e: ClockEpoch, gameMs: number): number {
  return e.epochAt + (gameMs - e.gameMs) / CLOCK_SPEED;
}

/** Day 1, 2, ... */
export function gameDay(gameMs: number): number {
  return Math.floor(gameMs / GAME_DAY_MS) + 1;
}

function msOfDay(gameMs: number): number {
  return ((gameMs % GAME_DAY_MS) + GAME_DAY_MS) % GAME_DAY_MS;
}

/** "23:18". */
export function clockText(gameMs: number): string {
  const m = Math.floor(msOfDay(gameMs) / 60_000);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Dawn 05:00 to 07:00, day 07:00 to 18:00, dusk 18:00 to 20:00, night 20:00 to 05:00. */
export function phaseOf(gameMs: number): Phase {
  const h = msOfDay(gameMs) / HOUR_MS;
  if (h >= 5 && h < 7) return 'dawn';
  if (h >= 7 && h < 18) return 'day';
  if (h >= 18 && h < 20) return 'dusk';
  return 'night';
}

/** The light a phase gives, for the DM's scene. */
export const PHASE_LIGHT: Record<Phase, string> = { dawn: 'first light', day: 'daylight', dusk: 'failing light', night: 'dark' };

/** Game midnights passed after real moment `fromReal`, up to and including `toReal`. */
export function midnightsBetween(e: ClockEpoch, fromReal: number, toReal: number): number {
  return Math.max(0, Math.floor(gameTime(e, toReal) / GAME_DAY_MS) - Math.floor(gameTime(e, fromReal) / GAME_DAY_MS));
}

/** The game time of the n-th midnight after game time `fromGame` (n >= 1). */
export function nthMidnightAfter(fromGame: number, n: number): number {
  return (Math.floor(fromGame / GAME_DAY_MS) + n) * GAME_DAY_MS;
}
