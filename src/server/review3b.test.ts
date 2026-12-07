// Phase 3b review fixes, one test (or more) each: who a fight may pull in,
// a war band fought only once, undiscovered places never named or located,
// site finds once per player and guarded caches, one job per target per
// player (409), road-folk rewards and rows, news rewording on stable text with
// a daily cap and queue pruning, hail range first, and no site walls over a
// grave, a pile, a dropped item or a saved adventurer position.
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { dayOf } from '../rules/jobs.ts';
import { siteGuarded } from '../rules/life.ts';
import type { Entity } from '../rules/life.ts';
import { DAY_MS, bandFormsAt, bandFormsOn } from '../rules/living.ts';
import { ENCOUNTER_GRACE_STEPS, NEWS_REWORD_PER_DAY } from '../rules/tuning.ts';
import { SETTLEMENT_RADIUS } from '../world/regions.ts';
import { generateChunk } from '../world/generate.ts';
import { regionSites } from '../world/sites.ts';
import { chunkOf, isWalkable } from '../world/tiles.ts';
import { createSession } from './auth.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import type { BandRow } from './living.ts';
import { createPublicApp } from './routes-public.ts';
import { addPlayer, hero, wildTile } from './phase2-helpers.ts';
import { call, makeEnv } from './test-helpers.ts';
import type { TestEnv } from './test-helpers.ts';

const SEED = 424242;

function setup() {
  const env = makeEnv();
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 3, openingScenes: false });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  const done = async (): Promise<void> => {
    await game.dm.idle();
    env.cleanup();
  };
  return { env, game, pid, a, done };
}

function standAt(game: Game, a: Adv, x: number, y: number): void {
  game.ensureRing(x, y);
  game.leaveTo(a, 'world', x, y);
}

function online(game: Game, env: TestEnv, name: string): Adv {
  const pid = addPlayer(env, name);
  const a = hero(game, pid, name);
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  return a;
}

function entity(extra: Partial<Entity> & Pick<Entity, 'id' | 'kind' | 'x' | 'y'>): Entity {
  return { name: extra.kind, homeX: extra.x, homeY: extra.y, foes: [], danger: 1, dirX: 1, dirY: 0, nextAt: Number.MAX_SAFE_INTEGER, target: null, looked: new Map(), npcId: null, bandId: null, siteId: null, bornAt: 0, pausedUntil: 0, ...extra };
}

function bandSetup(env: TestEnv, game: Game): BandRow {
  game.living.formBands(0, 0, env.clock().getTime());
  const today = dayOf(env.clock().getTime());
  let day = today + 1;
  while (!bandFormsOn(game.seed, 0, 0, day)) day++;
  env.clock.set(new Date(bandFormsAt(game.seed, 0, 0, day) + 60_000));
  game.living.formBands(0, 0, env.clock().getTime());
  const b = game.living.activeBands()[0];
  assert.ok(b);
  return b;
}

function winFight(game: Game, env: TestEnv, a: Adv): void {
  const f = game.fights.get(a.fightId as number);
  assert.ok(f);
  for (const c of f.combatants) if (c.side === 'foe') c.status = 'dead';
  f.status = 'won';
  game.fights.tick(env.clock().getTime());
}

