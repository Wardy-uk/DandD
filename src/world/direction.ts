// "Head north for 20 tiles": where to walk to. One bounded breadth-first
// search from the adventurer (a single node budget for the whole question),
// then the reachable tile that best fits the direction and distance. The old
// way tried up to hundreds of separate path searches; this one cannot.
import { isWalkable } from './tiles.ts';

export const DIRECTION_BUDGET = 20_000;

/**
 * The reachable tile that goes furthest along (dx, dy) up to `dist` tiles,
 * staying close to the line; null when nothing reachable lies that way.
 * `visited` reports how many tiles the search touched (never above `budget`).
 */
export function directionTarget(
  terrainAt: (x: number, y: number) => number,
  x: number,
  y: number,
  dx: number,
  dy: number,
  dist: number,
  budget = DIRECTION_BUDGET,
): { target: [number, number] | null; visited: number } {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const seen = new Set<string>([`${x},${y}`]);
  const queue: Array<[number, number]> = [[x, y]];
  let best: [number, number] | null = null;
  let bestScore = 0.5; // must get somewhere along the way
  for (let head = 0; head < queue.length && seen.size < budget; head++) {
    const [cx, cy] = queue[head];
    const ox = cx - x;
    const oy = cy - y;
    const along = ox * ux + oy * uy;
    const across = Math.abs(ox * uy - oy * ux);
    const score = Math.min(along, dist) - 0.6 * across - 0.3 * Math.max(0, along - dist);
    if (along > 0 && score > bestScore) {
      bestScore = score;
      best = [cx, cy];
    }
    if (Math.max(Math.abs(ox), Math.abs(oy)) >= dist + 4) continue; // no need to look further out
    for (let sy = -1; sy <= 1; sy++) {
      for (let sx = -1; sx <= 1; sx++) {
        if (!sx && !sy) continue;
        const nx = cx + sx;
        const ny = cy + sy;
        const k = `${nx},${ny}`;
        if (seen.has(k) || !isWalkable(terrainAt(nx, ny))) continue;
        // No corner cutting, the same rule as the path finder.
        if (sx && sy && (!isWalkable(terrainAt(cx + sx, cy)) || !isWalkable(terrainAt(cx, cy + sy)))) continue;
        seen.add(k);
        queue.push([nx, ny]);
        if (seen.size >= budget) break;
      }
    }
  }
  return { target: best, visited: seen.size };
}
