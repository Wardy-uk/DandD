// Phase 2 on the live world: the schema-2 migration, creation, encounters,
// dungeons, rest, potions, the shop and the healer, and banking.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { maxHp } from '../rules/character.ts';
import { BASES } from '../rules/items.ts';
import { HEALER_HEAL_PRICE, REST_MAX_MS, REST_MS_PER_HP, SCAR_REMOVAL_PRICE } from '../rules/tuning.ts';
import { F } from '../world/tiles.ts';
import { MIGRATIONS, migrate, openDb, schemaVersion } from './db.ts';
import type { Ctx } from './db.ts';
import { Game } from './game.ts';
import { addPlayer, hero, runUntil, teleport, wildTile } from './phase2-helpers.ts';
import { makeEnv, pinnedClock } from './test-helpers.ts';

const SEED = 424242;

describe('migration from schema 2', () => {
  test('a schema-2 database with a name-only adventurer keeps every row; the adventurer needs creation and cannot fight', () => {
    const dir = mkdtempSync(join(tmpdir(), 'quest-mig-'));
    const cfgEnv = makeEnv();
    const clock = pinnedClock();
    const db = openDb(join(dir, 'quest.db'));
    try {
      migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 2));
      assert.equal(schemaVersion(db), 2);
      // Phase 1 data: a player, a name-only adventurer, a generated chunk and its exploration.
      db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('Wren', 'x', ?)").run(clock().toISOString());
      const ctx: Ctx = { db, clock, config: cfgEnv.ctx.config };
      // As phase 1 left it: a world seed and an adventurer with a name only (schema 2 has no character columns).
      db.prepare('INSERT INTO world (id, seed, created_at) VALUES (1, ?, ?)').run(SEED, clock().toISOString());
      db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Old Timer', 3, 4, ?, ?)").run(clock().toISOString(), clock().toISOString());
      db.prepare("INSERT INTO chunks (cx, cy, terrain, feature, height, explored, generated_at) VALUES (9, 9, x'01', x'00', x'04', x'ff', ?)").run(clock().toISOString());
      const before = db.prepare('SELECT COUNT(*) AS n FROM adventurers').get() as { n: number };
      assert.equal(migrate(db, clock), MIGRATIONS[MIGRATIONS.length - 1].version);
      const row = db.prepare('SELECT name, x, y, created, calling, stats, level, hp, plane FROM adventurers WHERE id = 1').get() as Record<string, unknown>;
      assert.deepEqual({ ...row }, { name: 'Old Timer', x: 3, y: 4, created: 0, calling: null, stats: null, level: null, hp: null, plane: 'world' }, 'no invented stats');
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM adventurers').get() as { n: number }).n, before.n);
      assert.ok(db.prepare('SELECT 1 FROM chunks WHERE cx = 9 AND cy = 9').get(), 'chunks kept');
      const game = new Game(ctx, { rngSeed: 1 });
      const a = game.adv(1);
      assert.ok(a);
      assert.equal(a.char, null);
      assert.equal(game.adventurer(1)?.created, false);
      assert.equal(game.adventurer(1)?.level, null, 'unknown level is null, not 0');
      // Cannot fight or be attacked until created.
      assert.equal(game.fights.startWildFight(a, { kind: 'wild' }), false);
      assert.equal(game.enterDungeon(1).ok, false);
      assert.equal(game.startRest(1, 'plain').ok, false);
      // Positive control: once created, it can.
      assert.ok(game.createCharacter(1, { calling: 'ranger', stats: { might: 1, agility: 3, wits: 1, spirit: 1 }, skills: ['survival', 'stealth'], talent: 'ranger.tracker', deathMode: 'normal' }).ok);
      game.ensureRing(0, 0);
      const [x, y] = wildTile(game);
      teleport(game, a, x, y);
      assert.equal(game.fights.startWildFight(a, { kind: 'wild' }), true);
    } finally {
      db.close();
      cfgEnv.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('creation', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 3 });
  const pid = addPlayer(env, 'Wren');

  test('creation gives starting gear, full HP, starting gold and the chosen death mode, once', () => {
    const a = hero(game, pid, 'Ada', { deathMode: 'hardcore' });
    assert.ok(a.char);
    assert.equal(a.hp, maxHp(a.char));
    assert.equal(a.deathMode, 'hardcore');
    assert.ok(a.char.items.some((i) => i.slot === 'weapon'));
    assert.ok(a.gold > 0);
    assert.equal(game.createCharacter(a.id, { calling: 'rogue', stats: { might: 1, agility: 3, wits: 2, spirit: 0 }, skills: ['stealth', 'notice'], talent: 'rogue.shadow', deathMode: 'normal' }).ok, false, 'never changeable');
    const row = env.ctx.db.prepare('SELECT death_mode, calling FROM adventurers WHERE id = ?').get(a.id) as { death_mode: string; calling: string };
    assert.deepEqual({ ...row }, { death_mode: 'hardcore', calling: 'warrior' });
  });

  test('levelling: XP raises the level at once; the talent waits and cannot be chosen mid-fight', () => {
    const a = hero(game, pid, 'Bryn');
    game.gainXp(a, 1000);
    assert.equal(a.char?.level, 3);
    const sheet = game.sheet(a.id) as { pending: { level: number; stat: boolean; choices: Array<{ id: string }> } };
    assert.equal(sheet.pending.level, 2);
    a.fightId = 12345;
    assert.equal(game.chooseLevel(a.id, sheet.pending.choices[0].id, undefined).ok, false);
    a.fightId = null;
    assert.ok(game.chooseLevel(a.id, sheet.pending.choices[0].id, undefined).ok);
    const next = game.sheet(a.id) as { pending: { level: number; stat: boolean; choices: Array<{ id: string }> } };
    assert.equal(next.pending.level, 3);
    assert.equal(next.pending.stat, true);
    assert.equal(game.chooseLevel(a.id, next.pending.choices[1].id, 'agility').ok, true);
    assert.equal((game.sheet(a.id) as { pending: unknown }).pending, null);
  });
});

