// A* over tiles. The caller supplies terrainAt(x, y), which returns T.VOID
// for ground that has not been generated: such tiles are never entered.
import { MinHeap } from './heap.ts';
import { MIN_STEP_COST, STEP_COST, T, isWalkable, keyX, keyY, tileKey } from './tiles.ts';

export type TerrainAt = (x: number, y: number) => number;

export interface PathOptions {
  /** Give up after expanding this many tiles. */
  maxNodes?: number;
  /** Multiply the heuristic (>1 trades optimality for speed on long routes). */
  greed?: number;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

/**
 * Cheapest 8-way path from (sx, sy) to (tx, ty), excluding the start tile.
 * Diagonal steps need both orthogonal neighbours walkable (no corner cutting).
 * Returns null if the target is unwalkable, ungenerated or unreachable
 * within the node budget. Returns [] when start equals target.
 */
export function findPath(
  terrainAt: TerrainAt,
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  options: PathOptions = {},
): Array<[number, number]> | null {
  const maxNodes = options.maxNodes ?? 20000;
  const greed = options.greed ?? 1;
  if (!isWalkable(terrainAt(tx, ty))) return null;
  if (sx === tx && sy === ty) return [];

  const h = (x: number, y: number): number => {
    const dx = Math.abs(x - tx);
    const dy = Math.abs(y - ty);
    return (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)) * MIN_STEP_COST * greed;
  };
  const startKey = tileKey(sx, sy);
  const goalKey = tileKey(tx, ty);
  const g = new Map<number, number>([[startKey, 0]]);
  const prev = new Map<number, number>();
  const closed = new Set<number>();
  const open = new MinHeap();
  open.push(startKey, h(sx, sy));
  let expanded = 0;

  while (open.size > 0) {
    const [k] = open.pop();
    if (closed.has(k)) continue;
    if (k === goalKey) {
      const path: Array<[number, number]> = [];
      for (let c = k; c !== startKey; c = prev.get(c) as number) path.push([keyX(c), keyY(c)]);
      return path.reverse();
    }
    closed.add(k);
    if (++expanded > maxNodes) return null;
    const x = keyX(k);
    const y = keyY(k);
    const gk = g.get(k) as number;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      const t = terrainAt(nx, ny);
      if (t === T.VOID || !isWalkable(t)) continue;
      if (dx !== 0 && dy !== 0 && (!isWalkable(terrainAt(x + dx, y)) || !isWalkable(terrainAt(x, y + dy)))) continue;
      const nk = tileKey(nx, ny);
      if (closed.has(nk)) continue;
      const cost = gk + STEP_COST[t] * (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1);
      const old = g.get(nk);
      if (old === undefined || cost < old) {
        g.set(nk, cost);
        prev.set(nk, k);
        open.push(nk, cost + h(nx, ny));
      }
    }
  }
  return null;
}
