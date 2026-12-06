import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { FORD_LINE, components, generateChunk, rasterise } from './generate.ts';
import { regionDanger, regionPlan, regionRoads, regionTheme } from './regions.ts';
import { CHUNK, F, REGION_TILES, T, chunkOf, isWalkable, localOf, regionOfChunk, regionOfTile, regionStart } from './tiles.ts';
import { stitch } from './test-world.ts';

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

describe('determinism', () => {
  test('the same (seed, cx, cy) gives byte-identical chunks, whatever was generated in between', () => {
    const a = generateChunk(101, 3, -7);
    for (let i = 0; i < 6; i++) generateChunk(101, 40 + i, 9 - i); // disturb caches
    generateChunk(202, 3, -7);
    const b = generateChunk(101, 3, -7);
    assert.ok(same(a.terrain, b.terrain));
    assert.ok(same(a.feature, b.feature));
    assert.ok(same(a.height, b.height));
    assert.deepEqual(a.gates, b.gates);
  });

  test('a different seed or a different chunk gives a different chunk (positive control)', () => {
    const a = generateChunk(101, 3, -7);
    assert.ok(!same(a.terrain, generateChunk(102, 3, -7).terrain) || !same(a.height, generateChunk(102, 3, -7).height));
    assert.ok(!same(a.height, generateChunk(101, 4, -7).height));
  });

  test('overlapping areas agree tile for tile (no seams from where you start drawing)', () => {
    for (const seed of [7, 8, 9]) {
      const big = rasterise(seed, -40, -40, 120, 120);
      const small = rasterise(seed, 17, -3, 37, 41);
      let compared = 0;
      for (let j = 0; j < small.h; j++) {
        for (let i = 0; i < small.w; i++) {
          const bi = (small.y0 + j - big.y0) * big.w + (small.x0 + i - big.x0);
          assert.equal(small.terrain[j * small.w + i], big.terrain[bi]);
          assert.equal(small.feature[j * small.w + i], big.feature[bi]);
          compared++;
        }
      }
      assert.equal(compared, 37 * 41);
    }
  });

  test('a generated chunk differs from the seamless pre-carve map only where it carved', () => {
    let carvedSeen = 0;
    for (let k = 0; k < 40; k++) {
      const cx = (k % 8) - 4;
      const cy = Math.floor(k / 8) - 2;
      const c = generateChunk(31337, cx, cy);
      const pre = rasterise(31337, cx * CHUNK, cy * CHUNK, CHUNK, CHUNK);
      let diff = 0;
      for (let i = 0; i < CHUNK * CHUNK; i++) {
        if (c.terrain[i] !== pre.terrain[i]) {
          diff++;
          assert.ok(!isWalkable(pre.terrain[i]) && isWalkable(c.terrain[i]), 'carving only ever opens tiles');
        }
      }
      assert.equal(diff, c.carved);
      carvedSeen += c.carved;
    }
    assert.ok(carvedSeen >= 0);
  });
});

