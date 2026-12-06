// The quest board: each settlement posts 3 to 5 jobs a day, generated from
// (world seed, settlement, day). Rules-generated now; the job text is
// templates (named_by 'template') for phase 3's DM to rewrite. Pure.
import type { MaterialId } from './crafting.ts';
import { makeRng, pick } from './dice.ts';
import { MONSTERS } from './monsters.ts';
import { JOB_DANGER_STEP, JOB_GOLD, JOB_ITEM_CHANCE, JOB_PER_TILE, JOB_XP } from './tuning.ts';

export type JobType = 'bounty' | 'clear' | 'delivery' | 'gather';

export interface JobTarget {
  kind?: string;
  count?: number;
  dungeonId?: string;
  dungeonName?: string;
  dungeonX?: number;
  dungeonY?: number;
  destId?: string;
  destName?: string;
  destX?: number;
  destY?: number;
  material?: MaterialId;
  amount?: number;
  /** Bounties count kills in this region. */
  rx?: number;
  ry?: number;
  /** Phase 3b: a Clear on a monster band (resolves for every holder when the band is broken). */
  bandId?: number;
  bandName?: string;
  /** Phase 3b: revenge for this raid (one per player). */
  raidId?: number;
}

export interface Job {
  id: string;
  type: JobType;
  board: string;
  boardName: string;
  day: number;
  title: string;
  text: string;
  /** 'dm' once the DM has reworded the title and text (phase 3). */
  namedBy: 'template' | 'dm';
  danger: number;
  target: JobTarget;
  reward: { gold: number; xp: number; item: boolean };
}

export interface BoardInputs {
  seed: number;
  settlement: { id: string; name: string; x: number; y: number; rx: number; ry: number };
  danger: number;
  day: number;
  /** Monster kinds that roam this region (not bosses). */
  monsters: readonly string[];
  /** Dungeons in this or a neighbouring region. */
  dungeons: ReadonlyArray<{ id: string; name: string; x: number; y: number }>;
  /** Other settlements someone has discovered. */
  destinations: ReadonlyArray<{ id: string; name: string; x: number; y: number }>;
  /** Phase 3b: a hamlet's headman pins up fewer notices (2), bounties and gathering only. */
  small?: boolean;
}

const DAY_MS = 86_400_000;

/** The board's day number (UTC days since the epoch), from an injected clock. */
export function dayOf(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS);
}

function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const GATHER: readonly MaterialId[] = ['metal', 'hide', 'cloth', 'wood', 'gem'];
const MATERIAL_NAMES: Record<string, string> = { metal: 'scrap metal', hide: 'leather scraps', cloth: 'cloth', wood: 'seasoned wood', gem: 'rough gems' };

const BOUNTY_TITLES = ['Cull the {plural}', 'Bounty: {plural}', 'Too many {plural}', 'Thin out the {plural}'];
const BOUNTY_TEXT = [
  'The {plural} took two sheep and a drunk last week. Kill {count} and bring proof.',
  'Farmers out by the old track are sick of {plural}. {count} dead ones, and the reeve pays.',
  'Somebody has to deal with the {plural}. It may as well be you. {count} of them.',
];
const CLEAR_TITLES = ['Clear {dungeon}', 'The thing in {dungeon}', 'End it in {dungeon}'];
const CLEAR_TEXT = [
  'Whatever rules {dungeon} has been dragging folk down there. Kill it and the town will remember.',
  'The elders want the master of {dungeon} dead. Nobody who went before came back.',
];
const DELIVERY_TITLES = ['A parcel for {dest}', 'Carry this to {dest}', 'Sealed letter for {dest}'];
const DELIVERY_TEXT = [
  'A sealed parcel for the reeve at {dest}. Do not open it. Do not lose it. Do not die.',
  'Medicine for {dest}, and they need it yesterday. Lose it and someone dies.',
];
const GATHER_TITLES = ['Wanted: {material}', 'The smith needs {material}', 'Buying {material}'];
const GATHER_TEXT = ['Bring {amount} {material} to this board. Salvage it from whatever you kill.', 'The forge is short of {material}. {amount} will do.'];

function plural(kind: string): string {
  const n = MONSTERS[kind]?.name.toLowerCase() ?? kind;
  if (n.endsWith('wolf')) return n.replace(/wolf$/, 'wolves');
  if (n.endsWith('s')) return n;
  return `${n}s`;
}

