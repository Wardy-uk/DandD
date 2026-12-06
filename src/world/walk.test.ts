// "Walk forever": a bot leaves the start settlement in each of 8 directions
// and keeps going across freshly generated chunks, generating them lazily
// exactly as the server does (only within 2 chunks of where it stands).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPath } from './pathfind.ts';
import { CHUNK, chunkOf, isWalkable } from './tiles.ts';
import { MemoryWorld } from './test-world.ts';

const DISTANCE = Number(process.env.QUEST_WALK_TILES ?? 2000);
const SEEDS = (process.env.QUEST_WALK_SEEDS ?? '20261206').split(',').map(Number);
const DIRS: Array<[number, number, string]> = [
  [1, 0, 'east'], [1, 1, 'south-east'], [0, 1, 'south'], [-1, 1, 'south-west'],
  [-1, 0, 'west'], [-1, -1, 'north-west'], [0, -1, 'north'], [1, -1, 'north-east'],
];

function nearestWalkable(world: MemoryWorld, gx: number, gy: number, maxR: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let r = 0; r <= maxR && out.length < 6; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (isWalkable(world.terrainAt(gx + dx, gy + dy))) out.push([gx + dx, gy + dy]);
      }
    }
  }
  return out;
}

for (const seed of SEEDS) {
  test(`walk forever (seed ${seed}): ${DISTANCE} tiles in each of 8 directions without getting stuck`, () => {
    const results: string[] = [];
    const started = performance.now();
    for (const [dx, dy, name] of DIRS) {
      const world = new MemoryWorld(seed);
      let x = 0;
      let y = 0;
      world.ensureRing(x, y);
      const len = Math.hypot(dx, dy);
      const ux = dx / len;
      const uy = dy / len;
      const progress = () => x * ux + y * uy;
      let steps = 0;
      let legs = 0;
      while (progress() < DISTANCE) {
        legs++;
        assert.ok(legs < DISTANCE, `${name}: too many legs, the bot is going round in circles`);
        const gx = Math.round(x + ux * 40);
        const gy = Math.round(y + uy * 40);
        let path: Array<[number, number]> | null = null;
        for (const [tx, ty] of nearestWalkable(world, gx, gy, 24)) {
          path = findPath(world.terrainAt, x, y, tx, ty, { maxNodes: 80000 });
          if (path && path.length > 0) break;
        }
        assert.ok(path && path.length > 0, `${name}: stuck at ${x},${y} after ${steps} steps (seed ${seed})`);
        const before = progress();
        for (const [nx, ny] of path) {
          assert.ok(Math.max(Math.abs(nx - x), Math.abs(ny - y)) === 1, 'one tile per step');
          assert.ok(isWalkable(world.terrainAt(nx, ny)), 'never onto unwalkable ground');
          const changedChunk = chunkOf(nx) !== chunkOf(x) || chunkOf(ny) !== chunkOf(y);
          x = nx;
          y = ny;
          steps++;
          if (changedChunk) world.ensureRing(x, y);
        }
        assert.ok(progress() > before - 40, `${name}: went backwards`);
      }
      results.push(`${name} ${steps} steps, ${world.chunks.size} chunks`);
      // The world was only ever made within 2 chunks of the bot.
      for (const c of world.chunks.values()) assert.ok(Math.abs(c.cx * CHUNK) < DISTANCE + 4 * CHUNK + 100);
    }
    console.log(`[walk] seed ${seed}: ${results.join('; ')} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
  });
}
