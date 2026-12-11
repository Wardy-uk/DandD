// Gathering is real (11 Dec 2026): "pick up any wood laying around" was
// narrated and nothing happened. The ground decides what can be found, the
// engine rolls, the forge's stacks take it, a few searches a day, never in a
// fight or a settlement, and the button's route and the DM's tool both use it.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeTransport } from '../ai/fake.ts';
import type { AiParams } from '../ai/client.ts';
import { gatherSpot } from '../rules/gather.ts';
import type { GatherMaterial } from '../rules/gather.ts';
import { GATHER_MS, GATHER_PER_DAY, GATHER_PER_REGION_DAY, GATHER_YIELD } from '../rules/tuning.ts';
import { isWalkable } from '../world/tiles.ts';
import { createSession } from './auth.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { createPublicApp } from './routes-public.ts';
import { addPlayer, hero, teleport } from './phase2-helpers.ts';
import { call, listen, makeEnv } from './test-helpers.ts';
import type { TestEnv } from './test-helpers.ts';

const HIGH = { next: () => 0.999, state: () => 1 }; // every d20 is a 20
const LOW = { next: () => 0, state: () => 1 }; // every d20 is a 1

function setup(script: Parameters<typeof fakeTransport>[0] = [], withAi = false) {
  const env = makeEnv();
  const fake = fakeTransport(script);
  const game = new Game(env.ctx, { seed: 424242, rngSeed: 81, aiTransport: withAi ? fake : null, openingScenes: false });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  return { env, game, fake, pid, a };
}

/** A walkable tile out of town (and away from ruins) whose ground gives `want` (null: gives nothing). */
function findTile(game: Game, want: GatherMaterial | null, avoid: Array<[number, number]> = []): [number, number] {
  for (let r = 20; r < 75; r++) {
    for (let i = -r; i <= r; i++) {
      for (const [x, y] of [[i, -r], [i, r], [-r, i], [r, i]] as Array<[number, number]>) {
        if (!isWalkable(game.terrainAt(x, y)) || game.settlementAt({ x, y, plane: 'world' }) || game.placeNear({ x, y, plane: 'world' })) continue;
        if (avoid.some(([ax, ay]) => ax === x && ay === y)) continue;
        const spot = gatherSpot(game.terrainAt, x, y, false);
        if ((spot?.material ?? null) === want) return [x, y];
      }
    }
  }
  throw new Error(`no tile for ${want}`);
}

/** Two tiles in different regions that both give wood (region size 256 tiles, so far enough apart). */
function woodIn(game: Game, a: Adv, cx: number, cy: number): [number, number] {
  teleport(game, a, cx, cy);
  for (let r = 0; r < 60; r++) {
    for (let i = -r; i <= r; i++) {
      for (const [x, y] of [[cx + i, cy - r], [cx + i, cy + r], [cx - r, cy + i], [cx + r, cy + i]] as Array<[number, number]>) {
        if (!isWalkable(game.terrainAt(x, y)) || game.settlementAt({ x, y, plane: 'world' }) || game.placeNear({ x, y, plane: 'world' })) continue;
        if (gatherSpot(game.terrainAt, x, y, false)?.material === 'wood') return [x, y];
      }
    }
  }
  throw new Error('no wood there');
}

function carried(game: Game, a: Adv, m: string): number {
  return (game.forge.totals(a.char as NonNullable<Adv['char']>) as Record<string, number>)[m] ?? 0;
}

function cleanup(env: TestEnv): void {
  env.cleanup();
}