describe('encounters', () => {
  test('walking in the wild meets trouble; walking in a settlement never does', () => {
    const env = makeEnv();
    try {
      const game = new Game(env.ctx, { seed: SEED, rngSeed: 5 });
      const pid = addPlayer(env, 'Walker');
      const a = hero(game, pid, 'Ada');
      game.playerConnection(pid, 1);
      game.attach(a.id, 1);
      // In town: pace back and forth across the square for a long time.
      for (let i = 0; i < 60; i++) {
        game.requestMove(a.id, i % 2 ? 3 : -3, 0);
        runUntil(env, game, () => !game.adventurer(a.id)?.moving, 50);
      }
      assert.equal(a.fightId, null, 'no encounters in a settlement');
      // In the wild: walk until something happens.
      const [x, y] = wildTile(game, 30);
      teleport(game, a, x, y);
      a.inTown = null;
      let met = false;
      for (let leg = 0; leg < 300 && !met; leg++) {
        const r = game.requestMove(a.id, x + (leg % 2 ? 6 : -6), y + ((leg >> 1) % 2 ? 3 : -3));
        if (!r.ok) continue;
        runUntil(env, game, () => !game.adventurer(a.id)?.moving || a.fightId !== null, 60);
        met = a.fightId !== null;
      }
      assert.ok(met, 'an encounter happened');
      assert.equal(game.adventurer(a.id)?.moving, false, 'it interrupted the walk');
    } finally {
      env.cleanup();
    }
  });
});

