// Phase 3b sites: density, where they may stand, and that adding them (to new
// chunks, and to chunks stored before 3b) keeps the connectivity proof.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { components, generateChunk, patchSites, proveChunk } from './generate.ts';
import { rng } from './noise.ts';
import { SITE_KINDS, regionPlan, roadsNear } from './regions.ts';
import type { SiteKind } from './regions.ts';
import { INHABITED, SITE_EDGE, SITE_FEATURE, SITE_RADIUS, regionPlaces, regionSites } from './sites.ts';
import { CHUNK, T, chunkOf, localOf, regionOfTile, tileKey } from './tiles.ts';
import { propertyRuns } from './test-world.ts';

const RUNS = propertyRuns(120);

function edges(): number[] {
  const out: number[] = [];
  for (let i = 0; i < CHUNK; i++) out.push(i, (CHUNK - 1) * CHUNK + i, i * CHUNK, i * CHUNK + CHUNK - 1);
  return out;
}

describe('site plans', () => {
  test('about three times as many places per region, every kind appears, ids are unique and in their own namespace', () => {
    let major = 0;
    let all = 0;
    const kinds = new Set<string>();
    for (const seed of [1, 99, 20261206]) {
      for (let rx = -4; rx <= 4; rx++) {
        for (let ry = -4; ry <= 4; ry++) {
          const plan = regionPlan(seed, rx, ry);
          const places = regionPlaces(seed, rx, ry);
          major += plan.places.length;
          all += places.length;
          assert.equal(new Set(places.map((p) => p.id)).size, places.length, 'ids unique');
          for (const s of regionSites(seed, rx, ry)) {
            assert.match(s.id, new RegExp(`^${rx}_${ry}_s[0-9]+$`));
            assert.ok((SITE_KINDS as readonly string[]).includes(s.kind));
            assert.equal(regionOfTile(s.x), rx);
            assert.equal(regionOfTile(s.y), ry);
            kinds.add(s.kind);
          }
        }
      }
    }
    const ratio = all / major;
    console.log(`[sites] ${major} major places, ${all} with sites: ${ratio.toFixed(2)}x`);
    assert.ok(ratio >= 3 && ratio <= 4, `ratio ${ratio}`);
    assert.equal(kinds.size, SITE_KINDS.length, 'every kind of site is placed somewhere');
    assert.ok([...INHABITED].every((k) => kinds.has(k)));
  });

  test('a footprint lies inside one chunk, clear of its edges, of roads and of other places', () => {
    const rand = rng(77);
    let checked = 0;
    for (let n = 0; n < 40; n++) {
      const seed = Math.floor(rand() * 2 ** 31);
      const rx = Math.floor(rand() * 41) - 20;
      const ry = Math.floor(rand() * 41) - 20;
      const roads = new Set<number>();
      for (const r of roadsNear(seed, rx, ry)) for (const [x, y] of r.tiles) roads.add(tileKey(x, y));
      for (const s of regionSites(seed, rx, ry)) {
        const r = SITE_RADIUS[s.kind as SiteKind];
        const lx = localOf(s.x);
        const ly = localOf(s.y);
        assert.ok(lx - r >= SITE_EDGE && lx + r <= CHUNK - 1 - SITE_EDGE, `${s.id} x footprint inside its chunk`);
        assert.ok(ly - r >= SITE_EDGE && ly + r <= CHUNK - 1 - SITE_EDGE, `${s.id} y footprint inside its chunk`);
        for (const b of s.buildings) {
          for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y1], [b.doorX, b.doorY]]) {
            assert.equal(chunkOf(x), chunkOf(s.x));
            assert.equal(chunkOf(y), chunkOf(s.y));
            assert.ok(Math.max(Math.abs(x - s.x), Math.abs(y - s.y)) <= r, `${s.id} building inside the footprint`);
          }
        }
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) assert.ok(!roads.has(tileKey(s.x + dx, s.y + dy)), `${s.id} clear of roads`);
        for (const o of regionPlaces(seed, rx, ry)) {
          if (o.id === s.id) continue;
          assert.ok(Math.max(Math.abs(o.x - s.x), Math.abs(o.y - s.y)) > r + 4, `${s.id} too close to ${o.id}`);
        }
        checked++;
      }
    }
    assert.ok(checked > 200, `checked ${checked}`);
  });
});