describe('1. who a fight pulls in', () => {
  test('never an offline adventurer, never one inside settlement grounds; an online one outside is (positive control)', async () => {
    const t = setup();
    try {
      // A wild tile just outside the start settlement, so a tile inside its grounds is within 10.
      let spot: [number, number] | null = null;
      for (let d = SETTLEMENT_RADIUS + 2; d <= SETTLEMENT_RADIUS + 6 && !spot; d++) {
        for (const [x, y] of [[d, 0], [0, d], [-d, 0], [0, -d]]) if (!spot && isWalkable(t.game.terrainAt(x, y)) && !t.game.settlementAt({ x, y, plane: 'world' })) spot = [x, y];
      }
      assert.ok(spot);
      const [x, y] = spot;
      standAt(t.game, t.a, x, y);
      const offline = online(t.game, t.env, 'Away');
      standAt(t.game, offline, x + (x ? 0 : 1), y + (y ? 0 : 1));
      t.game.attach(offline.id, -1);
      const inTown = online(t.game, t.env, 'Towner');
      // Inside the grounds, at their edge nearest the fight.
      let townTile: [number, number] | null = null;
      for (let dy = -10; dy <= 10 && !townTile; dy++) {
        for (let dx = -10; dx <= 10 && !townTile; dx++) {
          const tx = x + dx;
          const ty = y + dy;
          if (isWalkable(t.game.terrainAt(tx, ty)) && t.game.settlementAt({ x: tx, y: ty, plane: 'world' })) townTile = [tx, ty];
        }
      }
      assert.ok(townTile);
      standAt(t.game, inTown, ...townTile);
      assert.ok(t.game.settlementAt(inTown), 'in the start settlement');
      const nearby = online(t.game, t.env, 'Near');
      const nx = x + Math.sign(x) * 2;
      const ny = y + Math.sign(y) * 2;
      if (isWalkable(t.game.terrainAt(nx, ny)) && !t.game.settlementAt({ x: nx, y: ny, plane: 'world' })) standAt(t.game, nearby, nx, ny);
      else standAt(t.game, nearby, x, y);
      assert.ok(Math.max(Math.abs(inTown.x - x), Math.abs(inTown.y - y)) <= 10, 'the town one is within reach');
      assert.ok(t.game.fights.startRoamFight(t.a, x, y, [{ kind: 'wolf', maxHp: 11 }], 1, { kind: 'roam', species: 'wolves', bandId: null, siteId: null }));
      const f = t.game.fights.get(t.a.fightId as number);
      const ids = (f?.combatants ?? []).filter((c) => c.side === 'hero').map((c) => c.advId);
      assert.ok(ids.includes(t.a.id));
      assert.ok(!ids.includes(offline.id), 'offline: never pulled in');
      assert.ok(!ids.includes(inTown.id), 'inside the grounds: not pulled in');
      if (!t.game.settlementAt(nearby)) assert.ok(ids.includes(nearby.id), 'online, outside, near: in it');
      assert.equal(offline.fightId, null);
    } finally {
      await t.done();
    }
  });

  test('an offline adventurer resting is not ambushed', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      t.a.hp = 1;
      assert.ok(t.game.startRest(t.a.id, 'plain').ok);
      assert.ok(t.a.rest);
      t.a.rest.interruptAt = t.env.clock().getTime();
      t.game.attach(t.a.id, -1);
      t.env.clock.advance(100);
      t.game.tick();
      assert.equal(t.a.fightId, null);
    } finally {
      await t.done();
    }
  });
});

