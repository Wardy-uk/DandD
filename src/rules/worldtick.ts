// Phase 4b: the nightly world tick (spec 6.4). Pure: no database, no clock
// (`now` is passed in), no AI. The server (src/server/worldtick.ts) runs the
// rules half for every active region (3b's band logic, then the small rules
// here: roads, prices, relations, holdings, abandoned arcs) and asks the
// planner for 1 to 3 story moves a region, chosen ONLY from the candidate
// list the engine builds (validateMoves refuses anything else).
//
// Nick (7 Dec 2026): the tick is rules plus 1 to 3 AI story moves per active
// region, all engine-validated; it runs once a night (04:00 UK time) and on
// demand from the admin; a region is active when an adventurer was within one
// region of it in the last 7 days.
import { hashStr } from './hash.ts';
import type { Stance } from './factions.ts';

export const DAY_MS = 86_400_000;
/** The nightly tick's hour, UK local time (Europe/London). */
export const TICK_HOUR = 4;
/** A region is active when an adventurer was within one region of it in this many days. */
export const ACTIVE_DAYS = 7;
/** At most this many regions get story moves in one tick (most recently visited first). */
export const STORY_REGIONS_MAX = 6;
/** In the lean band: fewer regions, one move each. */
export const STORY_REGIONS_LEAN = 3;
export const STORY_MOVES_MAX = 3;
/** Candidates offered to the planner per region (bounded prompt). */
export const CANDIDATES_MAX = 14;
/** Snapshots (before and after images) are kept this long, then pruned. */
export const SNAPSHOT_KEEP_DAYS = 30;
/** An adventurer back after this long gets a "while you were away" recap. */
export const RECAP_GAP_MS = 8 * 3_600_000;
export const RECAP_LINES_MAX = 12;

/** Road danger per region: -1 calm (patrolled), 0 usual, up to 2 (raided, bands about). */
export const ROAD_MIN = -1;
export const ROAD_MAX = 2;
/** Prices per region, percent dearer (negative: cheaper), within these bounds. */
export const PRICE_MIN = -10;
export const PRICE_MAX = 10;
/** Most a region's prices move in one night. */
export const PRICE_STEP = 4;

// ---------------------------------------------------------------------------
// When: 04:00 in Europe/London, from any instant (GMT or BST alike).

const LONDON = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });

/** The wall-clock date and time in London at `ms`. */
export function londonParts(ms: number): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const p: Record<string, number> = {};
  for (const part of LONDON.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { y: p.year, m: p.month, d: p.day, h: p.hour, min: p.minute, s: p.second };
}

/** London's offset from UTC at `ms` (0 in winter, one hour in summer). */
function londonOffset(ms: number): number {
  const p = londonParts(ms);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ms / 1000) * 1000;
}

/** The instant London's clock reads `hour`:00 on that London date. */
function londonAt(y: number, m: number, d: number, hour: number): number {
  const wall = Date.UTC(y, m - 1, d, hour);
  let t = wall - londonOffset(wall);
  t = wall - londonOffset(t);
  return t;
}

/** The next 04:00 London time strictly after `after`. */
export function nextTickAt(after: number, hour = TICK_HOUR): number {
  const p = londonParts(after);
  const today = londonAt(p.y, p.m, p.d, hour);
  if (today > after) return today;
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
  return londonAt(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), hour);
}

/**
 * Whether a tick is owed at boot: the server was down at 04:00 and the last
 * tick is more than a day old. A world that has never ticked waits for its
 * first 04:00 (a deploy does not start a tick by itself).
 */
export function owedAtBoot(lastTickAt: number | null, now: number): boolean {
  return lastTickAt !== null && now - lastTickAt > DAY_MS;
}

// ---------------------------------------------------------------------------
// Which regions are active.

/** Every region within one region (Chebyshev 1) of any of these regions. Sorted by most recent first. */
export function activeRegions(seen: ReadonlyArray<{ rx: number; ry: number; at: number }>): Array<{ rx: number; ry: number; lastAt: number }> {
  const out = new Map<string, { rx: number; ry: number; lastAt: number }>();
  for (const s of seen) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const k = `${s.rx + dx},${s.ry + dy}`;
        const cur = out.get(k);
        // A region an adventurer stood in counts as more recent than its neighbours at the same moment.
        const at = s.at - (dx === 0 && dy === 0 ? 0 : 1);
        if (!cur || at > cur.lastAt) out.set(k, { rx: s.rx + dx, ry: s.ry + dy, lastAt: at });
      }
    }
  }
  return [...out.values()].sort((a, b) => b.lastAt - a.lastAt || a.rx - b.rx || a.ry - b.ry);
}

// ---------------------------------------------------------------------------
// The small rules. Each is bounded and deterministic from what it is given.

/**
 * Roads get more dangerous after a raid or with a band still marching
 * unbroken, calmer after a band is broken, and drift back to usual on a quiet
 * night. One step a night at most.
 */
export function roadDrift(cur: number, ev: { raids: number; bandsMarching: number; bandsBroken: number }): number {
  let next = cur;
  if (ev.raids > 0 || ev.bandsMarching > ev.bandsBroken) next = cur + 1;
  else if (ev.bandsBroken > 0) next = cur - 1;
  else if (cur > 0) next = cur - 1;
  else if (cur < 0) next = cur + 1;
  return Math.max(ROAD_MIN, Math.min(ROAD_MAX, next));
}

/**
 * Prices: dearer after raids (5% a recent raid) and while hamlets are still
 * burnt (2% each), back towards usual as they recover. At most PRICE_STEP a
 * night, within PRICE_MIN..PRICE_MAX.
 */
