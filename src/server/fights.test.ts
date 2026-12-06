// Fights on the live world: start, join, latecomers, leaving and coming back,
// illegal actions, a restart mid-fight, defeat, fleeing, death and graves.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { maxHp } from '../rules/character.ts';
import { currentActor } from '../rules/fight.ts';
import type { FightState } from '../rules/fight.ts';
import { LEFT_AFTER_MS } from '../rules/tuning.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, census, hero, runUntil, teleport, wildTile } from './phase2-helpers.ts';
import { makeEnv } from './test-helpers.ts';

const SEED = 424242;

function fightOf(game: Game, a: Adv): FightState {
  return game.fights.get(a.fightId as number) as FightState;
}

describe('starting, joining and leaving fights', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 7 });
  const p1 = addPlayer(env, 'Wren');
  const p2 = addPlayer(env, 'Kestrel');
  const p3 = addPlayer(env, 'Late');
  const ada = hero(game, p1, 'Ada');
  const kes = hero(game, p2, 'Kes');
  const late = hero(game, p3, 'Lark');
  // 3b: only adventurers being played (a live connection) are pulled into a fight.
  for (const [p, a] of [[p1, ada], [p2, kes], [p3, late]] as const) {
    game.playerConnection(p, 1);
    game.attach(a.id, 1);
  }
  const [wx, wy] = wildTile(game);

  test('a fight starts with every created adventurer in range; far ones are not in it', () => {
    teleport(game, ada, wx, wy);
    teleport(game, kes, wx + 1, wy);
    // Lark is well away.
    assert.ok(game.fights.startWildFight(ada, { kind: 'wild' }));
    const s = fightOf(game, ada);
    assert.equal(kes.fightId, s.id, 'Kes was in range');
    assert.equal(late.fightId, null, 'Lark was not');
    assert.ok(s.combatants.filter((c) => c.side === 'foe').length >= 2, 'one group per adventurer');
    // Monsters appear in sight, not on top of anyone.
    for (const f of s.combatants.filter((c) => c.side === 'foe')) assert.ok(Math.max(Math.abs(f.x - wx), Math.abs(f.y - wy)) >= 3);
    const stored = env.ctx.db.prepare('SELECT status FROM fights WHERE id = ?').get(s.id) as { status: string };
    assert.equal(stored.status, 'active');
  });

  test('in a fight you cannot walk away normally', () => {
    assert.deepEqual(game.requestMove(ada.id, wx + 5, wy), { ok: false, error: 'in_fight' });
    assert.equal(game.equip(ada.id, ada.char?.items[0].id, false).ok, false);
  });

  test('a latecomer joins at the start of the next round; too far is refused', () => {
    const s = fightOf(game, ada);
    assert.equal(game.fights.join(late.id, s.id), 'too_far');
    teleport(game, late, wx - 2, wy);
    assert.equal(game.fights.join(late.id, 999), 'no_such_fight');
    assert.equal(game.fights.join(late.id, s.id), null);
    assert.equal(game.fights.join(late.id, s.id), 'already_in_fight');
    assert.ok(s.pending.includes(`h${late.id}`));
    assert.equal(s.order.includes(`h${late.id}`), false);
    const round = s.round;
    // Everyone goes offline for longer than LEFT_AFTER_MS, so the engine plays it out.
    for (const [p, a] of [[p1, ada], [p2, kes], [p3, late]] as const) {
      game.attach(a.id, -1);
      game.playerConnection(p, -1);
    }
    env.clock.advance(LEFT_AFTER_MS);
    runUntil(env, game, () => s.round > round || s.status !== 'active');
    if (s.status === 'active') assert.ok(s.order.includes(`h${late.id}`));
  });

  test('a connected player is waited for; 30 s after the last connection closes they defend; reconnecting gives control back', () => {
    const env2 = makeEnv();
    try {
      const g = new Game(env2.ctx, { seed: SEED, rngSeed: 11 });
      const pid = addPlayer(env2, 'Solo');
      const a = hero(g, pid, 'Solo');
      const [x, y] = wildTile(g);
      teleport(g, a, x, y);
      g.playerConnection(pid, 1);
      assert.ok(g.fights.startWildFight(a, { kind: 'wild' }));
      const s = fightOf(g, a);
      // Play monster turns until it is our turn.
      runUntil(env2, g, () => currentActor(s)?.id === `h${a.id}` || s.status !== 'active');
      assert.equal(currentActor(s)?.id, `h${a.id}`);
      const log = s.logSeq;
      for (let i = 0; i < 50; i++) {
        env2.clock.advance(1000);
        g.tick();
      }
      assert.equal(currentActor(s)?.id, `h${a.id}`, 'still waiting: no turn timer');
      assert.equal(s.logSeq, log);
      // The connection drops. A short drop does not count.
      g.playerConnection(pid, -1);
      env2.clock.advance(LEFT_AFTER_MS - 5000);
      g.tick();
      assert.equal(currentActor(s)?.id, `h${a.id}`, 'not yet: a short drop');
      env2.clock.advance(6000);
      g.tick();
      assert.ok(s.log.some((l) => /defends with|holds their ground/.test(l.text)), 'defends once they have left');
      // Back again: from their next turn the player has control.
      g.playerConnection(pid, 1);
      runUntil(env2, g, () => currentActor(s)?.id === `h${a.id}` || s.status !== 'active');
      if (s.status === 'active') {
        const n = s.logSeq;
        env2.clock.advance(5000);
        g.tick();
        assert.equal(s.logSeq, n, 'waiting for the player again');
      }
    } finally {
      env2.cleanup();
    }
  });
});

