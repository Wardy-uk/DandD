// Where settlement folk stand: on walkable tiles of the settlement itself,
// in sight from the square, one per tile, with unique given names. Over many
// seeds and settlements. Pure (no DB): the world is generated in memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { regionPlan, SETTLEMENT_RADIUS } from '../world/regions.ts';
import { MemoryWorld, propertyRuns } from '../world/test-world.ts';
import { isWalkable } from '../world/tiles.ts';
import { FOLK_RADIUS, givenName, settlementFolk } from './npcs.ts';
import { Game } from './game.ts';
import { addPlayer, hero } from './phase2-helpers.ts';
import { makeEnv } from './test-helpers.ts';

test('settlement folk stand on walkable tiles inside the settlement, never stacked, with unique given names (many seeds)', () => {
  const seeds = propertyRuns(30);
  let checked = 0;
  for (let i = 0; i < seeds; i++) {
    const seed = 1000 + i * 7919;
    const world = new MemoryWorld(seed);
    for (const [rx, ry] of [[0, 0], [1, 0], [0, -1]]) {
      for (const p of regionPlan(seed, rx, ry).places.filter((x) => x.kind === 'settlement')) {
        world.ensureRing(p.x, p.y);
        const folk = settlementFolk(seed, p.id, p.x, p.y, world.terrainAt);
        assert.ok(folk.length >= 8 && folk.length <= 11);
        const tiles = new Set<string>();
        const names = new Set<string>();
        for (const f of folk) {
          const where = `seed ${seed} ${p.id} ${f.role} at ${f.x},${f.y}`;
          assert.ok(isWalkable(world.terrainAt(f.x, f.y)), `${where}: not walkable`);
          assert.ok(Math.hypot(f.x - p.x, f.y - p.y) <= Math.min(FOLK_RADIUS, SETTLEMENT_RADIUS), `${where}: outside the settlement`);
          assert.ok(!tiles.has(`${f.x},${f.y}`), `${where}: two on one tile`);
          tiles.add(`${f.x},${f.y}`);
          assert.ok(!names.has(givenName(f.name)), `seed ${seed} ${p.id}: two called ${givenName(f.name)}`);
          names.add(givenName(f.name));
        }
        // Deterministic: the same inputs give the same folk.
        assert.deepEqual(settlementFolk(seed, p.id, p.x, p.y, world.terrainAt), folk);
        checked++;
      }
    }
  }
  assert.ok(checked >= seeds * 2);
});

test('the start settlement is peopled as soon as it is seen, before any DM turn, and after a restart', () => {
  const env = makeEnv();
  try {
    const game = new Game(env.ctx, { seed: 77, rngSeed: 1 });
    hero(game, addPlayer(env, 'Wren'), 'Ada');
    const start = game.discoveredPlaces().find((p) => p.start);
    assert.ok(start);
    const n = Number((env.ctx.db.prepare('SELECT COUNT(*) AS n FROM npcs WHERE place_id = ?').get(start.id) as { n: number }).n);
    assert.ok(n >= 8, 'NPCs exist as soon as the settlement is discovered');
    // An old save with a discovered settlement and no NPCs: they appear at boot.
    env.ctx.db.exec('DELETE FROM npcs');
    const again = new Game(env.ctx, { seed: 77, rngSeed: 1 });
    assert.ok(again.npcs.publicAll().length >= 8);
  } finally {
    env.cleanup();
  }
});
