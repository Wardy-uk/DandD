// Place density and encounter rate along a walk: `node scripts/measure-world.ts [seed] [tiles]`.
// A bot leaves the start in each of 8 directions (as walk.test.ts does) and
// counts, per 1,000 tiles walked: distinct places whose entrance came within
// sight (VISION tiles) of the route, and encounters. Phase 3b ("A living
// world") wrote this first to measure the world BEFORE it changed.
import { encounterChance } from '../src/rules/encounters.ts';
import { makeRng } from '../src/rules/dice.ts';
import { findPath } from '../src/world/pathfind.ts';
import { SETTLEMENT_RADIUS, regionDanger, regionPlan } from '../src/world/regions.ts';
import { regionSites } from '../src/world/sites.ts';
import { VISION, chunkOf, isWalkable, regionOfTile } from '../src/world/tiles.ts';
import { MemoryWorld } from '../src/world/test-world.ts';

const seed = Number(process.argv[2] ?? 20261206);
const DISTANCE = Number(process.argv[3] ?? 2000);
const DIRS: Array<[number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

function nearestWalkable(world: MemoryWorld, gx: number, gy: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let r = 0; r <= 24 && out.length < 6; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) === r && isWalkable(world.terrainAt(gx + dx, gy + dy))) out.push([gx + dx, gy + dy]);
    }
  }
  return out;
}

let tiles = 0;
const seenPlaces = new Set<string>();
const seenSites = new Set<string>();
let expected = 0;
let sampled = 0;
const rng = makeRng(seed);
for (const [dx, dy] of DIRS) {
  const world = new MemoryWorld(seed);
  let x = 0;
  let y = 0;
  world.ensureRing(x, y);
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  let steps = 0;
  let since = 0;
  while (x * ux + y * uy < DISTANCE) {
    let path: Array<[number, number]> | null = null;
    for (const [tx, ty] of nearestWalkable(world, Math.round(x + ux * 40), Math.round(y + uy * 40))) {
      path = findPath(world.terrainAt, x, y, tx, ty, { maxNodes: 80000 });
      if (path && path.length) break;
    }
    if (!path || !path.length) break;
    for (const [nx, ny] of path) {
      const changed = chunkOf(nx) !== chunkOf(x) || chunkOf(ny) !== chunkOf(y);
      x = nx;
      y = ny;
      steps++;
      if (changed) world.ensureRing(x, y);
      const rx = regionOfTile(x);
      const ry = regionOfTile(y);
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        for (const p of regionPlan(seed, rx + ox, ry + oy).places) if (Math.hypot(p.x - x, p.y - y) <= VISION) seenPlaces.add(p.id);
        for (const p of regionSites(seed, rx + ox, ry + oy)) if (Math.hypot(p.x - x, p.y - y) <= VISION) seenSites.add(p.id);
      }
      const inTown = regionPlan(seed, rx, ry).places.some((p) => p.kind === 'settlement' && Math.hypot(p.x - x, p.y - y) <= SETTLEMENT_RADIUS);
      since = inTown ? 0 : since + 1;
      const c = encounterChance({ danger: regionDanger(rx, ry), terrain: world.terrainAt(x, y), stepsSince: since, inSettlement: inTown, survival: false });
      expected += c;
      if (c > 0 && rng.next() < c) {
        sampled++;
        since = 0;
      }
    }
  }
  tiles += steps;
}
const per = (n: number): string => ((n * 1000) / tiles).toFixed(2);
console.log(`seed ${seed}: ${tiles} tiles walked (8 directions x ${DISTANCE})`);
console.log(`places within sight, before 3b (major places only): ${seenPlaces.size} (${per(seenPlaces.size)} per 1,000 tiles)`);
console.log(`places within sight, with 3b sites: ${seenPlaces.size + seenSites.size} (${per(seenPlaces.size + seenSites.size)} per 1,000 tiles; ${seenSites.size} sites)`);
console.log(`old invisible encounters: expected ${per(expected)} per 1,000 tiles, sampled ${sampled} (${per(sampled)} per 1,000)`);
