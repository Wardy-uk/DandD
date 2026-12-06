// Trading: live trades, the courier, dropping and picking up. Every path
// conserves items and gold; nothing can be duplicated.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { moveItems } from './characters.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, census, hero, runUntil, teleport, wildTile } from './phase2-helpers.ts';
import { courierFee } from './trades.ts';
import { makeEnv } from './test-helpers.ts';
import type { TestEnv } from './test-helpers.ts';

const SEED = 424242;

function setup(): { env: TestEnv; game: Game; a: Adv; b: Adv; pa: number; pb: number } {
  const env = makeEnv();
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 61 });
  const pa = addPlayer(env, 'Wren');
  const pb = addPlayer(env, 'Kestrel');
  const a = hero(game, pa, 'Ada');
  const b = hero(game, pb, 'Bea', { calling: 'rogue', stats: { might: 1, agility: 3, wits: 2, spirit: 0 }, skills: ['stealth', 'notice'], talent: 'rogue.shadow' });
  game.playerConnection(pa, 1);
  game.playerConnection(pb, 1);
  a.gold = 50;
  b.gold = 30;
  game.saveChar(a);
  game.saveChar(b);
  return { env, game, a, b, pa, pb };
}

const spare = (x: Adv) => (x.char?.items ?? []).find((i) => i.slot === null) as NonNullable<Adv['char']>['items'][number];