describe('2. a war band is fought once', () => {
  test('while its fight runs it is never re-spawned for anyone else, nor raids; broken, it leaves the map for good', async () => {
    const t = setup();
    try {
      const b = bandSetup(t.env, t.game);
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      t.a.encounterSteps = ENCOUNTER_GRACE_STEPS;
      const e = entity({ id: 501, kind: 'band', x, y, bandId: b.id, foes: b.foes, danger: b.danger });
      t.game.life.sim.entities.set(501, e);
      assert.ok(t.game.life.engage(t.a, e));
      assert.deepEqual(t.game.living.bandsNear(0, 0, 1e9), [], 'engaged: not offered to the map again');
      // Its time comes during the fight: no raid until the fight is over.
      t.env.clock.set(new Date(b.arriveAt + 1000));
      t.game.living.resolveDue(t.env.clock().getTime());
      assert.equal(t.game.living.activeRaids().length, 0);
      winFight(t.game, t.env, t.a);
      assert.equal(t.game.living.bandStatus(b.id), 'killed');
      assert.equal([...t.game.life.sim.entities.values()].filter((x2) => x2.bandId === b.id).length, 0);
      t.game.living.resolveDue(t.env.clock().getTime());
      assert.equal(t.game.living.activeRaids().length, 0, 'broken bands never raid');
    } finally {
      await t.done();
    }
  });

  test('a band that already raided is never "broken": a stale fight with it resolves no Break job', async () => {
    const t = setup();
    try {
      const b = bandSetup(t.env, t.game);
      const job = t.game.living.boardJobs({ id: 'x', name: 'There', x: b.tx, y: b.ty }, dayOf(t.env.clock().getTime())).find((j) => j.target.bandId === b.id);
      assert.ok(job);
      t.env.ctx.db.prepare('INSERT INTO jobs_taken (adventurer_id, job_id, type, spec, progress, share, taken_at) VALUES (?, ?, ?, ?, 0, 1, ?)').run(t.a.id, job.id, job.type, JSON.stringify(job), t.env.clock().toISOString());
      t.env.clock.set(new Date(b.arriveAt + 1000));
      t.game.living.resolveDue(t.env.clock().getTime());
      assert.equal(t.game.living.bandStatus(b.id), 'raided');
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      t.a.encounterSteps = ENCOUNTER_GRACE_STEPS;
      assert.ok(t.game.fights.startRoamFight(t.a, x, y, b.foes, b.danger, { kind: 'roam', species: b.species, bandId: b.id, siteId: null }));
      winFight(t.game, t.env, t.a);
      assert.equal(t.game.living.bandStatus(b.id), 'raided', 'still raided, not killed');
      const taken = t.env.ctx.db.prepare('SELECT resolved_at FROM jobs_taken WHERE adventurer_id = ?').get(t.a.id) as { resolved_at: string | null };
      assert.equal(taken.resolved_at, null);
    } finally {
      await t.done();
    }
  });
});

describe('3. undiscovered places are never named or located to a client', () => {
  test('a burnt hamlet nobody found has no marker; bands and news name it only in words; once found, it is named', async () => {
    const t = setup();
    try {
      const b = bandSetup(t.env, t.game);
      const target = t.game.placeInfo(b.targetPlace);
      assert.ok(target && !target.discovered, 'nobody has found the hamlet yet');
      // A band seen on explored ground: no target id or name, only words.
      const pos = t.game.living.bandsNear(0, 0, 1e9)[0];
      standAt(t.game, t.a, ...firstWalkable(t.game, pos.x, pos.y));
      const seen = t.game.living.publicView().bands.find((x) => x.id === b.id);
      if (!t.game.placeInfo(b.targetPlace)?.discovered && seen) {
        assert.equal(seen.targetId, null);
        assert.equal(seen.targetName, null);
        assert.match(String(seen.toward), /^a hamlet (nearby|to the )/);
      }
      const start = t.game.discoveredPlaces().find((p) => p.start);
      assert.ok(start);
      const before = t.game.living.newsAt(start.id);
      assert.ok(before && !before.lines.some((l) => l.includes(target.name)), 'news never names it');
      t.env.clock.set(new Date(b.arriveAt + 1000));
      t.game.living.resolveDue(t.env.clock().getTime());
      if (!t.game.placeInfo(b.targetPlace)?.discovered) {
        assert.equal(t.game.living.publicView().raided.length, 0, 'no marker for an unfound hamlet');
        const news = t.game.living.newsAt(start.id);
        assert.ok(news && !news.lines.some((l) => l.includes(target.name)));
        assert.ok(news && news.lines.some((l) => /a hamlet/.test(l)), 'told in words');
        const job = t.game.living.boardJobs(start, dayOf(t.env.clock().getTime())).find((j) => j.id.includes(':r'));
        if (job) assert.ok(!job.title.includes(target.name) && !job.text.includes(target.name));
      }
      // Found: now it is named and drawn.
      standAt(t.game, t.a, ...firstWalkable(t.game, target.x, target.y));
      assert.ok(t.game.placeInfo(b.targetPlace)?.discovered);
      assert.equal(t.game.living.publicView().raided[0]?.name, target.name);
    } finally {
      await t.done();
    }
  });
});