describe('gathering on the live world', () => {
  test('a passed search adds the material to the pack, unbanked, through the forge stacks; a failed one adds nothing', () => {
    const t = setup();
    try {
      const [x, y] = findTile(t.game, 'wood');
      teleport(t.game, t.a, x, y);
      assert.equal(t.game.gathering.spotFor(t.a)?.material, 'wood');
      t.game.rng = HIGH;
      const r = t.game.gathering.gather(t.a.id);
      assert.ok(r.ok, JSON.stringify(r));
      assert.equal(r.check.passed, true);
      assert.ok(r.amount >= GATHER_YIELD.wood, 'at least the base yield');
      assert.equal(carried(t.game, t.a, 'wood'), r.amount, 'in the pack');
      const stack = t.a.char?.items.find((i) => i.base === 'wood');
      assert.ok(stack);
      assert.equal(stack.banked, false, 'picked up out of town: unbanked');
      const row = t.env.ctx.db.prepare("SELECT qty FROM items WHERE holder = 'adventurer' AND holder_id = ? AND base = 'wood'").get(t.a.id) as { qty: number };
      assert.equal(row.qty, r.amount, 'stored, not just in memory');
      // A failed search: counted, nothing found.
      t.env.clock.advance(GATHER_MS);
      t.game.rng = LOW;
      const f = t.game.gathering.gather(t.a.id);
      assert.ok(f.ok);
      assert.equal(f.amount, 0);
      assert.equal(f.check.passed, false);
      assert.equal(carried(t.game, t.a, 'wood'), r.amount, 'nothing more');
    } finally {
      cleanup(t.env);
    }
  });

  test('ground with nothing on it is refused with a clear message, and the button is not offered there', () => {
    const t = setup();
    try {
      const [x, y] = findTile(t.game, null);
      teleport(t.game, t.a, x, y);
      assert.equal(t.game.gathering.spotFor(t.a), null);
      const r = t.game.gathering.gather(t.a.id);
      assert.equal(r.ok, false);
      if (!r.ok) {
        assert.equal(r.error, 'nothing_here');
        assert.match(r.message ?? '', /Nothing to gather here/);
      }
      // Positive control: ground that does give something works for the same adventurer.
      const [wx, wy] = findTile(t.game, 'wood');
      teleport(t.game, t.a, wx, wy);
      assert.ok(t.game.gathering.gather(t.a.id).ok);
    } finally {
      cleanup(t.env);
    }
  });

  test('not in a fight, not in a settlement, not while resting, not again until the search is over', () => {
    const t = setup();
    try {
      // In the start town.
      teleport(t.game, t.a, 0, 0);
      const town = t.game.gathering.gather(t.a.id);
      assert.equal(town.ok, false);
      if (!town.ok) assert.equal(town.error, 'in_settlement');
      const [x, y] = findTile(t.game, 'wood');
      teleport(t.game, t.a, x, y);
      t.a.fightId = 99;
      const fight = t.game.gathering.gather(t.a.id);
      assert.equal(fight.ok, false);
      if (!fight.ok) assert.equal(fight.error, 'in_fight');
      t.a.fightId = null;
      t.a.hp = 1;
      assert.ok(t.game.startRest(t.a.id, 'plain').ok);
      const resting = t.game.gathering.gather(t.a.id);
      assert.equal(resting.ok, false);
      if (!resting.ok) assert.equal(resting.error, 'resting');
      assert.ok(t.game.stopRest(t.a.id).ok);
      assert.equal(carried(t.game, t.a, 'wood'), 0, 'nothing was found while refused');
      t.game.rng = HIGH;
      assert.ok(t.game.gathering.gather(t.a.id).ok, 'out of the fight it works');
      const again = t.game.gathering.gather(t.a.id);
      assert.equal(again.ok, false);
      if (!again.ok) assert.equal(again.error, 'too_soon');
      t.env.clock.advance(GATHER_MS);
      assert.ok(t.game.gathering.gather(t.a.id).ok, 'once the search is over');
    } finally {
      cleanup(t.env);
    }
  });

  test(`capped: ${GATHER_PER_REGION_DAY} searches a region a day, ${GATHER_PER_DAY} in all, failed ones count; a new day resets`, () => {
    const t = setup();
    try {
      t.game.rng = LOW;
      const [x, y] = findTile(t.game, 'wood');
      teleport(t.game, t.a, x, y);
      for (let i = 0; i < GATHER_PER_REGION_DAY; i++) {
        const r = t.game.gathering.gather(t.a.id);
        assert.ok(r.ok, `search ${i + 1}`);
        assert.equal(r.left, GATHER_PER_REGION_DAY - i - 1);
        t.env.clock.advance(GATHER_MS);
      }
      const capped = t.game.gathering.gather(t.a.id);
      assert.equal(capped.ok, false, 'the region is picked clean for today');
      if (!capped.ok) assert.equal(capped.error, 'gathered_out');
      // Another region: more searches, up to the daily total.
      const regions: Array<[number, number]> = [[300, 0], [0, 300], [-300, 0], [0, -300]];
      let done = GATHER_PER_REGION_DAY;
      for (const [cx, cy] of regions) {
        if (done >= GATHER_PER_DAY) break;
        const [wx, wy] = woodIn(t.game, t.a, cx, cy);
        teleport(t.game, t.a, wx, wy);
        for (let i = 0; i < GATHER_PER_REGION_DAY && done < GATHER_PER_DAY; i++) {
          assert.ok(t.game.gathering.gather(t.a.id).ok, `search ${done + 1} of the day`);
          done++;
          t.env.clock.advance(GATHER_MS);
        }
      }
      assert.equal(done, GATHER_PER_DAY);
      const [fx, fy] = woodIn(t.game, t.a, 300, 300);
      teleport(t.game, t.a, fx, fy);
      const tired = t.game.gathering.gather(t.a.id);
      assert.equal(tired.ok, false, 'enough for one day, even in fresh country');
      if (!tired.ok) assert.equal(tired.error, 'gathered_out');
      // Tomorrow.
      t.env.clock.advance(86_400_000);
      assert.ok(t.game.gathering.gather(t.a.id).ok, 'a new day');
    } finally {
      cleanup(t.env);
    }
  });

  test('the DM tool runs the real search and reports what the engine found (and a roll line for the table)', async () => {
    const t = setup(
      [
        () => ({ tools: [{ name: 'gather', input: {} }] }),
        { text: 'You come back with an armful of deadwood.' },
      ],
      true,
    );
    try {
      const [x, y] = findTile(t.game, 'wood');
      teleport(t.game, t.a, x, y);
      t.game.rng = HIGH;
      assert.deepEqual(t.game.dm.say(t.a.id, 'pick up any wood laying around', null), { ok: true });
      await t.game.dm.idle();
      const last = t.fake.requests[1].messages.at(-1) as AiParams['messages'][number];
      const results = (Array.isArray(last.content) ? last.content : []) as unknown as Array<{ type: string; content: string; is_error?: boolean }>;
      const res = results.find((b) => b.type === 'tool_result');
      assert.ok(res);
      assert.equal(res.is_error, undefined);
      assert.match(res.content, /found \d+ seasoned wood/);
      assert.ok(carried(t.game, t.a, 'wood') >= GATHER_YIELD.wood, 'the wood is really in the pack');
      const kinds = t.game.dm.history(t.a.id, null, 50).lines.map((l) => l.kind);
      assert.ok(kinds.includes('roll'), 'the table sees the search roll');
      // Refused: in town the tool says so and nothing is added.
      teleport(t.game, t.a, 0, 0);
      const st = { speaker: t.a, members: [t.a], placeId: null, checks: [], npcId: null } as never;
      const refused = t.game.dm.exec('gather', {}, st);
      assert.equal(refused.ok, false);
      assert.match(refused.text, /Nothing gathered/);
    } finally {
      cleanup(t.env);
    }
  });

  test('without the AI, "pick up any wood" still searches for real', async () => {
    const t = setup();
    try {
      const [x, y] = findTile(t.game, 'wood');
      teleport(t.game, t.a, x, y);
      t.game.rng = HIGH;
      t.game.dm.say(t.a.id, 'Pick up any wood laying around', null);
      await t.game.dm.idle();
      assert.ok(carried(t.game, t.a, 'wood') >= GATHER_YIELD.wood);
      assert.match(t.game.dm.history(t.a.id, null, 10).lines.at(-1)?.text ?? '', /seasoned wood/);
    } finally {
      cleanup(t.env);
    }
  });

  test('POST /api/adventurers/:id/gather: signed in and yours only; the search happens', async () => {
    const t = setup();
    const app = await listen(createPublicApp(t.env.ctx, { game: t.game }));
    try {
      const cookie = createSession(t.env.ctx, t.pid);
      const other = createSession(t.env.ctx, addPlayer(t.env, 'Kes'));
      const [x, y] = findTile(t.game, 'wood');
      teleport(t.game, t.a, x, y);
      t.game.rng = HIGH;
      assert.equal((await call(app.url, 'POST', `/api/adventurers/${t.a.id}/gather`, { json: {} })).status, 401);
      assert.equal((await call(app.url, 'POST', `/api/adventurers/${t.a.id}/gather`, { cookie: other, json: {} })).status, 404);
      assert.equal((await call(app.url, 'POST', `/api/adventurers/${t.a.id}/gather`, { cookie, json: { more: 1 } })).status, 400, 'unknown fields refused');
      assert.equal(carried(t.game, t.a, 'wood'), 0);
      const r = await call(app.url, 'POST', `/api/adventurers/${t.a.id}/gather`, { cookie, json: {} });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.material, 'wood');
      assert.equal(carried(t.game, t.a, 'wood'), r.body.amount);
      teleport(t.game, t.a, 0, 0);
      const town = await call(app.url, 'POST', `/api/adventurers/${t.a.id}/gather`, { cookie, json: {} });
      assert.equal(town.status, 400);
      assert.equal(town.body.error, 'in_settlement');
    } finally {
      await app.close();
      cleanup(t.env);
    }
  });
});