describe('live trade', () => {
  test('the happy path: both offer, both accept, everything swaps at once; totals are conserved', () => {
    const { env, game, a, b } = setup();
    try {
      const before = census(env);
      const ia = spare(a);
      const ib = spare(b);
      assert.ok(game.trades.open(a.id, b.id).ok);
      assert.ok(game.trades.offer(a.id, [ia.id], 10).ok);
      assert.ok(game.trades.offer(b.id, [ib.id], 0).ok);
      assert.deepEqual(game.trades.accept(a.id), { ok: true, done: false });
      assert.deepEqual(game.trades.accept(b.id), { ok: true, done: true });
      assert.ok(b.char?.items.some((i) => i.id === ia.id), 'Bea has Ada’s item');
      assert.ok(a.char?.items.some((i) => i.id === ib.id), 'Ada has Bea’s item');
      assert.equal(a.char?.items.some((i) => i.id === ia.id), false);
      assert.equal(a.gold, 40);
      assert.equal(b.gold, 40, 'in a settlement the gold arrives banked');
      assert.ok(b.char?.items.find((i) => i.id === ia.id)?.banked, 'and items arrive banked in a settlement');
      assert.deepEqual(census(env), before);
      assert.equal(game.trades.tradeOf(a.id), null);
    } finally {
      env.cleanup();
    }
  });

  test('in the wild, what you receive is unbanked', () => {
    const { env, game, a, b } = setup();
    try {
      const [x, y] = wildTile(game);
      teleport(game, a, x, y);
      teleport(game, b, x + 1, y);
      const ia = spare(a);
      assert.ok(game.trades.open(a.id, b.id).ok);
      assert.ok(game.trades.offer(a.id, [ia.id], 5).ok);
      game.trades.accept(a.id);
      game.trades.accept(b.id);
      assert.equal(b.char?.items.find((i) => i.id === ia.id)?.banked, false);
      assert.equal(b.goldUnbanked, 5);
      assert.equal(b.gold, 30);
    } finally {
      env.cleanup();
    }
  });

  test('any change to either offer clears both Accepts', () => {
    const { env, game, a, b } = setup();
    try {
      assert.ok(game.trades.open(a.id, b.id).ok);
      game.trades.offer(a.id, [spare(a).id], 0);
      game.trades.accept(a.id);
      assert.deepEqual(game.trades.tradeOf(a.id)?.accepted, [a.id]);
      game.trades.offer(b.id, [], 3);
      assert.deepEqual(game.trades.tradeOf(a.id)?.accepted, [], 'cleared');
      // Positive control: with no change, two accepts complete it.
      game.trades.accept(a.id);
      assert.deepEqual(game.trades.accept(b.id), { ok: true, done: true });
    } finally {
      env.cleanup();
    }
  });

  test('junk offers are refused, never corrected: not yours, equipped, negative, fractional, too much gold', () => {
    const { env, game, a, b } = setup();
    try {
      assert.ok(game.trades.open(a.id, b.id).ok);
      const equipped = a.char?.items.find((i) => i.slot !== null);
      for (const [items, gold, error] of [
        [[spare(b).id], 0, 'not_your_item'],
        [[equipped?.id], 0, 'equipped'],
        [[], -1, 'invalid_gold'],
        [[], 1.5, 'invalid_gold'],
        [[], '5', 'invalid_gold'],
        [[], 51, 'not_enough_gold'],
        [[spare(a).id, spare(a).id], 0, 'invalid_items'],
        ['all', 0, 'invalid_items'],
      ] as const) {
        const r = game.trades.offer(a.id, items as unknown, gold as unknown);
        assert.equal(r.ok, false, JSON.stringify([items, gold]));
        if (!r.ok) assert.equal(r.error, error);
      }
      assert.ok(game.trades.offer(a.id, [spare(a).id], 50).ok, 'positive control');
    } finally {
      env.cleanup();
    }
  });

  test('atomicity: a failure half way through the swap moves nothing', () => {
    const { env, game, a, b } = setup();
    try {
      const before = census(env);
      const ia = spare(a);
      const ib = spare(b);
      game.trades.open(a.id, b.id);
      game.trades.offer(a.id, [ia.id], 10);
      game.trades.offer(b.id, [ib.id], 5);
      game.trades.accept(a.id);
      game.trades.failPoint = () => {
        throw new Error('boom');
      };
      const r = game.trades.accept(b.id);
      game.trades.failPoint = null;
      assert.equal(r.ok, false);
      assert.ok(a.char?.items.some((i) => i.id === ia.id), 'Ada keeps her item');
      assert.ok(b.char?.items.some((i) => i.id === ib.id), 'Bea keeps hers');
      const row = env.ctx.db.prepare('SELECT holder_id FROM items WHERE id = ?').get(ia.id) as { holder_id: number };
      assert.equal(row.holder_id, a.id, 'and so does the database');
      assert.equal(a.gold, 50);
      assert.equal(b.gold, 30);
      assert.deepEqual(census(env), before);
      assert.equal(game.trades.tradeOf(a.id), null, 'the trade is cancelled');
    } finally {
      env.cleanup();
    }
  });

  test('the same item cannot go two ways: an offered item cannot be couriered or dropped, and a swap re-checks ownership', () => {
    const { env, game, a, b, pa } = setup();
    try {
      const c = hero(game, pa, 'Cole');
      const before = census(env);
      const ia = spare(a);
      game.trades.open(a.id, b.id);
      game.trades.offer(a.id, [ia.id], 0);
      const sent = game.trades.send(a.id, c.id, [ia.id], 0);
      assert.equal(sent.ok, false);
      if (!sent.ok) assert.equal(sent.error, 'in_trade');
      assert.equal(game.trades.drop(a.id, ia.id).ok, false);
      // A second trade with the same item is impossible: one trade at a time.
      assert.equal(game.trades.open(a.id, c.id).ok, false);
      // Something moves the item behind the trade's back (a race): the swap refuses.
      moveItems(env.ctx.db, [ia.id], 'adventurer', c.id, true);
      game.trades.accept(a.id);
      const r = game.trades.accept(b.id);
      assert.equal(r.ok, false);
      assert.equal(b.char?.items.some((i) => i.id === ia.id), false, 'Bea did not get a copy');
      assert.deepEqual(census(env), before);
    } finally {
      env.cleanup();
    }
  });

  test('moving apart, a fight or a disconnect cancels the trade; standing together keeps it open', () => {
    const { env, game, a, b, pb } = setup();
    try {
      const [x, y] = wildTile(game);
      teleport(game, a, x, y);
      teleport(game, b, x + 1, y);
      assert.ok(game.trades.open(a.id, b.id).ok);
      game.tick();
      assert.ok(game.trades.tradeOf(a.id), 'still open next to each other');
      teleport(game, b, x + 4, y);
      game.tick();
      assert.equal(game.trades.tradeOf(a.id), null, 'cancelled: moved apart');
      teleport(game, b, x + 1, y);
      assert.ok(game.trades.open(a.id, b.id).ok);
      game.playerConnection(pb, -1);
      game.tick();
      assert.equal(game.trades.tradeOf(a.id), null, 'cancelled: disconnected');
      game.playerConnection(pb, 1);
      assert.ok(game.trades.open(a.id, b.id).ok);
      a.fightId = 1;
      game.tick();
      assert.equal(game.trades.tradeOf(a.id), null, 'cancelled: a fight');
      a.fightId = null;
      assert.equal(game.trades.open(a.id, b.id).ok, true, 'and can open again');
    } finally {
      env.cleanup();
    }
  });

  test('too far apart to open; anywhere in the same settlement is fine', () => {
    const { env, game, a, b } = setup();
    try {
      teleport(game, b, 6, 0);
      assert.ok(game.trades.open(a.id, b.id).ok, 'same settlement');
      game.trades.cancelFor(a.id, 'x');
      const [x, y] = wildTile(game);
      teleport(game, b, x, y);
      const r = game.trades.open(a.id, b.id);
      assert.equal(r.ok, false);
    } finally {
      env.cleanup();
    }
  });
});

