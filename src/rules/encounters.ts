// When the road turns nasty: encounter chances, rest interruptions and where
// monsters appear. Pure; the caller supplies the dice.
import { chebyshev, lineOfSight } from './battlemap.ts';
import type { BattleMap } from './battlemap.ts';
import type { Rng } from './dice.ts';
import type { FoePlacement } from './fight.ts';
import {
  ENCOUNTER_BASE,
  ENCOUNTER_GRACE_STEPS,
  ENCOUNTER_PER_DANGER,
  REST_INTERRUPT_BASE,
  REST_INTERRUPT_PER_DANGER,
  SPAWN_MAX,
  SPAWN_MIN,
  SURVIVAL_ENCOUNTER_MULT,
} from './tuning.ts';
import { T, isWalkable } from '../world/tiles.ts';

/** More trouble in forest and marsh, much less on roads. */
export function terrainEncounterMult(t: number): number {
  switch (t) {
    case T.FOREST:
      return 1.5;
    case T.MARSH:
      return 1.6;
    case T.ROAD:
    case T.BRIDGE:
      return 0.35;
    case T.FLOOR:
      return 0.6;
    case T.SAND:
      return 0.8;
    case T.STONY:
    case T.PASS:
      return 1.15;
    default:
      return 1;
  }
}

/**
 * Chance of an encounter for one tile walked. Zero in settlements, in
 * danger-0 land, and within the grace after the last fight, rest or town.
 */
export function encounterChance(opts: { danger: number; terrain: number; stepsSince: number; inSettlement: boolean; survival: boolean }): number {
  if (opts.inSettlement || opts.danger <= 0 || opts.stepsSince < ENCOUNTER_GRACE_STEPS) return 0;
  const base = (ENCOUNTER_BASE + ENCOUNTER_PER_DANGER * opts.danger) * terrainEncounterMult(opts.terrain);
  return base * (opts.survival ? SURVIVAL_ENCOUNTER_MULT : 1);
}

/**
 * Whether (and when) a rest of `ms` milliseconds is interrupted. The
 * per-minute chance is scaled to the rest's length. Never in a settlement.
 * Returns the offset into the rest, or null.
 */
export function restInterruption(rng: Rng, danger: number, ms: number, inSettlement: boolean): number | null {
  if (inSettlement || danger <= 0 || ms <= 0) return null;
  const perMinute = Math.min(0.95, REST_INTERRUPT_BASE + REST_INTERRUPT_PER_DANGER * danger);
  const p = 1 - Math.pow(1 - perMinute, ms / 60_000);
  if (rng.next() >= p) return null;
  return Math.round(ms * (0.15 + 0.7 * rng.next()));
}

/**
 * Places a group of foes the way they turn up in the world: a spot SPAWN_MIN
 * to SPAWN_MAX tiles away that the adventurer can see, with the group around
 * it. Returns null if there is nowhere sensible (then there is no encounter).
 */
export function placeFoes(
  rng: Rng,
  map: BattleMap,
  hx: number,
  hy: number,
  kinds: ReadonlyArray<{ kind: string; maxHp: number }>,
  ok: (x: number, y: number) => boolean,
  taken: ReadonlySet<string> = new Set(),
): FoePlacement[] | null {
  const free = new Set<string>(taken);
  free.add(`${hx},${hy}`);
  const walk = (x: number, y: number): boolean => isWalkable(map.terrainAt(x, y)) && ok(x, y) && !free.has(`${x},${y}`);
  let spot: [number, number] | null = null;
  for (let tries = 0; tries < 60 && !spot; tries++) {
    const d = SPAWN_MIN + Math.floor(rng.next() * (SPAWN_MAX - SPAWN_MIN + 1));
    const a = rng.next() * Math.PI * 2;
    const x = hx + Math.round(Math.cos(a) * d);
    const y = hy + Math.round(Math.sin(a) * d);
    if (walk(x, y) && chebyshev(x, y, hx, hy) >= SPAWN_MIN - 1 && lineOfSight(map, hx, hy, x, y)) spot = [x, y];
  }
  if (!spot) return null;
  return placeAround(map, spot[0], spot[1], kinds, walk, free);
}

/** Puts each foe on the nearest free walkable tile around (cx, cy). */
export function placeAround(
  map: BattleMap,
  cx: number,
  cy: number,
  kinds: ReadonlyArray<{ kind: string; maxHp: number }>,
  walk: (x: number, y: number) => boolean,
  used: Set<string> = new Set(),
): FoePlacement[] | null {
  const out: FoePlacement[] = [];
  for (const k of kinds) {
    let placed = false;
    for (let r = 0; r <= 4 && !placed; r++) {
      for (let dy = -r; dy <= r && !placed; dy++) {
        for (let dx = -r; dx <= r && !placed; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = cx + dx;
          const y = cy + dy;
          if (!walk(x, y) || used.has(`${x},${y}`) || !isWalkable(map.terrainAt(x, y))) continue;
          used.add(`${x},${y}`);
          out.push({ ...k, x, y });
          placed = true;
        }
      }
    }
    if (!placed) return out.length ? out : null;
  }
  return out;
}
