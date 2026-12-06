import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DUNGEON_SIZE, DungeonProofError, floodFrom, generateDungeon, proveDungeon } from './dungeon.ts';
import { F, T, isWalkable } from './tiles.ts';
import { propertyRuns } from './test-world.ts';

test('the same seed and place give the same dungeon; another place gives another', () => {
  const a = generateDungeon(7, '0_0_3', 2);
  const b = generateDungeon(7, '0_0_3', 2);
  assert.deepEqual(Buffer.from(a.terrain), Buffer.from(b.terrain));
  assert.deepEqual(a.groups, b.groups);
  const c = generateDungeon(7, '0_0_4', 2);
  assert.notDeepEqual(Buffer.from(a.terrain), Buffer.from(c.terrain));
});

test(`connectivity proof over many seeds (${propertyRuns(600)} dungeons)`, () => {
  const runs = propertyRuns(600);
  let rooms = 0;
  for (let i = 0; i < runs; i++) {
    const seed = 1 + i * 2654435761;
    const p = generateDungeon(seed >>> 0, `${i % 7}_${i % 5}_${i % 4}`, 1 + (i % 11));
    assert.deepEqual(proveDungeon(p), { ok: true }, `seed ${seed}`);
    rooms += p.rooms.length;
    // Independently: the exit reaches every room, the boss, every group and chest.
    const reach = floodFrom(p.terrain, p.size, p.exit[0], p.exit[1]);
    for (const g of p.groups) assert.equal(reach[g.y * p.size + g.x], 1);
    for (const c of p.chests) assert.equal(reach[c.y * p.size + c.x], 1);
    assert.equal(p.feature[p.exit[1] * p.size + p.exit[0]], F.DUNGEON, 'the way out is marked');
    assert.ok(isWalkable(p.terrain[p.entry[1] * p.size + p.entry[0]]));
    assert.ok(p.groups.some((g) => g.boss && g.room === p.bossRoom));
    assert.notEqual(p.bossRoom, 0);
    // Uses only the shared tile types, and stays inside its own plane.
    for (const t of p.terrain) assert.ok(t === T.WALL || t === T.FLOOR);
    assert.equal(p.terrain.length, DUNGEON_SIZE * DUNGEON_SIZE);
  }
  assert.ok(rooms / runs >= 6, `about ${(rooms / runs).toFixed(1)} rooms each`);
});

test('the proof catches a cut-off room (negative control)', () => {
  const p = generateDungeon(11, '1_1_1', 3);
  // Wall in the boss room completely.
  const r = p.rooms[p.bossRoom];
  for (let y = r.y0 - 1; y <= r.y1 + 1; y++) for (let x = r.x0 - 1; x <= r.x1 + 1; x++) if (x === r.x0 - 1 || x === r.x1 + 1 || y === r.y0 - 1 || y === r.y1 + 1) p.terrain[y * p.size + x] = T.WALL;
  const proof = proveDungeon(p);
  assert.equal(proof.ok, false);
  assert.ok(DungeonProofError.prototype instanceof Error);
});