describe('courier', () => {
  test('send from a settlement for a fee; it arrives banked when the recipient next enters a settlement, saying who from', () => {
    const { env, game, a, b, pb } = setup();
    try {
      const before = census(env);
      const ia = spare(a);
      const fee = courierFee([ia], 10);
      const r = game.trades.send(a.id, b.id, [ia.id], 10);
      assert.ok(r.ok);
      assert.equal(a.gold, 50 - 10 - fee, 'fee paid at once');
      assert.equal(a.char?.items.some((i) => i.id === ia.id), false);
      assert.equal(b.char?.items.some((i) => i.id === ia.id), false, 'not yet');
      // Total conserved apart from the fee, which the courier keeps.
      const mid = census(env);
      assert.equal(mid.items, before.items);
      assert.equal(mid.gold, before.gold - fee);
      // Bea walks out of town and back in.
      const notes: string[] = [];
      game.onEvent((e) => {
        if (e.to === 'player' && e.playerId === pb && e.msg.t === 'notice') notes.push(String(e.msg.text));
      });
      const [x, y] = wildTile(game, 22);
      teleport(game, b, x, y);
      b.inTown = null;
      b.encounterSteps = -1e9; // a quiet road, so the walk is about the parcel
      game.attach(b.id, 1);
      assert.ok(game.requestMove(b.id, 0, 0).ok);
      runUntil(env, game, () => b.inTown !== null, 600);
      assert.equal(b.fightId, null);
      assert.ok(b.char?.items.some((i) => i.id === ia.id && i.banked), 'arrived, banked');
      assert.equal(b.gold, 40);
      assert.ok(notes.some((n) => n.includes('From Ada')), notes.join(' | '));
      assert.deepEqual(census(env), mid);
    } finally {
      env.cleanup();
    }
  });

  test('to your own adventurer works; junk, equipped items and too little for the fee are refused', () => {
    const { env, game, a, pa } = setup();
    try {
      const c = hero(game, pa, 'Cole');
      assert.equal(game.trades.send(a.id, a.id, [], 5).ok, false, 'not to yourself');
      assert.equal(game.trades.send(a.id, 99999, [], 5).ok, false, 'nobody');
      assert.equal(game.trades.send(a.id, c.id, [], 0).ok, false, 'nothing');
      assert.equal(game.trades.send(a.id, c.id, [], -3).ok, false);
      assert.equal(game.trades.send(a.id, c.id, [a.char?.items.find((i) => i.slot)?.id], 0).ok, false, 'equipped');
      assert.equal(game.trades.send(a.id, c.id, [], 50).ok, false, 'no gold left for the fee');
      assert.ok(game.trades.send(a.id, c.id, [], 20).ok, 'to your own adventurer');
      const [x, y] = wildTile(game);
      teleport(game, a, x, y);
      assert.equal(game.trades.send(a.id, c.id, [], 1).ok, false, 'only from a settlement');
    } finally {
      env.cleanup();
    }
  });

  test('a parcel for the dead comes back to the sender on their next settlement entry', () => {
    const { env, game, a, b } = setup();
    try {
      const ia = spare(a);
      const before = census(env);
      assert.ok(game.trades.send(a.id, b.id, [ia.id], 5).ok);
      const fee = before.gold - census(env).gold;
      // Bea dies (hardcore-style: died_at set).
      env.ctx.db.prepare('UPDATE adventurers SET died_at = ? WHERE id = ?').run(env.clock().toISOString(), b.id);
      a.inTown = null;
      teleport(game, a, 1, 1);
      game.tick();
      // leaveTo-style entry: call the settlement check by stepping.
      a.inTown = null;
      game.attach(a.id, 1);
      game.requestMove(a.id, 2, 1);
      runUntil(env, game, () => !game.adventurer(a.id)?.moving, 50);
      assert.ok(a.char?.items.some((i) => i.id === ia.id), 'returned');
      assert.equal(census(env).gold, before.gold - fee, 'the gold came back; only the fee is gone');
    } finally {
      env.cleanup();
    }
  });
});

describe('drop and pick up', () => {
  test('anyone can pick up a dropped item from beside it; once only; counts conserved', () => {
    const { env, game, a, b } = setup();
    try {
      const before = census(env);
      const ia = spare(a);
      assert.ok(game.trades.drop(a.id, ia.id).ok);
      assert.equal(game.trades.ground().length, 1);
      assert.equal(game.trades.drop(a.id, ia.id).ok, false, 'not twice');
      teleport(game, b, a.x + 5, a.y);
      assert.equal(game.trades.pickup(b.id, ia.id).ok, false, 'too far');
      teleport(game, b, a.x + 1, a.y);
      assert.ok(game.trades.pickup(b.id, ia.id).ok);
      assert.equal(game.trades.pickup(a.id, ia.id).ok, false, 'already taken');
      assert.ok(b.char?.items.some((i) => i.id === ia.id));
      assert.deepEqual(census(env), before);
    } finally {
      env.cleanup();
    }
  });
});