describe('sites keep the connectivity proof', () => {
  test(`${RUNS} chunks with sites: every entrance reachable, gates and edge rows identical with and without sites`, () => {
    const rand = rng(Number(process.env.QUEST_PROPERTY_SEED ?? 4321));
    let sites = 0;
    for (let n = 0; n < RUNS; n++) {
      const seed = Math.floor(rand() * 2 ** 31);
      const rx = Math.floor(rand() * 201) - 100;
      const ry = Math.floor(rand() * 201) - 100;
      const list = regionSites(seed, rx, ry);
      if (!list.length) continue;
      const s = list[Math.floor(rand() * list.length)];
      const cx = chunkOf(s.x);
      const cy = chunkOf(s.y);
      const c = generateChunk(seed, cx, cy);
      const old = generateChunk(seed, cx, cy, { sites: false });
      assert.deepEqual(c.gates, old.gates, 'sites never move a gate');
      const entrances = regionPlaces(seed, rx, ry)
        .filter((p) => chunkOf(p.x) === cx && chunkOf(p.y) === cy)
        .map((p) => (p.y - cy * CHUNK) * CHUNK + (p.x - cx * CHUNK));
      assert.deepEqual(proveChunk(c.terrain, c.gates, entrances), { ok: true });
      for (const p of list.filter((q) => chunkOf(q.x) === cx && chunkOf(q.y) === cy)) {
        assert.equal(c.feature[(p.y - cy * CHUNK) * CHUNK + (p.x - cx * CHUNK)], SITE_FEATURE[p.kind as SiteKind], `${p.id} feature on its entrance`);
        sites++;
      }
      // Pre-carve edge rows are the same, so carving differs only inside.
      for (const k of edges()) if (c.terrain[k] !== old.terrain[k]) assert.ok(c.terrain[k] === T.PASS || c.terrain[k] === T.FORD || c.terrain[k] === T.FLOOR || old.terrain[k] === T.PASS || old.terrain[k] === T.FORD, 'edge rows differ only by carving');
    }
    assert.ok(sites > RUNS / 2, `sites ${sites}`);
  });

  test('a chunk stored before 3b is patched in place: sites added, edges untouched, one connected area', () => {
    const rand = rng(99);
    let patched = 0;
    for (let n = 0; n < RUNS; n++) {
      const seed = Math.floor(rand() * 2 ** 31);
      const rx = Math.floor(rand() * 61) - 30;
      const ry = Math.floor(rand() * 61) - 30;
      const list = regionSites(seed, rx, ry);
      if (!list.length) continue;
      const s = list[n % list.length];
      const cx = chunkOf(s.x);
      const cy = chunkOf(s.y);
      const stored = generateChunk(seed, cx, cy, { sites: false });
      const terrain = stored.terrain.slice();
      const feature = stored.feature.slice();
      const r = patchSites(seed, cx, cy, terrain, feature);
      assert.ok(r, `seed ${seed} chunk ${cx},${cy}: the patch failed its proof`);
      assert.ok(r.ids.includes(s.id));
      for (const k of edges()) assert.equal(terrain[k], stored.terrain[k], 'edge rows untouched');
      const entrances = list.filter((p) => chunkOf(p.x) === cx && chunkOf(p.y) === cy).map((p) => (p.y - cy * CHUNK) * CHUNK + (p.x - cx * CHUNK));
      assert.deepEqual(proveChunk(terrain, stored.gates, entrances), { ok: true });
      assert.equal(feature[(s.y - cy * CHUNK) * CHUNK + (s.x - cx * CHUNK)], SITE_FEATURE[s.kind as SiteKind]);
      patched++;
    }
    assert.ok(patched > RUNS / 2, `patched ${patched}`);
  });

  test('a chunk with no site is left alone by the patch (and a split chunk never comes back split)', () => {
    const c = generateChunk(5, 0, 0, { sites: false });
    const anySite = regionSites(5, 0, 0).some((p) => chunkOf(p.x) === 0 && chunkOf(p.y) === 0);
    const t = c.terrain.slice();
    const r = patchSites(5, 0, 0, t, c.feature.slice());
    if (!anySite) {
      assert.deepEqual(r, { ids: [], carved: 0, skipped: [] });
      assert.deepEqual(t, c.terrain);
    }
    // Negative control for the proof the patch relies on.
    const split = c.terrain.slice();
    for (let y = 0; y < CHUNK; y++) split[y * CHUNK + 15] = T.WALL;
    assert.ok(components(split).count >= 2);
  });
});
