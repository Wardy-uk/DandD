import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { findPath } from '../world/pathfind.ts';
import { CHUNK, GEN_RING, T, VISION, chunkOf, isWalkable } from '../world/tiles.ts';
import { Game, MAX_ADVENTURERS, TRAVEL_SPEED, WALK_SPEED, validAdventurerName } from './game.ts';
import type { GameEvent } from './game.ts';
import { makeEnv } from './test-helpers.ts';

const SEED = 424242;

function addPlayer(env: ReturnType<typeof makeEnv>, username: string): number {
  const r = env.ctx.db
    .prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)')
    .run(username, 'x', env.clock().toISOString());
  return Number(r.lastInsertRowid);
}

/** Every generated chunk must be within the ring of some point an adventurer has stood on. */
function assertRingOnly(game: Game, visited: Array<[number, number]>): void {
  for (const [cx, cy] of game.generatedChunks()) {
    const near = visited.some(([x, y]) => Math.max(Math.abs(chunkOf(x) - cx), Math.abs(chunkOf(y) - cy)) <= GEN_RING);
    assert.ok(near, `chunk ${cx},${cy} was generated with nobody near it`);
  }
}

/** A walkable tile at Chebyshev distance d from (x, y), in a generated chunk. */
function walkableNear(game: Game, x: number, y: number, d: number): [number, number] {
  for (let r = d; r < d + 20; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (isWalkable(game.terrainAt(x + dx, y + dy)) && findPath(game.terrainAt, x, y, x + dx, y + dy, { maxNodes: 40000 }) !== null) return [x + dx, y + dy];
      }
    }
  }
  throw new Error('no walkable tile');
}

describe('the world row', () => {
  test('a seed is chosen once and never regenerated', () => {
    const env = makeEnv();
    try {
      const a = new Game(env.ctx);
      assert.ok(Number.isInteger(a.seed) && a.seed > 0);
      const b = new Game(env.ctx, { seed: 1 });
      assert.equal(b.seed, a.seed, 'a second boot keeps the first seed even if offered another');
      const rows = env.ctx.db.prepare('SELECT COUNT(*) AS n FROM world').get() as { n: number };
      assert.equal(rows.n, 1);
    } finally {
      env.cleanup();
    }
  });
});