function fill(t: string, v: Record<string, string | number>): string {
  return t.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));
}

function scale(danger: number): number {
  return 1 + JOB_DANGER_STEP * Math.max(0, danger - 1);
}

/** Today's board for a settlement. The same inputs always give the same jobs. */
export function generateBoard(inp: BoardInputs): Job[] {
  const rng = makeRng((inp.seed ^ strHash(inp.settlement.id) ^ Math.imul(inp.day, 2654435761)) >>> 0);
  let count = 3 + Math.floor(rng.next() * 3);
  const types: JobType[] = ['bounty', 'gather'];
  if (inp.dungeons.length && !inp.small) types.push('clear');
  if (inp.destinations.length && !inp.small) types.push('delivery');
  // Every kind of job the place can offer is on the board, and up to 5 in all (a hamlet: 2).
  count = inp.small ? 2 : Math.max(count, types.length);
  const jobs: Job[] = [];
  const m = scale(inp.danger);
  for (let n = 0; n < count; n++) {
    const type = n < types.length ? types[n] : pick(rng, types);
    const id = `${inp.settlement.id}:${inp.day}:${n}`;
    const base = { id, type, board: inp.settlement.id, boardName: inp.settlement.name, day: inp.day, namedBy: 'template' as const, danger: inp.danger };
    if (type === 'bounty' && inp.monsters.length) {
      const kind = pick(rng, inp.monsters);
      const c = 3 + Math.floor(rng.next() * 4);
      const v = { plural: plural(kind), count: c };
      jobs.push({ ...base, title: fill(pick(rng, BOUNTY_TITLES), v), text: fill(pick(rng, BOUNTY_TEXT), v), target: { kind, count: c, rx: inp.settlement.rx, ry: inp.settlement.ry }, reward: { gold: Math.round(JOB_GOLD.bounty * m * (c / 4)), xp: Math.round(JOB_XP.bounty * m * (c / 4)), item: rng.next() < JOB_ITEM_CHANCE.bounty } });
    } else if (type === 'clear' && inp.dungeons.length) {
      const d = pick(rng, inp.dungeons);
      const v = { dungeon: d.name };
      jobs.push({ ...base, title: fill(pick(rng, CLEAR_TITLES), v), text: fill(pick(rng, CLEAR_TEXT), v), target: { dungeonId: d.id, dungeonName: d.name, dungeonX: d.x, dungeonY: d.y }, reward: { gold: Math.round(JOB_GOLD.clear * m), xp: Math.round(JOB_XP.clear * m), item: true } });
    } else if (type === 'delivery' && inp.destinations.length) {
      const d = pick(rng, inp.destinations);
      const dist = Math.round(Math.hypot(d.x - inp.settlement.x, d.y - inp.settlement.y));
      const v = { dest: d.name };
      jobs.push({ ...base, title: fill(pick(rng, DELIVERY_TITLES), v), text: fill(pick(rng, DELIVERY_TEXT), v), target: { destId: d.id, destName: d.name, destX: d.x, destY: d.y }, reward: { gold: Math.round((JOB_GOLD.delivery + JOB_PER_TILE.gold * dist) * m), xp: Math.round((JOB_XP.delivery + JOB_PER_TILE.xp * dist) * m), item: false } });
    } else {
      const material = pick(rng, GATHER);
      const amount = 3 + Math.floor(rng.next() * 4);
      const v = { material: MATERIAL_NAMES[material], amount };
      jobs.push({ ...base, type: 'gather', title: fill(pick(rng, GATHER_TITLES), v), text: fill(pick(rng, GATHER_TEXT), v), target: { material, amount }, reward: { gold: Math.round(JOB_GOLD.gather * m * (amount / 4)), xp: Math.round(JOB_XP.gather * m * (amount / 4)), item: false } });
    }
  }
  return jobs;
}

export const JOB_TEMPLATES: readonly string[] = [...BOUNTY_TITLES, ...BOUNTY_TEXT, ...CLEAR_TITLES, ...CLEAR_TEXT, ...DELIVERY_TITLES, ...DELIVERY_TEXT, ...GATHER_TITLES, ...GATHER_TEXT];
