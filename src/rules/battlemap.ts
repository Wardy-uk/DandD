// The battle map is the world's own tiles. Movement cost, line of sight,
// cover and reach, shared by the server (to validate) and the client (to
// highlight what you can do). Pure.
import { T, isWalkable, keyX, keyY, tileKey } from '../world/tiles.ts';
import { MOVE_COST_DIFFICULT, MOVE_COST_WATER } from './tuning.ts';

export interface BattleMap {
  terrainAt(x: number, y: number): number;
  heightAt(x: number, y: number): number;
}

/**
 * Cost of stepping onto a tile in a fight. Difficult ground (forest, marsh,
 * stony ground, passes) costs 2; water you can wade (shallows, fords) costs 3.
 * Diagonal steps cost the same as straight ones.
 */
export function moveCost(t: number): number {
  if (!isWalkable(t)) return Infinity;
  if (t === T.SHALLOWS || t === T.FORD) return MOVE_COST_WATER;
  if (t === T.FOREST || t === T.MARSH || t === T.STONY || t === T.PASS) return MOVE_COST_DIFFICULT;
  return 1;
}

export function chebyshev(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

/** Walls, rock and unmade ground block sight. Trees do not; they give cover. */
export function opaque(t: number): boolean {
  return t === T.WALL || t === T.ROCK || t === T.VOID;
}

function obstacle(t: number): boolean {
  return t === T.FOREST || t === T.WALL || t === T.ROCK;
}

/** Tiles on the line from a to b, both ends included (Bresenham). */
export function lineTiles(x0: number, y0: number, x1: number, y1: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (let guard = 0; guard < 512; guard++) {
    out.push([x, y]);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return out;
}

/** Can a see b? Opaque tiles between them (not at either end) block the view. */
export function lineOfSight(map: BattleMap, ax: number, ay: number, bx: number, by: number): boolean {
  const line = lineTiles(ax, ay, bx, by);
  for (let i = 1; i < line.length - 1; i++) if (opaque(map.terrainAt(line[i][0], line[i][1]))) return false;
  return true;
}

/**
 * Cover against a ranged attack (+2 Guard): the target stands in forest, or a
 * tree is on the line between them, or a tree, wall or rock is right next to
 * the target on the attacker's side. Melee attacks ignore cover.
 */
export function hasCover(map: BattleMap, ax: number, ay: number, tx: number, ty: number): boolean {
  if (chebyshev(ax, ay, tx, ty) <= 1) return false;
  if (map.terrainAt(tx, ty) === T.FOREST) return true;
  const line = lineTiles(ax, ay, tx, ty);
  for (let i = 1; i < line.length - 1; i++) if (map.terrainAt(line[i][0], line[i][1]) === T.FOREST) return true;
  const dx = Math.sign(ax - tx);
  const dy = Math.sign(ay - ty);
  const near: Array<[number, number]> = [[tx + dx, ty + dy]];
  if (dx !== 0 && dy !== 0) near.push([tx + dx, ty], [tx, ty + dy]);
  return near.some(([x, y]) => !(x === ax && y === ay) && obstacle(map.terrainAt(x, y)));
}

/** High ground: the attacker stands higher than the target and shoots from range. */
export function highGround(map: BattleMap, ax: number, ay: number, tx: number, ty: number): boolean {
  return chebyshev(ax, ay, tx, ty) > 1 && map.heightAt(ax, ay) > map.heightAt(tx, ty);
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

export interface Reach {
  cost: number;
  prev: number;
}

/**
 * Tiles reachable from (sx, sy) within `budget` movement. `blocked` says who
 * stands on a tile: you may pass through allies but not foes, and you may not
 * stop on anyone (use stopTiles for that). `inArea` limits the fight's battle
 * map. Diagonal steps may not cut a corner of an unwalkable tile. The start
 * tile is included at cost 0.
 */
export function reachable(
  map: BattleMap,
  sx: number,
  sy: number,
  budget: number,
  blocked: (x: number, y: number) => 'ally' | 'foe' | null,
  inArea: (x: number, y: number) => boolean,
): Map<number, Reach> {
  const best = new Map<number, Reach>();
  best.set(tileKey(sx, sy), { cost: 0, prev: -1 });
  // Costs are small integers, so a bucket queue is exact and cheap.
  const buckets: Array<Array<[number, number]>> = [[[sx, sy]]];
  for (let c = 0; c < buckets.length && c <= budget; c++) {
    const bucket = buckets[c];
    if (!bucket) continue;
    for (const [x, y] of bucket) {
      const k = tileKey(x, y);
      if ((best.get(k) as Reach).cost !== c) continue;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inArea(nx, ny)) continue;
        const step = moveCost(map.terrainAt(nx, ny));
        if (!Number.isFinite(step)) continue;
        if (dx !== 0 && dy !== 0 && (!isWalkable(map.terrainAt(x + dx, y)) || !isWalkable(map.terrainAt(x, y + dy)))) continue;
        if (blocked(nx, ny) === 'foe') continue;
        const nc = c + step;
        if (nc > budget) continue;
        const nk = tileKey(nx, ny);
        const old = best.get(nk);
        if (old && old.cost <= nc) continue;
        best.set(nk, { cost: nc, prev: k });
        (buckets[nc] ??= []).push([nx, ny]);
      }
    }
  }
  return best;
}

/** The tiles of `reach` you may end a move on: nobody else standing there. */
export function stopTiles(reach: Map<number, Reach>, sx: number, sy: number, blocked: (x: number, y: number) => 'ally' | 'foe' | null): Map<number, Reach> {
  const out = new Map<number, Reach>();
  const start = tileKey(sx, sy);
  for (const [k, r] of reach) if (k === start || blocked(keyX(k), keyY(k)) === null) out.set(k, r);
  return out;
}

/** The path (excluding the start) to tile key k through `reach`. */
export function pathTo(reach: Map<number, Reach>, k: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let c = k; c !== -1; c = (reach.get(c) as Reach).prev) {
    const r = reach.get(c);
    if (!r || r.prev === -1) break;
    out.push([keyX(c), keyY(c)]);
  }
  return out.reverse();
}
