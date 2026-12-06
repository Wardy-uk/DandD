// The connectivity proof: the reason v2 exists (a v1 player got trapped).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { components, generateChunk, proveChunk } from './generate.ts';
import { regionPlan } from './regions.ts';
import { rng } from './noise.ts';
import { CHUNK, CHUNK_AREA, T, isWalkable, regionOfChunk } from './tiles.ts';
import { propertyRuns, stitch } from './test-world.ts';

const RUNS = propertyRuns(300);

describe('per-chunk proof (property test)', () => {
  test(`${RUNS} random chunks, |c| up to 10,000: one walkable component holding all gates and entrances`, () => {
    const rand = rng(Number(process.env.QUEST_PROPERTY_SEED ?? 20261206));
    let entrances = 0;
    let carved = 0;
    let far = 0;
    const started = performance.now();
    for (let n = 0; n < RUNS; n++) {
      const seed = Math.floor(rand() * 2 ** 31);
      const span = n % 3 === 0 ? 10000 : n % 3 === 1 ? 300 : 12;
      const cx = Math.floor(rand() * (2 * span + 1)) - span;
      const cy = Math.floor(rand() * (2 * span + 1)) - span;
      if (Math.max(Math.abs(cx), Math.abs(cy)) > 5000) far++;
      const c = generateChunk(seed, cx, cy);

      // Re-check independently of proveChunk: flood fill from the north gate.
      const seen = new Uint8Array(CHUNK_AREA);
      const stack = [c.gates.n];
      seen[c.gates.n] = 1;
      while (stack.length) {
        const i = stack.pop() as number;
        const x = i % CHUNK;
        const y = (i - x) / CHUNK;
        for (const j of [x > 0 ? i - 1 : -1, x < CHUNK - 1 ? i + 1 : -1, y > 0 ? i - CHUNK : -1, y < CHUNK - 1 ? i + CHUNK : -1]) {
          if (j >= 0 && !seen[j] && isWalkable(c.terrain[j])) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
      for (let i = 0; i < CHUNK_AREA; i++) {
        if (isWalkable(c.terrain[i])) assert.equal(seen[i], 1, `seed ${seed} chunk ${cx},${cy}: walkable tile ${i} cut off`);
      }
      for (const g of [c.gates.e, c.gates.s, c.gates.w]) assert.equal(seen[g], 1, `seed ${seed} chunk ${cx},${cy}: gate unreachable`);
      // The gates are on the right edges.
      assert.equal(Math.floor(c.gates.n / CHUNK), 0);
      assert.equal(Math.floor(c.gates.s / CHUNK), CHUNK - 1);
      assert.equal(c.gates.w % CHUNK, 0);
      assert.equal(c.gates.e % CHUNK, CHUNK - 1);
      // Every place entrance in the chunk is reachable.
      const plan = regionPlan(seed, regionOfChunk(cx), regionOfChunk(cy));
      for (const p of plan.places) {
        if (Math.floor(p.x / CHUNK) !== cx || Math.floor(p.y / CHUNK) !== cy) continue;
        entrances++;
        assert.equal(seen[(p.y - cy * CHUNK) * CHUNK + (p.x - cx * CHUNK)], 1, `entrance of ${p.id} unreachable`);
      }
      carved += c.carved;
    }
    const ms = performance.now() - started;
    console.log(`[connectivity] ${RUNS} chunks (${far} beyond |c| 5000), ${entrances} entrances, ${carved} tiles carved, ${(ms / RUNS).toFixed(2)} ms/chunk incl. checks`);
    assert.ok(far > 0 || RUNS < 3);
  });

  test('the proof refuses a split chunk, a blocked gate and a sealed entrance (negative controls)', () => {
    const c = generateChunk(4242, 0, 0);
    assert.deepEqual(proveChunk(c.terrain, c.gates, []), { ok: true });

    const split = c.terrain.slice();
    for (let y = 0; y < CHUNK; y++) split[y * CHUNK + 15] = T.WALL; // a wall from top to bottom
    assert.equal(proveChunk(split, c.gates, []).ok, false);

    const blocked = c.terrain.slice();
    blocked[c.gates.e] = T.ROCK;
    assert.equal(proveChunk(blocked, c.gates, []).ok, false);

    const sealed = c.terrain.slice();
    const e = 10 * CHUNK + 10;
    sealed[e] = T.GRASS;
    for (const j of [e - 1, e + 1, e - CHUNK, e + CHUNK]) sealed[j] = T.WALL;
    assert.equal(proveChunk(sealed, c.gates, [e]).ok, false);
  });
});

describe('across chunk seams', () => {
  test('a block of freshly generated chunks is one connected walkable area', () => {
    const rand = rng(99);
    const blocks = Math.max(4, Math.floor(RUNS / 40));
    let tiles = 0;
    for (let b = 0; b < blocks; b++) {
      const seed = Math.floor(rand() * 2 ** 31);
      const ox = Math.floor(rand() * 20000) - 10000;
      const oy = Math.floor(rand() * 20000) - 10000;
      const n = 5;
      const block = Array.from({ length: n }, (_, by) => Array.from({ length: n }, (_, bx) => generateChunk(seed, ox + bx, oy + by)));
      const { terrain, size } = stitch(block);
      const { count } = components(terrain, size);
      assert.equal(count, 1, `seed ${seed} block at ${ox},${oy} has ${count} separate areas`);
      tiles += terrain.filter((t) => isWalkable(t)).length;
    }
    assert.ok(tiles > 0);
  });

  test('positive control: stitching two chunks with their facing gates blocked splits them', () => {
    const a = generateChunk(5, 0, 0);
    const b = generateChunk(5, 1, 0);
    const c = generateChunk(5, 0, 1);
    const d = generateChunk(5, 1, 1);
    const whole = stitch([[a, b], [c, d]]);
    assert.equal(components(whole.terrain, whole.size).count, 1);
    // Wall off everything along the seam between the left and right columns.
    const cut = whole.terrain.slice();
    for (let y = 0; y < whole.size; y++) cut[y * whole.size + CHUNK] = T.WALL;
    assert.ok(components(cut, whole.size).count >= 2);
  });
});