describe('actions, restarts and endings', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 21 });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  const [x, y] = wildTile(game, 40);
  teleport(game, a, x, y);
  game.playerConnection(pid, 1);

  test('illegal actions are refused with an error and change nothing; a legal one works', () => {
    assert.ok(game.fights.startWildFight(a, { kind: 'wild' }));
    const s = fightOf(game, a);
    runUntil(env, game, () => currentActor(s)?.id === `h${a.id}` || s.status !== 'active');
    const before = JSON.stringify(s);
    for (const [raw, error] of [
      [{ t: 'fight', a: 'move', x: x + 50, y }, 'outside_fight'],
      [{ t: 'fight', a: 'move', x: 'east', y }, 'invalid_action'],
      [{ t: 'fight', a: 'attack', target: 'm99' }, 'invalid_target'],
      [{ t: 'fight', a: 'item', item: 999999 }, 'not_your_item'],
      [{ t: 'fight', a: 'ability', ability: 'burst', x, y }, 'unknown_ability'],
      [{ t: 'fight', a: 'launch' }, 'invalid_action'],
    ] as const) {
      assert.equal(game.fights.action(a.id, raw as unknown as Record<string, unknown>), error, JSON.stringify(raw));
    }
    assert.equal(JSON.stringify(s), before, 'nothing changed');
    assert.equal(game.fights.action(a.id, { t: 'fight', a: 'brace' }), null);
    assert.equal(game.fights.action(a.id, { t: 'fight', a: 'brace' }), 'already_acted');
  });

  test('a fight survives a restart: a new Game resumes it from the database', () => {
    const s = fightOf(game, a);
    const id = s.id;
    const snapshot = JSON.stringify(s.combatants.map((c) => [c.id, c.hp, c.x, c.y]));
    const again = new Game(env.ctx, { rngSeed: 99 });
    const resumed = again.fights.get(id);
    assert.ok(resumed, 'resumed');
    assert.equal(JSON.stringify(resumed.combatants.map((c) => [c.id, c.hp, c.x, c.y])), snapshot);
    assert.equal(again.adv(a.id)?.fightId, id);
    // And it plays on: everyone is long gone, so the engine finishes it.
    env.clock.advance(LEFT_AFTER_MS + 1000);
    assert.ok(runUntil(env, again, () => again.fights.get(id) === null, 4000), 'it finishes');
    const row = env.ctx.db.prepare('SELECT status FROM fights WHERE id = ?').get(id) as { status: string };
    assert.notEqual(row.status, 'active');
  });
});

describe('fleeing', () => {
  test('fleeing leaves the fight; alone, the fight is over and nothing dies', () => {
    const env = makeEnv();
    try {
      const game = new Game(env.ctx, { seed: SEED, rngSeed: 31 });
      const pid = addPlayer(env, 'Runner');
      const a = hero(game, pid, 'Run', { stats: { might: 0, agility: 3, wits: 3, spirit: 0 }, skills: ['athletics', 'stealth'] });
      const [x, y] = wildTile(game, 35);
      teleport(game, a, x, y);
      game.playerConnection(pid, 1);
      let fled = false;
      for (let attempt = 0; attempt < 20 && !fled; attempt++) {
        if (a.fightId === null) assert.ok(game.fights.startWildFight(a, { kind: 'wild' }));
        const s = fightOf(game, a);
        runUntil(env, game, () => currentActor(s)?.id === `h${a.id}` || s.status !== 'active');
        if (s.status !== 'active') continue;
        assert.equal(game.fights.action(a.id, { t: 'fight', a: 'flee' }), null);
        if (s.combatants.find((c) => c.id === `h${a.id}`)?.status === 'fled') {
          fled = true;
          assert.equal(s.status, 'escaped');
          assert.equal(a.fightId, null);
          assert.ok((a.hp ?? 0) > 0);
        } else {
          game.fights.action(a.id, { t: 'fight', a: 'end' });
        }
      }
      assert.ok(fled, 'some flee succeeded');
    } finally {
      env.cleanup();
    }
  });
});