function firstWalkable(game: Game, x: number, y: number): [number, number] {
  game.ensureRing(x, y);
  for (let r = 0; r < 10; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (isWalkable(game.terrainAt(x + dx, y + dy))) return [x + dx, y + dy];
  throw new Error('nowhere to stand');
}

describe('4. site finds', () => {
  test('a cache pays once per player (a second adventurer of the same player gets nothing; another player does)', async () => {
    const t = setup();
    try {
      const day = dayOf(t.env.clock().getTime());
      const cave = (t.env.ctx.db.prepare("SELECT id FROM places WHERE kind IN ('cave', 'wreck')").all() as Array<{ id: string }>).find((c) => !siteGuarded(SEED, c.id, day));
      assert.ok(cave, 'an unguarded cache today');
      const alt = hero(t.game, t.pid, 'Alt');
      t.game.sites.onArrive(t.a, cave.id);
      const g = alt.goldUnbanked;
      t.game.sites.onArrive(alt, cave.id);
      assert.equal(alt.goldUnbanked, g, 'same player: nothing more');
      const other = online(t.game, t.env, 'Other');
      const g2 = other.goldUnbanked;
      t.game.sites.onArrive(other, cave.id);
      assert.ok(other.goldUnbanked > g2, 'another player: their own find');
    } finally {
      await t.done();
    }
  });

  test('a guarded cache pays only after that day’s guardian is beaten', async () => {
    const t = setup();
    try {
      const caves = t.env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind IN ('cave', 'wreck')").all() as Array<{ id: string; x: number; y: number }>;
      let cave: { id: string; x: number; y: number } | null = null;
      for (let d = 0; d < 30 && !cave; d++) {
        const day = dayOf(t.env.clock().getTime());
        cave = caves.find((c) => siteGuarded(SEED, c.id, day)) ?? null;
        if (!cave) t.env.clock.advance(DAY_MS);
      }
      assert.ok(cave);
      const [x, y] = firstWalkable(t.game, cave.x, cave.y);
      standAt(t.game, t.a, x, y);
      const g = t.a.goldUnbanked;
      t.game.sites.onArrive(t.a, cave.id);
      assert.equal(t.a.goldUnbanked, g, 'guarded: nothing yet');
      assert.equal(t.game.sites.found(t.a.id, cave.id), false);
      t.a.encounterSteps = ENCOUNTER_GRACE_STEPS;
      assert.ok(t.game.fights.startRoamFight(t.a, x, y, [{ kind: 'boar', maxHp: 14 }], 1, { kind: 'roam', species: 'bear', bandId: null, siteId: cave.id }));
      winFight(t.game, t.env, t.a);
      assert.ok(t.a.goldUnbanked > g, 'beaten: the cache pays the winner standing by it');
      assert.ok(t.game.sites.found(t.a.id, cave.id));
    } finally {
      await t.done();
    }
  });
});

describe('5. one job per target per player', () => {
  test('a second Break job on the same band (another board, another adventurer of the player) is refused with 409', async () => {
    const t = setup();
    const server: Server = await new Promise((resolve) => {
      const s = createPublicApp(t.env.ctx, { game: t.game }).listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const b = bandSetup(t.env, t.game);
      // The band's own target hamlet posts its bounty.
      const target = t.game.placeInfo(b.targetPlace);
      assert.ok(target);
      const [hx, hy] = firstWalkable(t.game, target.x, target.y);
      standAt(t.game, t.a, hx, hy);
      const board = t.game.jobs.boardAt(t.a);
      const job = board?.jobs.find((j) => j.target.bandId === b.id);
      assert.ok(job);
      assert.ok(t.game.jobs.take(t.a.id, job.id).ok);
      const alt = hero(t.game, t.pid, 'Alt');
      standAt(t.game, alt, hx, hy);
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const r = await call(base, 'POST', `/api/adventurers/${alt.id}/jobs`, { cookie: createSession(t.env.ctx, t.pid), json: { job: job.id } });
      assert.equal(r.status, 409);
      assert.equal(r.body.error, 'duplicate_target');
      // Another player may.
      const other = online(t.game, t.env, 'Other');
      standAt(t.game, other, hx, hy);
      assert.ok(t.game.jobs.take(other.id, job.id).ok);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await t.done();
    }
  });
});

describe('6. road folk', () => {
  test('rows only on a hail (not from the DM scene); one road-folk reward per adventurer per day; rows nobody knows are pruned when the roamer goes', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      const count = (): number => Number((t.env.ctx.db.prepare('SELECT COUNT(*) AS n FROM npcs WHERE place_id IS NULL').get() as { n: number }).n);
      t.game.life.sim.entities.set(601, entity({ id: 601, kind: 'merchant', name: 'Odo Pike, merchant', x, y: y + 1 }));
      t.game.life.sim.entities.set(602, entity({ id: 602, kind: 'pilgrim', name: 'Nan Sedge, pilgrim', x: x + 1, y }));
      t.game.dm.sceneText(t.a, [t.a], null, false);
      assert.equal(count(), 0, 'building the DM scene makes no rows');
      const h1 = t.game.life.hail(t.a.id, 601);
      const h2 = t.game.life.hail(t.a.id, 602);
      assert.ok(h1.ok && h2.ok);
      assert.equal(count(), 2);
      const pass = { stat: 'wits', skill: 'persuade', difficulty: 'normal', dc: 12, rolls: [20], kept: 20, bonus: 0, total: 20, passed: true };
      const st = (): never => ({ speaker: t.a, members: [t.a], placeId: null, checks: [{ r: { ...pass }, used: false }], npcId: null }) as never;
      const r1 = t.game.dm.exec('talk_effect', { kind: 'reward', npc_id: h1.ok ? h1.npc.id : 0, lead_id: null, job_id: null, service: null }, st());
      assert.ok(r1.ok, r1.text);
      const r2 = t.game.dm.exec('talk_effect', { kind: 'reward', npc_id: h2.ok ? h2.npc.id : 0, lead_id: null, job_id: null, service: null }, st());
      assert.equal(r2.ok, false, 'a second road-folk reward the same day is refused');
      t.env.clock.advance(DAY_MS + 1000);
      const r3 = t.game.dm.exec('talk_effect', { kind: 'reward', npc_id: h2.ok ? h2.npc.id : 0, lead_id: null, job_id: null, service: null }, st());
      assert.ok(r3.ok, 'a day later: one more');
      // A third, hailed and never spoken to, walks off: its row goes; the two with a history stay.
      t.game.life.sim.entities.set(603, entity({ id: 603, kind: 'traveller', name: 'Wat Hook, traveller', x, y: y - 1 }));
      assert.ok(t.game.life.hail(t.a.id, 603).ok);
      assert.equal(count(), 3);
      standAt(t.game, t.a, x + 500, y);
      t.env.clock.advance(100);
      t.game.life.tick(t.env.clock().getTime());
      assert.equal(count(), 2);
    } finally {
      await t.done();
    }
  });
});