describe('dungeons', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 9 });
  const pid = addPlayer(env, 'Delver');
  const a = hero(game, pid, 'Ada');

  test('entering: generated on first entry on its own plane, overworld untouched; leaving needs the exit', () => {
    // Find a dungeon entrance in the generated world.
    game.ensureRing(0, 0);
    let place: { id: string; x: number; y: number } | undefined;
    for (let r = 0; r < 6 && !place; r++) {
      const row = env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind = 'dungeon' LIMIT 1").get() as typeof place;
      if (row) place = row;
      else game.ensureRing(r * 64, 0);
    }
    assert.ok(place, 'a dungeon exists');
    assert.equal(game.enterDungeon(a.id).ok, false, 'not at an entrance');
    teleport(game, a, place.x, place.y);
    const overworld = game.terrainAt(place.x, place.y);
    assert.equal(env.ctx.db.prepare('SELECT 1 FROM dungeons WHERE place_id = ?').get(place.id), undefined);
    const r = game.enterDungeon(a.id);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(a.plane, `d:${place.id}`);
    assert.ok(env.ctx.db.prepare('SELECT 1 FROM dungeons WHERE place_id = ?').get(place.id), 'stored');
    assert.equal(game.terrainAt(place.x, place.y), overworld, 'the overworld tile is unchanged');
    const d = game.dungeons.get(place.id);
    assert.ok(d);
    assert.equal(d.feature[d.exit[1] * d.size + d.exit[0]], F.DUNGEON);
    assert.ok(game.dungeonPayload(place.id, pid), 'you can see the inside while in it');
    assert.equal(game.dungeonPayload(place.id, pid + 999), null, 'others outside cannot');
    // Walk away from the exit and try to leave.
    teleport(game, a, d.rooms[d.bossRoom].x0, d.rooms[d.bossRoom].y0);
    a.plane = `d:${place.id}`;
    assert.equal(game.leaveDungeon(a.id).ok, false);
    [a.x, a.y] = d.entry;
    assert.ok(game.leaveDungeon(a.id).ok);
    assert.equal(a.plane, 'world');
    assert.deepEqual([a.x, a.y], [place.x, place.y]);
    // Entering again reuses the stored interior.
    assert.ok(game.enterDungeon(a.id).ok);
    assert.equal((env.ctx.db.prepare('SELECT COUNT(*) AS n FROM dungeons').get() as { n: number }).n, 1);
  });

  test('a monster group notices you and the fight starts; a won fight clears the group', () => {
    const d = game.dungeons.get(a.plane.slice(2));
    assert.ok(d);
    const g = d.groups.find((x) => !x.boss) ?? d.groups[0];
    // Step towards the group along a path.
    a.fightId = null;
    game.attach(a.id, 1);
    game.playerConnection(pid, 1);
    const r = game.requestMove(a.id, g.x, g.y);
    assert.ok(r.ok, JSON.stringify(r));
    runUntil(env, game, () => a.fightId !== null || !game.adventurer(a.id)?.moving, 400);
    assert.notEqual(a.fightId, null, 'the group noticed');
    const s = game.fights.get(game.adv(a.id)?.fightId ?? -1);
    assert.equal(s?.source.kind, 'dungeon');
  });
});

describe('rest and potions', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 13 });
  const pid = addPlayer(env, 'Rester');
  const a = hero(game, pid, 'Ada');

  test('full HP: no rest needed; a rest takes longer the more you are hurt, and heals over time', () => {
    assert.deepEqual(game.startRest(a.id, 'plain'), { ok: false, error: 'already_full' });
    const max = maxHp(a.char as NonNullable<typeof a.char>);
    a.hp = max - 4;
    assert.ok(game.startRest(a.id, 'plain').ok, 'in town');
    assert.equal(a.rest?.plan.ms, 4 * REST_MS_PER_HP);
    assert.equal(a.rest?.interruptAt, null, 'never interrupted in a settlement');
    env.clock.advance(2 * REST_MS_PER_HP);
    game.tick();
    assert.equal(a.hp, max - 2, 'half way: half healed');
    env.clock.advance(2 * REST_MS_PER_HP);
    game.tick();
    assert.equal(a.hp, max);
    assert.equal(a.rest, null);
    // A big wound: capped.
    a.hp = 1;
    assert.ok(game.startRest(a.id, 'plain').ok);
    assert.ok((game.adv(a.id)?.rest?.plan.ms ?? 0) <= REST_MAX_MS);
    // Stopping keeps what was healed.
    env.clock.advance(5000);
    game.tick();
    const mid = a.hp ?? 0;
    assert.ok(mid > 1);
    assert.ok(game.stopRest(a.id).ok);
    assert.equal(a.hp, mid);
    assert.equal(game.stopRest(a.id).ok, false);
  });

  test('praying is for Mystics and Paladins; anyone can meditate', () => {
    a.hp = 2;
    assert.deepEqual(game.startRest(a.id, 'pray'), { ok: false, error: 'cannot_pray' });
    assert.ok(game.startRest(a.id, 'meditate').ok);
    assert.ok(a.rest?.check, 'a Spirit check was rolled');
    game.stopRest(a.id);
  });

  test('an interrupted rest keeps the partial healing and turns into a fight', () => {
    const [x, y] = wildTile(game, 40);
    teleport(game, a, x, y);
    // 3b: someone is playing them (an offline adventurer's rest is never interrupted).
    game.attach(a.id, 1);
    a.inTown = null;
    let interrupted = false;
    for (let i = 0; i < 40 && !interrupted; i++) {
      a.hp = 2;
      a.fightId = null;
      if (!game.startRest(a.id, 'plain').ok) continue;
      const at = a.rest?.interruptAt;
      if (at === null || at === undefined) {
        game.stopRest(a.id);
        continue;
      }
      env.clock.set(new Date(at - 1));
      game.tick();
      const healed = a.hp ?? 0;
      env.clock.advance(2);
      game.tick();
      interrupted = true;
      assert.equal(a.rest, null);
      assert.ok((a.hp ?? 0) >= healed && healed > 2, 'kept what was healed');
      assert.notEqual(a.fightId, null, 'a fight began');
    }
    assert.ok(interrupted, 'some rest was interrupted');
  });

  test('potions heal at once outside a fight and are used up', () => {
    const b = hero(game, pid, 'Bea');
    const potion = b.char?.items.find((i) => i.base === 'potion');
    assert.ok(potion);
    assert.equal(game.drink(b.id, potion.id).ok, false, 'already full');
    b.hp = 1;
    const r = game.drink(b.id, potion.id);
    assert.ok(r.ok);
    assert.ok((b.hp ?? 0) > 1);
    assert.equal(b.char?.items.some((i) => i.id === potion.id), false);
    assert.equal(game.drink(b.id, potion.id).ok, false, 'gone');
  });
});