describe('adventurers, generation and movement (pinned clock)', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const { ctx, clock } = env;
  const game = new Game(ctx, { seed: SEED });
  const events: GameEvent[] = [];
  game.onEvent((e) => events.push(e));
  const wren = addPlayer(env, 'Wren');
  const kes = addPlayer(env, 'Kestrel');
  const visited: Array<[number, number]> = [[0, 0]];

  test('nothing is generated before anyone exists', () => {
    assert.equal(game.generatedChunks().length, 0);
    assert.equal(game.chunkPayload(0, 0), null);
  });

  test('names: 2 to 24 letters, spaces, apostrophes and hyphens; junk is refused, never trimmed', () => {
    for (const ok of ['Wren', "O'Hara", 'Anne-Marie', 'Ly', 'Émile Zola', 'a'.repeat(24)]) assert.equal(validAdventurerName(ok), true, ok);
    for (const bad of ['W', 'a'.repeat(25), ' Wren', 'Wren ', 'Wren2', 'R2-D2', '<b>', '--', "''", '', 12, null, undefined, ['Wren']]) {
      assert.equal(validAdventurerName(bad), false, String(bad));
    }
  });

  test('a new adventurer starts at the start settlement and the 5 x 5 ring around it is generated', () => {
    const r = game.createAdventurer(wren, 'Wren', 'Ada');
    assert.ok(r.ok);
    assert.deepEqual([r.adventurer.x, r.adventurer.y], [0, 0]);
    assert.equal(game.generatedChunks().length, (2 * GEN_RING + 1) ** 2);
    for (let cy = -GEN_RING; cy <= GEN_RING; cy++) for (let cx = -GEN_RING; cx <= GEN_RING; cx++) assert.ok(game.isGenerated(cx, cy));
    assert.equal(game.isGenerated(GEN_RING + 1, 0), false);
    assert.equal(game.chunkPayload(GEN_RING + 1, 0), null, 'a read never generates');
    assert.equal(game.isGenerated(GEN_RING + 1, 0), false);
    const start = game.discoveredPlaces().find((p) => p.start);
    assert.ok(start, 'the start settlement is discovered by the first arrival');
  });

  test('up to three adventurers per player; the fourth is refused; other players are unaffected', () => {
    assert.ok(game.createAdventurer(wren, 'Wren', 'Bryn').ok);
    assert.ok(game.createAdventurer(wren, 'Wren', 'Cole').ok);
    assert.deepEqual(game.createAdventurer(wren, 'Wren', 'Dara'), { ok: false, error: 'limit_reached' });
    assert.equal(game.adventurersOf(wren).length, MAX_ADVENTURERS);
    assert.ok(game.createAdventurer(kes, 'Kestrel', 'Kes').ok);
  });

  test('exploration: tiles within vision are explored for everyone and seen by that adventurer only', () => {
    const ada = game.adventurersOf(wren)[0];
    const kesAdv = game.adventurersOf(kes)[0];
    assert.equal(game.isExplored(VISION, 0), true);
    assert.equal(game.isExplored(VISION + 3, 0), false);
    assert.equal(game.hasSeen(ada.id, 3, 3), true);
    // A tile outside everyone's sight: not seen by either.
    assert.equal(game.hasSeen(kesAdv.id, VISION + 5, 0), false);
    assert.equal(game.hasSeen(ada.id, VISION + 5, 0), false);
  });

  test('movement is server paced: 4 tiles a second, one tile per step, only onto walkable ground', () => {
    const ada = game.adventurersOf(wren)[0];
    game.attach(ada.id, 1);
    const [tx, ty] = walkableNear(game, 0, 0, 30);
    const r = game.requestMove(ada.id, tx, ty);
    assert.ok(r.ok, JSON.stringify(r));
    const total = r.path.length;
    assert.ok(total >= 30);
    clock.advance(1000);
    game.tick();
    let a = game.adventurer(ada.id);
    assert.ok(a);
    const taken = Math.max(Math.abs(a.x), Math.abs(a.y));
    assert.ok(taken <= WALK_SPEED, `moved ${taken} tiles in a second`);
    assert.deepEqual([a.x, a.y], r.path[WALK_SPEED - 1]);
    // Ticking again at the same instant moves nothing.
    game.tick();
    assert.deepEqual([game.adventurer(ada.id)?.x, game.adventurer(ada.id)?.y], r.path[WALK_SPEED - 1]);
    // Walk the rest, one tick per quarter second, checking every position.
    let prev: [number, number] = [a.x, a.y];
    for (let i = 0; i < total * 2 && a.moving; i++) {
      clock.advance(250);
      game.tick();
      a = game.adventurer(ada.id) as NonNullable<typeof a>;
      assert.ok(Math.max(Math.abs(a.x - prev[0]), Math.abs(a.y - prev[1])) <= 1);
      assert.ok(isWalkable(game.terrainAt(a.x, a.y)));
      prev = [a.x, a.y];
      visited.push(prev);
    }
    assert.deepEqual([a.x, a.y], [tx, ty]);
    assert.equal(a.moving, false);
  });

  test('targets that are ungenerated, unwalkable or junk are refused and nothing moves', () => {
    const ada = game.adventurersOf(wren)[0];
    const before = game.adventurer(ada.id);
    assert.deepEqual(game.requestMove(ada.id, (GEN_RING + 8) * CHUNK, 0), { ok: false, error: 'not_generated' });
    let rock: [number, number] | null = null;
    for (let y = -60; y < 60 && !rock; y++) for (let x = -60; x < 60 && !rock; x++) if (game.terrainAt(x, y) !== T.VOID && !isWalkable(game.terrainAt(x, y))) rock = [x, y];
    assert.ok(rock);
    assert.deepEqual(game.requestMove(ada.id, rock[0], rock[1]), { ok: false, error: 'blocked' });
    assert.deepEqual(game.requestMove(ada.id, 1.5, 0), { ok: false, error: 'invalid_target' });
    assert.deepEqual(game.requestMove(ada.id, 2 ** 30, 0), { ok: false, error: 'invalid_target' });
    clock.advance(5000);
    game.tick();
    const after_ = game.adventurer(ada.id);
    assert.deepEqual([after_?.x, after_?.y], [before?.x, before?.y]);
  });

  test('a new target replaces the path, and spamming targets never speeds you up', () => {
    const ada = game.adventurersOf(wren)[0];
    const start = game.adventurer(ada.id) as NonNullable<ReturnType<Game['adventurer']>>;
    const far = walkableNear(game, start.x, start.y, 25);
    assert.ok(game.requestMove(ada.id, far[0], far[1]).ok);
    let steps = 0;
    let last: [number, number] = [start.x, start.y];
    // Re-target every 100 ms for 3 seconds: at most 12 steps can happen.
    for (let i = 0; i < 30; i++) {
      clock.advance(100);
      const tgt = walkableNear(game, last[0], last[1], 20);
      assert.ok(game.requestMove(ada.id, tgt[0], tgt[1]).ok);
      game.tick();
      const a = game.adventurer(ada.id) as NonNullable<ReturnType<Game['adventurer']>>;
      steps += Math.max(Math.abs(a.x - last[0]), Math.abs(a.y - last[1]));
      last = [a.x, a.y];
      visited.push(last);
    }
    assert.ok(steps <= 3 * WALK_SPEED, `${steps} steps in 3 seconds`);
    assert.ok(steps >= 3 * WALK_SPEED - 2, `kept walking (${steps} steps)`);
    // The last path is the one being followed.
    const lastTarget = walkableNear(game, last[0], last[1], 6);
    const r = game.requestMove(ada.id, lastTarget[0], lastTarget[1]);
    assert.ok(r.ok);
    clock.advance(10_000);
    game.tick();
    const a = game.adventurer(ada.id);
    assert.deepEqual([a?.x, a?.y], lastTarget);
    visited.push(lastTarget);
  });

  test('walking out of the ring generates chunks ahead, and only ever near an adventurer', () => {
    const ada = game.adventurersOf(wren)[0];
    let a = game.adventurer(ada.id) as NonNullable<ReturnType<Game['adventurer']>>;
    const before = game.generatedChunks().length;
    for (let leg = 0; leg < 4; leg++) {
      const [tx, ty] = walkableNear(game, a.x + 40, a.y, 0);
      const r = game.requestMove(ada.id, tx, ty);
      assert.ok(r.ok, JSON.stringify(r));
      for (let i = 0; i < 200 && game.adventurer(ada.id)?.moving; i++) {
        clock.advance(250);
        game.tick();
        a = game.adventurer(ada.id) as NonNullable<typeof a>;
        visited.push([a.x, a.y]);
      }
    }
    assert.ok(a.x > 100, `walked east to ${a.x}`);
    assert.ok(game.generatedChunks().length > before);
    for (const p of game.adventurers()) visited.push([p.x, p.y]);
    assertRingOnly(game, visited);
    assert.equal(game.isGenerated(chunkOf(a.x) + GEN_RING + 1, chunkOf(a.y)), false);
    assert.ok(game.isGenerated(chunkOf(a.x) + GEN_RING, chunkOf(a.y)));
  });

  test('travel to: only discovered places, along known ground, at 4x walking pace', () => {
    const ada = game.adventurersOf(wren)[0];
    const start = game.discoveredPlaces().find((p) => p.start);
    assert.ok(start);
    assert.deepEqual(game.requestTravel(ada.id, 'nowhere'), { ok: false, error: 'unknown_place' });
    // An undiscovered place in a generated region is refused too.
    const hidden = (ctx.db.prepare('SELECT id FROM places WHERE discovered_at IS NULL LIMIT 1').get() as { id: string } | undefined)?.id;
    assert.ok(hidden);
    assert.deepEqual(game.requestTravel(ada.id, hidden), { ok: false, error: 'unknown_place' });
    const r = game.requestTravel(ada.id, start.id);
    assert.ok(r.ok, JSON.stringify(r));
    const from = game.adventurer(ada.id) as NonNullable<ReturnType<Game['adventurer']>>;
    clock.advance(1000);
    game.tick();
    const a = game.adventurer(ada.id) as NonNullable<typeof from>;
    assert.deepEqual([a.x, a.y], r.path[Math.min(TRAVEL_SPEED, r.path.length) - 1]);
    for (let i = 0; i < 2000 && game.adventurer(ada.id)?.moving; i++) {
      clock.advance(250);
      game.tick();
    }
    const end = game.adventurer(ada.id);
    assert.deepEqual([end?.x, end?.y], [start.x, start.y]);
  });

  test('a trail is kept (downsampled) for the chart', () => {
    const ada = game.adventurersOf(wren)[0];
    const trail = game.trails().find((t) => t.id === ada.id);
    assert.ok(trail && trail.points.length >= 5);
    for (let i = 1; i < trail.points.length; i++) {
      assert.notDeepEqual(trail.points[i], trail.points[i - 1]);
    }
  });

  test('state survives a restart: positions, exploration and the generated set', () => {
    const again = new Game(ctx);
    assert.equal(again.seed, SEED);
    assert.equal(again.generatedChunks().length, game.generatedChunks().length);
    const ada = game.adventurersOf(wren)[0];
    assert.deepEqual([again.adventurer(ada.id)?.x, again.adventurer(ada.id)?.y], [ada.x, ada.y]);
    assert.equal(again.isExplored(0, 0), true);
    assert.equal(again.isExplored(VISION + 3, -(VISION + 3)), game.isExplored(VISION + 3, -(VISION + 3)));
  });

  test('events: positions go to everyone, paths only to the owner', () => {
    const paths = events.filter((e) => e.to === 'player' && e.msg.t === 'path');
    assert.ok(paths.length > 0);
    assert.ok(paths.every((e) => e.to === 'player' && e.playerId === wren));
    assert.ok(events.some((e) => e.to === 'all' && e.msg.t === 'pos'));
    assert.ok(events.some((e) => e.to === 'all' && e.msg.t === 'chunk'));
    assert.ok(events.some((e) => e.to === 'all' && e.msg.t === 'explored'));
  });
});