describe('7. news rewording', () => {
  test('only stable text is reworded (relative times are added on reading), at most NEWS_REWORD_PER_DAY a day, and old finished queue rows are pruned', async () => {
    const t = setup();
    try {
      const b = bandSetup(t.env, t.game);
      const start = t.game.discoveredPlaces().find((p) => p.start);
      assert.ok(start);
      const n1 = t.game.living.newsAt(b.targetPlace);
      t.env.clock.advance(3 * 3_600_000);
      const n2 = t.game.living.newsAt(b.targetPlace);
      assert.ok(n1 && n2);
      assert.deepEqual(n1.stable, n2.stable, 'three hours on: the same text to reword');
      assert.notDeepEqual(n1.lines, n2.lines, 'only the times moved');
      assert.ok(n1.stable.every((l) => !/ago|due|within/.test(l)));
      let queued = 0;
      for (let i = 0; i < NEWS_REWORD_PER_DAY + 5; i++) if (t.game.naming.queueNews(`p${i}`, 'Somewhere', 1, [`line ${i}`])) queued++;
      assert.equal(queued, NEWS_REWORD_PER_DAY, 'capped for the day');
      // Old finished rows go; pending ones stay.
      const old = new Date(t.env.clock().getTime() - 8 * DAY_MS).toISOString();
      t.env.ctx.db.prepare("INSERT INTO ai_queue (kind, target, status, next_at, created_at) VALUES ('job', 'old-done', 'done', ?, ?)").run(old, old);
      t.env.ctx.db.prepare("INSERT INTO ai_queue (kind, target, status, next_at, created_at) VALUES ('job', 'old-pending', 'pending', ?, ?)").run(old, old);
      assert.equal(t.game.naming.pruneQueue(), 1);
      assert.ok(t.env.ctx.db.prepare("SELECT 1 FROM ai_queue WHERE target = 'old-pending'").get());
      void start;
    } finally {
      await t.done();
    }
  });
});