describe('regions and places', () => {
  test('the origin region is a meadow of danger 1 with the start settlement on tile (0, 0)', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const plan = regionPlan(seed, 0, 0);
      assert.equal(plan.theme, 'meadow');
      assert.equal(plan.danger, 1);
      const start = plan.places.find((p) => p.start);
      assert.ok(start);
      assert.equal(start.kind, 'settlement');
      assert.deepEqual([start.x, start.y], [0, 0]);
      const c = generateChunk(seed, 0, 0);
      assert.equal(c.feature[0], F.SETTLEMENT);
      assert.equal(c.terrain[0], T.FLOOR);
    }
  });

  test('danger rises with distance and themes vary away from the origin', () => {
    assert.equal(regionDanger(0, 0), 1);
    assert.ok(regionDanger(3, 0) > regionDanger(1, 0));
    assert.ok(regionDanger(20, 20) <= 10);
    const themes = new Set<string>();
    for (let i = 1; i < 60; i++) themes.add(regionTheme(5, i, -i));
    assert.ok(themes.size >= 4);
  });

  test('every region has 1 to 2 settlements, 2 to 4 dungeons or ruins and 2 to 3 landmarks, named by template', () => {
    for (let i = 0; i < 60; i++) {
      const rx = (i % 11) - 5;
      const ry = Math.floor(i / 11) - 3;
      const plan = regionPlan(77, rx, ry);
      const count = (k: string[]) => plan.places.filter((p) => k.includes(p.kind)).length;
      assert.ok(count(['settlement']) >= 1 && count(['settlement']) <= 2, `settlements in ${rx},${ry}`);
      assert.ok(count(['dungeon', 'ruin']) >= 2 && count(['dungeon', 'ruin']) <= 4, `dungeons in ${rx},${ry}`);
      assert.ok(count(['landmark']) >= 2 && count(['landmark']) <= 3, `landmarks in ${rx},${ry}`);
      for (const p of plan.places) {
        assert.equal(regionOfTile(p.x), rx);
        assert.equal(regionOfTile(p.y), ry);
        assert.ok(p.name.length > 2);
      }
      assert.ok(plan.name.length > 2);
    }
    assert.equal(regionOfChunk(-4), 0);
    assert.equal(regionOfChunk(4), 1);
    assert.equal(regionStart(0), -REGION_TILES / 2);
  });

  test('roads link settlements: walking road, bridge and paving tiles alone gets from one to the other', () => {
    let checked = 0;
    for (const seed of [11, 12, 13]) {
      for (const [rx, ry] of [[0, 0], [1, 0], [0, 1], [-1, -1]]) {
        for (const road of regionRoads(seed, rx, ry)) {
          const [ax, ay] = road.tiles[0];
          const [bx, by] = road.tiles[road.tiles.length - 1];
          for (let i = 1; i < road.tiles.length; i++) {
            const [x0, y0] = road.tiles[i - 1];
            const [x1, y1] = road.tiles[i];
            assert.equal(Math.abs(x1 - x0) + Math.abs(y1 - y0), 1, 'road paths are 4-connected');
          }
          const pad = 20;
          const x0 = Math.min(ax, bx) - 40 - pad;
          const y0 = Math.min(ay, by) - 40 - pad;
          const w = Math.abs(bx - ax) + 80 + 2 * pad;
          const h = Math.abs(by - ay) + 80 + 2 * pad;
          const area = rasterise(seed, x0, y0, w, h);
          const ok = (t: number) => t === T.ROAD || t === T.BRIDGE || t === T.FLOOR;
          const seen = new Uint8Array(w * h);
          const stack = [(ay - y0) * w + (ax - x0)];
          assert.ok(ok(area.terrain[stack[0]]), 'the road starts on road');
          seen[stack[0]] = 1;
          while (stack.length) {
            const i = stack.pop() as number;
            const x = i % w;
            const y = (i - x) / w;
            for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
              if (j >= 0 && !seen[j] && ok(area.terrain[j])) {
                seen[j] = 1;
                stack.push(j);
              }
            }
          }
          assert.equal(seen[(by - y0) * w + (bx - x0)], 1, `road ${road.id} (seed ${seed}) is continuous`);
          checked++;
        }
      }
    }
    assert.ok(checked >= 20, `checked ${checked} roads`);
  });
});

describe('rivers', () => {
  test('fords or bridges cross every river at least every two chunks of its course', () => {
    let riverTiles = 0;
    let fords = 0;
    for (const seed of [21, 22, 23, 24]) {
      const n = 10;
      const block = Array.from({ length: n }, (_, by) => Array.from({ length: n }, (_, bx) => generateChunk(seed, bx - 5, by - 5)));
      for (const row of block) for (const c of row) for (const t of c.terrain) {
        if (t === T.RIVER) riverTiles++;
        if (t === T.FORD) fords++;
      }
      // Components of uncrossed river: each must fit in one 31 x 31 box between ford lines.
      const { terrain, size } = stitch(block);
      const onlyRiver = terrain.map((t) => (t === T.RIVER ? T.GRASS : T.ROCK));
      const { labels, count } = components(onlyRiver, size);
      const minX = new Int32Array(count + 1).fill(1e9);
      const maxX = new Int32Array(count + 1).fill(-1e9);
      const minY = new Int32Array(count + 1).fill(1e9);
      const maxY = new Int32Array(count + 1).fill(-1e9);
      for (let i = 0; i < labels.length; i++) {
        const l = labels[i];
        if (!l) continue;
        const x = i % size;
        const y = (i - x) / size;
        minX[l] = Math.min(minX[l], x);
        maxX[l] = Math.max(maxX[l], x);
        minY[l] = Math.min(minY[l], y);
        maxY[l] = Math.max(maxY[l], y);
      }
      for (let l = 1; l <= count; l++) {
        assert.ok(maxX[l] - minX[l] < CHUNK - 1 && maxY[l] - minY[l] < CHUNK - 1, `an uncrossed river run spans ${maxX[l] - minX[l] + 1} x ${maxY[l] - minY[l] + 1}`);
        // ... and never touches a ford line.
        for (const x of [minX[l], maxX[l]]) assert.notEqual(localOf(x + (-5) * CHUNK), FORD_LINE);
      }
    }
    assert.ok(riverTiles > 500, `rivers exist (${riverTiles} tiles)`);
    assert.ok(fords > 20, `fords exist (${fords} tiles)`);
    assert.equal(chunkOf(-1), -1);
  });
});