export function priceDrift(cur: number, ev: { recentRaids: number; burnt: number }): number {
  const target = Math.min(PRICE_MAX, 5 * ev.recentRaids + 2 * ev.burnt);
  const step = Math.max(-PRICE_STEP, Math.min(PRICE_STEP, target - cur));
  return Math.max(PRICE_MIN, Math.min(PRICE_MAX, cur + step));
}

const STANCE_ORDER: readonly Stance[] = ['war', 'rival', 'neutral', 'ally'];

/** One step towards war (dir -1) or towards friendship (dir +1). */
export function stanceStep(s: Stance, dir: -1 | 1): Stance {
  const i = STANCE_ORDER.indexOf(s);
  return STANCE_ORDER[Math.max(0, Math.min(STANCE_ORDER.length - 1, i + dir))];
}

/**
 * Relations drift from deeds: a pair of factions that shared a fact since the
 * last tick (a holding taken from one by the other, an arc set one against
 * the other, a raid on one's holding by...) steps one towards war. A quiet
 * pair thaws one step towards neutral on about one night in ten
 * (deterministic per pair and day).
 */
export function relationDrift(seed: number, a: string, b: string, day: number, stance: Stance, clashes: number): Stance {
  if (clashes > 0) return stanceStep(stance, -1);
  if (stance === 'neutral') return stance;
  if (hashStr(`${seed}:thaw:${a}:${b}:${day}`) % 10 !== 0) return stance;
  return stanceStep(stance, stance === 'ally' ? -1 : 1);
}

/** Whether the ruler retakes a hamlet held by outlaws tonight (one night in three, deterministic). */
export function retakeTonight(seed: number, placeId: string, day: number): boolean {
  return hashStr(`${seed}:retake:${placeId}:${day}`) % 3 === 0;
}

// ---------------------------------------------------------------------------
// Story moves: the planner picks from these, and only these.

export type MoveKind = 'npc_dies' | 'holding' | 'stance' | 'lair_cleared' | 'road';

export type Move =
  | { id: string; k: 'npc_dies'; npcId: number; placeId: string; why: string }
  | { id: string; k: 'holding'; placeId: string; from: string | null; to: string }
  | { id: string; k: 'stance'; a: string; b: string; from: Stance; to: Stance }
  | { id: string; k: 'lair_cleared'; placeId: string; from: string }
  | { id: string; k: 'road'; delta: 1 | -1; by: string };

/** What a move is about: no two moves of one tick may share a target. */
export function moveTarget(m: Move): string {
  switch (m.k) {
    case 'npc_dies':
      return `npc:${m.npcId}`;
    case 'holding':
    case 'lair_cleared':
      return `place:${m.placeId}`;
    case 'stance':
      return `pair:${m.a}:${m.b}`;
    case 'road':
      return 'road';
  }
}

/** JSON schema for the planner's reply (structured output). */
export const MOVES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['moves'],
  properties: {
    moves: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'text'],
        properties: { id: { type: 'string' }, text: { type: 'string' } },
      },
    },
  },
} as const;

/**
 * Checks the planner's reply: 1 to `max` moves, each a candidate id, no id
 * twice, no two on the same target, each with a cleaned line of text.
 * Anything else refuses the whole reply (one retry, then the rules pick).
 */
export function validateMoves(raw: unknown, cands: ReadonlyMap<string, Move>, max: number, clean: (t: unknown, max: number) => string | null): { ok: true; moves: Array<{ move: Move; text: string }> } | { ok: false; why: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, why: 'not an object' };
  const list = (raw as { moves?: unknown }).moves;
  if (!Array.isArray(list)) return { ok: false, why: 'no moves' };
  if (list.length < 1 || list.length > max) return { ok: false, why: `${list.length} moves` };
  const out: Array<{ move: Move; text: string }> = [];
  const targets = new Set<string>();
  for (const item of list) {
    const id = (item as { id?: unknown })?.id;
    const move = typeof id === 'string' ? cands.get(id) : undefined;
    if (!move) return { ok: false, why: `move ${String(id)} is not a candidate` };
    const t = moveTarget(move);
    if (targets.has(t)) return { ok: false, why: `two moves on ${t}` };
    targets.add(t);
    const text = clean((item as { text?: unknown }).text, 200);
    if (!text) return { ok: false, why: 'a move without text' };
    out.push({ move, text });
  }
  return { ok: true, moves: out };
}

/**
 * When the planner is not used (no AI, paused, or refused twice): the rules
 * pick zero or one move, deterministically from (seed, region, day), on about
 * half the nights.
 */
export function rulesPick(seed: number, rx: number, ry: number, day: number, cands: readonly Move[]): Move | null {
  if (!cands.length) return null;
  const h = hashStr(`${seed}:story:${rx},${ry}:${day}`);
  if (h % 2 === 1) return null;
  return cands[(h >>> 3) % cands.length];
}

/** Whether the story half runs, from the AI and the budget (spec 6.5). */
export type StoryState = 'on' | 'paused_cap' | 'paused_band' | 'no_ai';

/**
 * The story moves pause at the monthly cap. Spec 6.5 keeps ticks running when
 * the day's allowance is spent (lean); the tick has no player of its own, so
 * the world's own throttle is twice the day's allowance (as a player is
 * throttled at twice their share): past that, the story moves wait too. The
 * rules half always runs (it costs nothing).
 */
export function storyState(inp: { ai: boolean; band: 'full' | 'lean' | 'capped'; spentTodayGbp: number; allowanceGbp: number }): StoryState {
  if (!inp.ai) return 'no_ai';
  if (inp.band === 'capped') return 'paused_cap';
  if (inp.spentTodayGbp >= 2 * inp.allowanceGbp) return 'paused_band';
  return 'on';
}