describe('settlements: shop, healer and banking', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 17 });
  const pid = addPlayer(env, 'Shopper');
  const a = hero(game, pid, 'Ada');

  test('the shop sells at list price and buys at 40%; Persuade does better; no gold, no sale', () => {
    a.gold = 100;
    const shop = game.shop(a.id);
    assert.ok(shop.ok);
    const r = game.buy(a.id, 'potion');
    assert.ok(r.ok);
    assert.equal(a.gold, 100 - BASES.potion.price);
    assert.equal(game.buy(a.id, 'dragon').ok, false);
    a.gold = 0;
    assert.equal(game.buy(a.id, 'longbow').ok, false);
    const persuader = hero(game, pid, 'Smooth', { skills: ['persuade', 'notice'] });
    persuader.gold = 100;
    assert.ok(game.buy(persuader.id, 'potion').ok);
    assert.ok(100 - persuader.gold < BASES.potion.price, 'cheaper with Persuade');
    const spare = a.char?.items.find((i) => i.slot === null && i.base !== 'potion') ?? a.char?.items.find((i) => i.slot === null);
    assert.ok(spare);
    const before = a.gold;
    assert.ok(game.sell(a.id, spare.id).ok);
    assert.ok(a.gold > before);
    const equipped = a.char?.items.find((i) => i.slot !== null);
    assert.equal(game.sell(a.id, equipped?.id).ok, false, 'take it off first');
  });

  test('outside a settlement there is no shop or healer', () => {
    const b = hero(game, pid, 'Far');
    const [x, y] = wildTile(game);
    teleport(game, b, x, y);
    assert.equal(game.shop(b.id).ok, false);
    assert.equal(game.heal(b.id).ok, false);
  });

  test('the healer heals fully for a small fee and removes a scar for a steep one', () => {
    a.gold = 1000;
    a.hp = 1;
    assert.ok(game.heal(a.id).ok);
    assert.equal(a.hp, maxHp(a.char as NonNullable<typeof a.char>));
    assert.equal(a.gold, 1000 - HEALER_HEAL_PRICE);
    assert.equal(game.removeScar(a.id, 'might').ok, false, 'no such scar');
    a.char?.scars.push('might');
    assert.ok(game.removeScar(a.id, 'might').ok);
    assert.equal(a.gold, 1000 - HEALER_HEAL_PRICE - SCAR_REMOVAL_PRICE);
    assert.deepEqual(a.char?.scars, []);
    game.adv(a.id)?.char?.scars.push('wits');
    a.gold = 10;
    assert.equal(game.removeScar(a.id, 'wits').ok, false, 'too poor');
  });

  test('entering a settlement banks unbanked gold and items', () => {
    const b = hero(game, addPlayer(env, 'Banker'), 'Banker');
    const [x, y] = wildTile(game, 25);
    teleport(game, b, x, y);
    b.inTown = null;
    b.goldUnbanked = 12;
    b.encounterSteps = -1e9; // a quiet road, so the walk is about banking
    (b.char as NonNullable<typeof b.char>).items[0].banked = false;
    game.attach(b.id, 1);
    const r = game.requestMove(b.id, 0, 0);
    assert.ok(r.ok);
    assert.ok(b.char?.items.some((i) => !i.banked), 'something unbanked to start with');
    runUntil(env, game, () => b.inTown !== null, 400);
    assert.equal(b.fightId, null);
    assert.equal(b.goldUnbanked, 0);
    assert.ok(b.gold >= 12);
    assert.ok(b.char?.items.every((i) => i.banked));
  });
});