describe('death', () => {
  test('normal: wakes at the last settlement with half HP and a scar; unbanked loot is dropped and only the owner can take it', () => {
    const env = makeEnv();
    try {
      const game = new Game(env.ctx, { seed: SEED, rngSeed: 41 });
      const pid = addPlayer(env, 'Wren');
      const other = addPlayer(env, 'Kestrel');
      const a = hero(game, pid, 'Ada');
      const b = hero(game, other, 'Bea');
      const [x, y] = wildTile(game, 30);
      teleport(game, a, x, y);
      // Something unbanked to lose: picked up in the wild.
      a.goldUnbanked = 7;
      const loot = env.ctx.db.prepare("INSERT INTO items (base, rarity, props, name, named_by, holder, holder_id, slot, banked, created_at) VALUES ('ring', 'common', '[]', 'Ring', 'base', 'adventurer', ?, NULL, 0, ?)").run(a.id, env.clock().toISOString());
      a.char?.items.push({ id: Number(loot.lastInsertRowid), base: 'ring', rarity: 'common', props: [], name: 'Ring', namedBy: 'base', slot: null, banked: false });
      game.saveChar(a);
      const before = census(env);
      const statsBefore = { ...a.char?.stats };
      a.hp = 1;
      assert.ok(game.fights.startWildFight(a, { kind: 'wild' }));
      env.clock.advance(LEFT_AFTER_MS);
      assert.ok(runUntil(env, game, () => a.fightId === null, 4000));
      // It may have been won with 1 HP; try again until it is lost.
      for (let i = 0; i < 10 && a.char?.scars.length === 0; i++) {
        a.hp = 1;
        teleport(game, a, x, y);
        a.inTown = null;
        if (!game.fights.startWildFight(a, { kind: 'wild' })) continue;
        runUntil(env, game, () => a.fightId === null, 4000);
      }
      assert.equal(a.char?.scars.length, 1, 'one scar');
      assert.deepEqual(a.char?.stats, statsBefore, 'base stats untouched; the scar is separate');
      assert.equal(a.hp, Math.floor(maxHp(a.char as NonNullable<typeof a.char>) / 2));
      assert.equal(a.plane, 'world');
      assert.ok(game.settlementAt(a), 'woke in a settlement');
      const piles = game.piles(pid);
      assert.equal(piles.length >= 1, true);
      const pile = piles[0];
      assert.equal(game.piles(other).length, 0, 'only the owner sees it');
      // Bea, standing on it, cannot take it; Ada can.
      teleport(game, b, pile.x, pile.y);
      assert.deepEqual(game.loot(b.id, 'pile', pile.id), { ok: false, error: 'not_yours', message: 'Only the one who dropped it can pick it up.' });
      teleport(game, a, pile.x, pile.y);
      const took = game.loot(a.id, 'pile', pile.id);
      assert.ok(took.ok);
      assert.equal(game.loot(a.id, 'pile', pile.id).ok, false, 'not twice');
      const after_ = census(env);
      assert.ok(after_.items >= before.items, 'nothing destroyed by dying');
    } finally {
      env.cleanup();
    }
  });

  test('hardcore: a grave with deeds; the gear stays on the body for anyone; the slot is freed', () => {
    const env = makeEnv();
    try {
      const game = new Game(env.ctx, { seed: SEED, rngSeed: 51 });
      const pid = addPlayer(env, 'Wren');
      const other = addPlayer(env, 'Kestrel');
      const a = hero(game, pid, 'Ada', { deathMode: 'hardcore' });
      hero(game, pid, 'Bryn');
      hero(game, pid, 'Cole');
      assert.equal(game.createAdventurer(pid, 'Wren', 'Dara').ok, false, 'three is the limit');
      const thief = hero(game, other, 'Thief');
      const [x, y] = wildTile(game, 30);
      teleport(game, a, x, y);
      const items = a.char?.items.length ?? 0;
      let died = false;
      for (let i = 0; i < 15 && !died; i++) {
        a.hp = 1;
        teleport(game, a, x, y);
        if (!game.fights.startWildFight(a, { kind: 'wild' })) continue;
        env.clock.advance(LEFT_AFTER_MS);
        runUntil(env, game, () => a.fightId === null, 4000);
        died = game.adv(a.id) === null;
      }
      assert.ok(died, 'the hardcore adventurer died');
      const graves = game.graves();
      assert.equal(graves.length, 1);
      const g = graves[0];
      assert.equal(g.name, 'Ada');
      assert.equal(g.calling, 'Warrior');
      assert.equal(g.level, 1);
      assert.ok(g.killedBy, 'what killed them is recorded');
      assert.equal(g.items, items, 'all the gear is on the body');
      const row = env.ctx.db.prepare('SELECT died_at FROM adventurers WHERE id = ?').get(a.id) as { died_at: string | null };
      assert.ok(row.died_at);
      assert.equal(game.fallenOf(pid).length, 1, 'readable as history');
      assert.equal(game.adventurersOf(pid).some((x) => x.id === a.id), false, 'not playable');
      assert.ok(game.createAdventurer(pid, 'Wren', 'Dara').ok, 'the slot is free again');
      // Anyone can loot the body.
      teleport(game, thief, g.x + 1, g.y);
      const before = thief.char?.items.length ?? 0;
      const r = game.loot(thief.id, 'grave', g.id);
      assert.ok(r.ok);
      assert.equal(thief.char?.items.length, before + items);
      assert.equal(game.graves()[0].items, 0);
      assert.ok(thief.char?.items.slice(-1)[0].banked === false, 'loot from a body is unbanked');
    } finally {
      env.cleanup();
    }
  });
});