describe('8. hail', () => {
  test('out of range (or no such thing) is a generic "too far", never what it is', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      t.game.life.sim.entities.set(701, entity({ id: 701, kind: 'wolves', x: x + 10, y }));
      const far = t.game.life.hail(t.a.id, 701);
      const none = t.game.life.hail(t.a.id, 9999);
      assert.deepEqual(far, none);
      assert.ok(!far.ok && far.error === 'too_far' && !/wol/i.test(far.message ?? ''));
    } finally {
      await t.done();
    }
  });
});

describe('9. no site walls over graves, piles, dropped items or saved positions', () => {
  test('a site whose walls would cover a grave is left out at boot; the others are added', async () => {
    const env = makeEnv();
    try {
      const g1 = new Game(env.ctx, { seed: SEED, rngSeed: 1, openingScenes: false });
      const pid = addPlayer(env, 'Old');
      const a = hero(g1, pid, 'Old');
      const site = regionSites(SEED, 0, 0).find((s) => s.buildings.length > 0);
      assert.ok(site);
      g1.ensureRing(site.x, site.y);
      const db = env.ctx.db;
      // A pre-3b world is a pre-4a one too: no factions yet (their holdings point at sites).
      for (const t of ['faction_holdings', 'faction_relations', 'standing_log', 'standing', 'factions', 'region_factions']) db.prepare(`DELETE FROM ${t}`).run();
      db.prepare("DELETE FROM npcs WHERE place_id LIKE '%\\_s%' ESCAPE '\\'").run();
      db.prepare("DELETE FROM places WHERE id LIKE '%\\_s%' ESCAPE '\\'").run();
      for (const c of db.prepare('SELECT cx, cy FROM chunks').all() as Array<{ cx: number; cy: number }>) {
        const old = generateChunk(SEED, c.cx, c.cy, { sites: false });
        db.prepare('UPDATE chunks SET terrain = ?, feature = ?, sites = 0 WHERE cx = ? AND cy = ?').run(old.terrain, old.feature, c.cx, c.cy);
      }
      db.prepare('UPDATE regions SET sites = 0').run();
      // A grave right where the first building's corner wall would go.
      const wall = site.buildings[0];
      db.prepare("INSERT INTO graves (adventurer_id, plane, x, y, name, calling, level, deeds, gold, died_at) VALUES (?, 'world', ?, ?, 'Old', 'Warrior', 1, '{}', 0, ?)").run(a.id, wall.x0, wall.y0, env.clock().toISOString());
      const g2 = new Game(env.ctx, { seed: SEED, rngSeed: 2, openingScenes: false });
      assert.equal(g2.placeInfo(site.id), null, 'left out');
      const before = generateChunk(SEED, chunkOf(wall.x0), chunkOf(wall.y0), { sites: false });
      assert.equal(g2.terrainAt(wall.x0, wall.y0), before.terrain[((wall.y0 % 32) + 32) % 32 * 32 + (((wall.x0 % 32) + 32) % 32)], 'the grave tile is as it was');
      const others = regionSites(SEED, 0, 0).filter((s) => s.id !== site.id);
      assert.ok(others.some((s) => g2.placeInfo(s.id)), 'the other sites are added');
    } finally {
      env.cleanup();
    }
  });
});
