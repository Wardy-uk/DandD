// Phase 3b on the live game: sites in play (hamlets as small settlements,
// services per place, site finds), the backfill of a world made before 3b,
// roamers (spawn near, parked when nobody is near, contact starts a normal
// fight, road folk can be hailed), happenings (placed, reached, template at
// the cap, options through the engine), bands and raids over an anchored
// clock (march, raid, services shut, revenge work, recovery, a broken band is
// news and resolves its Clear jobs), news, the 3a gaps and the admin route.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeTransport } from '../ai/fake.ts';
import { record } from '../ai/ledger.ts';
import { writeSettings } from '../ai/settings.ts';
import type { Rng } from '../rules/dice.ts';
import { dayOf } from '../rules/jobs.ts';
import { DAY_MS, bandFormsAt, bandFormsOn } from '../rules/living.ts';
import { ENCOUNTER_GRACE_STEPS, RAID_RECOVER_MS } from '../rules/tuning.ts';
import { generateChunk } from '../world/generate.ts';
import { regionSites } from '../world/sites.ts';
import { CHUNK, chunkOf, isWalkable } from '../world/tiles.ts';
import { createAdminApp } from './routes-admin.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, hero, teleport, wildTile } from './phase2-helpers.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';
import type { TestEnv } from './test-helpers.ts';

const SEED = 424242;
const HIGH: Rng = { next: () => 0.999, state: () => 1 };

function setup(opts: { ai?: boolean } = {}) {
  const env = makeEnv();
  const fake = fakeTransport();
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 3, aiTransport: opts.ai ? fake : null });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  /** Lets any narration still running finish before the database closes. */
  const done = async (): Promise<void> => {
    await game.dm.idle();
    env.cleanup();
  };
  return { env, game, fake, pid, a, done };
}

/** A hamlet of region (0, 0) that is in the places table, and a walkable tile in its grounds. */
function hamletOf(game: Game): { id: string; x: number; y: number; name: string } {
  const h = regionSites(game.seed, 0, 0).find((p) => p.kind === 'hamlet' && game.placeInfo(p.id));
  assert.ok(h, 'region (0, 0) has a hamlet');
  game.ensureRing(h.x, h.y);
  return { id: h.id, x: h.x, y: h.y, name: game.placeInfo(h.id)?.name ?? h.name };
}

function standAt(game: Game, a: Adv, x: number, y: number): void {
  game.ensureRing(x, y);
  game.leaveTo(a, 'world', x, y);
}

function lines(game: Game, a: Adv): string[] {
  return game.dm.history(a.id, null, 100).lines.map((l) => `${l.kind}:${l.text}`);
}

describe('sites in play', () => {
  test('every region holds its sites in the places table; hamlets are small settlements (a trader and notices, nothing else)', async () => {
    const t = setup();
    try {
      const kinds = (t.env.ctx.db.prepare('SELECT DISTINCT kind FROM places WHERE rx = 0 AND ry = 0').all() as Array<{ kind: string }>).map((r) => r.kind);
      assert.ok(kinds.includes('settlement') && kinds.includes('hamlet'), kinds.join());
      const h = hamletOf(t.game);
      standAt(t.game, t.a, h.x, h.y);
      const town = t.game.settlementAt(t.a);
      assert.equal(town?.kind, 'hamlet');
      assert.deepEqual(t.game.servicesAt(town as { kind: string }), ['shop', 'board']);
      assert.equal(t.game.townCheck(t.a.id, 'shop').ok, true, 'the trader deals');
      const healer = t.game.townCheck(t.a.id, 'healer');
      assert.equal(healer.ok, false);
      assert.equal(!healer.ok && healer.error, 'no_service');
      assert.equal(t.game.heal(t.a.id).ok, false, 'no healer, so no healing');
      const shop = t.game.shop(t.a.id);
      assert.ok(shop.ok && (shop.shop.services as string[]).join() === 'shop,board');
      const board = t.game.jobs.boardAt(t.a);
      assert.ok(board && board.jobs.length >= 2 && board.jobs.every((j) => j.type === 'bounty' || j.type === 'gather' || j.id.includes(':b') || j.id.includes(':r')), 'a hamlet board: two notices');
      const sheet = t.game.sheet(t.a.id) as { settlement: { kind: string; services: string[]; r: number } };
      assert.equal(sheet.settlement.kind, 'hamlet');
      assert.deepEqual(sheet.settlement.services, ['shop', 'board']);
      // The hamlet's people: a trader and a headman among them.
      const folk = t.game.npcs.ensure(h.id);
      assert.ok(folk.some((n) => n.role === 'shopkeeper' && n.traits.title === 'trader'));
      assert.ok(folk.some((n) => n.role === 'board_keeper' && n.traits.title === 'headman'));
    } finally {
      await t.done();
    }
  });

  test('the Town button data follows you: leaving a settlement sends a sheet with no settlement (3a gap: 54 tiles out of town)', async () => {
    const t = setup();
    try {
      assert.ok((t.game.sheet(t.a.id) as { settlement: unknown }).settlement, 'in the start settlement');
      const sheets: unknown[] = [];
      t.game.onEvent((e) => {
        if (e.to === 'player' && e.msg.t === 'sheet') sheets.push((e.msg.sheet as { settlement: unknown }).settlement);
      });
      const [x, y] = wildTile(t.game, 40);
      standAt(t.game, t.a, x, y);
      assert.equal((t.game.sheet(t.a.id) as { settlement: unknown }).settlement, null);
      assert.ok(sheets.includes(null), 'a sheet without the settlement went out when you left');
    } finally {
      await t.done();
    }
  });

  test('a cave holds a cache, once per adventurer; a stone circle a piece of lore and a lead', async () => {
    const t = setup();
    try {
      // A cache with no guardian today (a guarded one waits for its guardian: review3b.test.ts).
      const cave = (t.game.ctx.db.prepare("SELECT id FROM places WHERE kind IN ('cave', 'wreck')").all() as Array<{ id: string }>).find((c) => !t.game.sites.guarded(c.id));
      assert.ok(cave);
      const gold = t.a.goldUnbanked;
      t.game.sites.onArrive(t.a, cave.id);
      assert.ok(t.a.goldUnbanked > gold, 'gold from the cache');
      assert.ok(t.game.sites.found(t.a.id, cave.id));
      const again = t.a.goldUnbanked;
      t.game.sites.onArrive(t.a, cave.id);
      assert.equal(t.a.goldUnbanked, again, 'only once');
      const lore = t.game.ctx.db.prepare("SELECT id FROM places WHERE kind IN ('stones', 'gallows') LIMIT 1").get() as { id: string } | undefined;
      if (lore) {
        const xp = t.a.xp;
        t.game.sites.onArrive(t.a, lore.id);
        assert.ok(t.a.xp > xp);
        assert.ok(lines(t.game, t.a).some((l) => l.startsWith('system:')));
      }
    } finally {
      await t.done();
    }
  });
});

describe('a world made before 3b gets its sites at boot', () => {
  test('stored chunks are patched and proved, their sites listed; chunks not made yet are born with theirs', async () => {
    const env = makeEnv();
    try {
      const g1 = new Game(env.ctx, { seed: SEED, rngSeed: 1 });
      const pid = addPlayer(env, 'Old');
      hero(g1, pid, 'Old');
      // Turn the world back into a pre-3b one: no site rows, chunks as they were drawn then.
      const db = env.ctx.db;
      // A pre-3b world is a pre-4a one too: no factions yet (their holdings point at sites).
      for (const t of ['faction_holdings', 'faction_relations', 'standing_log', 'standing', 'factions', 'region_factions']) db.prepare(`DELETE FROM ${t}`).run();
      db.prepare("DELETE FROM npcs WHERE place_id LIKE '%\\_s%' ESCAPE '\\'").run();
      db.prepare("DELETE FROM places WHERE id LIKE '%\\_s%' ESCAPE '\\'").run();
      const chunks = db.prepare('SELECT cx, cy FROM chunks').all() as Array<{ cx: number; cy: number }>;
      for (const c of chunks) {
        const old = generateChunk(SEED, c.cx, c.cy, { sites: false });
        db.prepare('UPDATE chunks SET terrain = ?, feature = ?, sites = 0 WHERE cx = ? AND cy = ?').run(old.terrain, old.feature, c.cx, c.cy);
      }
      db.prepare('UPDATE regions SET sites = 0').run();
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM places WHERE kind = 'hamlet'").get() as { n: number }).n, 0);
      const g2 = new Game(env.ctx, { seed: SEED, rngSeed: 2 });
      const sites = regionSites(SEED, 0, 0);
      const listed = sites.filter((s) => g2.placeInfo(s.id));
      assert.equal(listed.length, sites.length, 'every site of region (0, 0) listed again');
      for (const s of sites) {
        if (!g2.isGenerated(chunkOf(s.x), chunkOf(s.y))) continue;
        assert.ok(isWalkable(g2.terrainAt(s.x, s.y)), `${s.id}: its entrance is open ground in the stored chunk`);
      }
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE sites = 0').get() as { n: number }).n, 0);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM regions WHERE sites = 0').get() as { n: number }).n, 0);
      // A second boot changes nothing.
      const before = db.prepare('SELECT COUNT(*) AS n FROM places').get() as { n: number };
      new Game(env.ctx, { seed: SEED, rngSeed: 3 });
      assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM places').get(), before);
      assert.equal(CHUNK, 32);
    } finally {
      env.cleanup();
    }
  });
});

describe('roamers on the live game', () => {
  test('they appear near an online adventurer in the open, and are parked when the player goes', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 60);
      standAt(t.game, t.a, x, y);
      t.a.encounterSteps = ENCOUNTER_GRACE_STEPS;
      for (let i = 0; i < 80; i++) {
        t.env.clock.advance(100);
        t.game.life.tick(t.env.clock().getTime());
      }
      assert.ok(t.game.life.sim.entities.size > 0, 'roamers about');
      const seen = t.game.life.visibleTo(t.a);
      assert.ok(Array.isArray(seen.entities));
      t.game.attach(t.a.id, -1);
      t.env.clock.advance(100);
      t.game.life.tick(t.env.clock().getTime());
      assert.equal(t.game.life.sim.entities.size, 0, 'nobody online: nothing simulated');
    } finally {
      await t.done();
    }
  });

  test('a hostile roamer that reaches you starts a normal fight (source roam) through FightManager', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 60);
      standAt(t.game, t.a, x, y);
      const e = t.game.life.sim.entities;
      const sim = t.game.life.sim;
      // Put wolves right beside the adventurer.
      const now = t.env.clock().getTime();
      const wolves = { id: 999, kind: 'wolves' as const, name: 'wolves', x: x + 1, y, homeX: x + 1, homeY: y, foes: [{ kind: 'wolf', maxHp: 11 }], danger: 1, dirX: 1, dirY: 0, nextAt: 0, target: null, looked: new Map(), npcId: null, bandId: null, siteId: null, bornAt: now, pausedUntil: 0 };
      if (!isWalkable(t.game.terrainAt(x + 1, y))) wolves.x = x;
      e.set(999, wolves);
      t.a.encounterSteps = ENCOUNTER_GRACE_STEPS;
      assert.ok(t.game.life.engage(t.a, wolves));
      assert.notEqual(t.a.fightId, null);
      const f = t.game.fights.get(t.a.fightId as number);
      assert.equal(f?.source.kind, 'roam');
      assert.equal(sim.entities.has(999), false, 'its fighters are in the fight, not on the map');
      // Deer never start one.
      const deer = { ...wolves, id: 1000, kind: 'deer' as const, foes: [] };
      assert.equal(t.game.life.engage(t.a, deer), false);
    } finally {
      await t.done();
    }
  });

  test('road folk can be hailed from close by: an NPC row (no place), and the DM path can use them', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      const now = t.env.clock().getTime();
      const folk = { id: 77, kind: 'merchant' as const, name: 'Odo Pike, merchant', x, y: y + 1, homeX: x, homeY: y + 1, foes: [], danger: 1, dirX: 1, dirY: 0, nextAt: now + 99999, target: null, looked: new Map(), npcId: null, bandId: null, siteId: null, bornAt: now, pausedUntil: 0 };
      t.game.life.sim.entities.set(77, folk);
      const far = t.game.life.hail(t.a.id, 12345);
      assert.equal(far.ok, false);
      const r = t.game.life.hail(t.a.id, 77);
      assert.ok(r.ok);
      assert.equal(r.npc.name, 'Odo Pike');
      assert.equal(r.npc.title, 'merchant');
      const row = t.game.npcs.get(r.npc.id);
      assert.equal(row?.placeId, null);
      assert.deepEqual(t.game.life.npcPosition(r.npc.id), [x, y + 1]);
      // "Who is around?" lists them (templates: no AI here).
      assert.match(t.game.dm.peopleText(t.a, [row as NonNullable<typeof row>]), /Odo Pike the merchant/);
      assert.equal(t.game.npcs.publicAll().some((n) => n.id === r.npc.id), false, 'road folk are drawn as roamers, not as settlement NPCs');
    } finally {
      await t.done();
    }
  });
});

describe('happenings', () => {
  test('placed on the map, reached, a template scene with its options; choosing one resolves through the engine, once', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      t.game.rng = HIGH;
      let h = t.game.happenings.create(t.a, x, y);
      for (let i = 0; i < 40 && h.facts.kind !== 'cart'; i++) {
        t.game.happenings.tick(t.env.clock().getTime() + 99 * 60_000); // expire it
        h = t.game.happenings.create(t.a, x, y);
      }
      assert.equal(t.game.happenings.choose(t.a.id, h.id, 'help').ok, false, 'not reached yet');
      t.game.happenings.onStep(t.a);
      assert.ok(h.reached);
      await t.game.dm.idle();
      assert.ok(lines(t.game, t.a).some((l) => l.startsWith('dm:') && l.includes(h.facts.options[0].label)), 'the template names the options');
      const gold = t.a.goldUnbanked;
      const r = t.game.happenings.choose(t.a.id, h.id, h.facts.options[0].id);
      assert.ok(r.ok);
      if (h.facts.kind === 'cart') assert.ok(t.a.goldUnbanked > gold, 'a passed check paid from the tables');
      assert.equal(t.game.happenings.choose(t.a.id, h.id, 'leave').ok, false, 'once only');
      assert.equal(t.game.happenings.choose(t.a.id, h.id, 'bogus').ok, false);
    } finally {
      await t.done();
    }
  });

  test('at the cap the scene is a template (no AI call, a skipped_budget row), and the options still work', async () => {
    const t = setup({ ai: true });
    try {
      await t.game.dm.idle();
      const before = t.fake.requests.length;
      writeSettings(t.env.ctx.db, { capGbp: 0.01 }, t.env.clock().toISOString());
      record(t.env.ctx.db, t.env.clock(), { feature: 'test', playerId: null, adventurerId: null, model: 'claude-sonnet-5-5', tokens: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 }, costUsd: 1, outcome: 'ok', fallback: false });
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      const h = t.game.happenings.create(t.a, x, y);
      t.game.happenings.onStep(t.a);
      await t.game.dm.idle();
      assert.equal(t.fake.requests.length, before, 'no AI call at the cap');
      const skipped = t.env.ctx.db.prepare("SELECT COUNT(*) AS n FROM ai_ledger WHERE feature = 'scene_happening' AND outcome = 'skipped_budget'").get() as { n: number };
      assert.equal(Number(skipped.n), 1);
      assert.ok(lines(t.game, t.a).some((l) => l.startsWith('dm:')));
      assert.ok(t.game.happenings.choose(t.a.id, h.id, 'leave').ok);
    } finally {
      await t.done();
    }
  });

  test('typed words choose an option when there is no AI', async () => {
    const t = setup();
    try {
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      const h = t.game.happenings.create(t.a, x, y);
      t.game.happenings.onStep(t.a);
      await t.game.dm.idle();
      t.game.dm.say(t.a.id, 'Not my problem, I walk on.', null);
      await t.game.dm.idle();
      assert.equal(t.game.happenings.of(t.a.id), null, 'chosen: leave');
      assert.ok(lines(t.game, t.a).some((l) => l === 'system:Ada leaves it be.'));
      assert.equal(h.done, true);
    } finally {
      await t.done();
    }
  });
});

describe('bands and raids over real days (anchored clock)', () => {
  function firstBandDay(game: Game, rx: number, ry: number, from: number): number {
    for (let d = from; d < from + 200; d++) if (bandFormsOn(game.seed, rx, ry, d)) return d;
    throw new Error('no band day');
  }

  function bandSetup(env: TestEnv, game: Game) {
    const today = dayOf(env.clock().getTime());
    // First look at the region today (it starts counting from here).
    game.living.formBands(0, 0, env.clock().getTime());
    const day = firstBandDay(game, 0, 0, today + 1);
    const at = bandFormsAt(game.seed, 0, 0, day);
    env.clock.set(new Date(at + 60_000));
    game.living.formBands(0, 0, env.clock().getTime());
    const b = game.living.activeBands()[0];
    assert.ok(b, 'a band formed on its day');
    return b;
  }

  test('a band forms, marches on a hamlet (on the map and in the news, with a bounty), and raids it if nobody stops it; the hamlet is scarred, then recovers', async () => {
    const t = setup();
    try {
      const b = bandSetup(t.env, t.game);
      const target = t.game.placeInfo(b.targetPlace);
      assert.equal(target?.kind, 'hamlet');
      assert.ok(b.arriveAt > b.formedAt + DAY_MS - 1, 'it takes at least a day');
      const view = t.game.living.publicView();
      assert.ok(Array.isArray(view.bands));
      // The bounty is posted on the start settlement's board (it is near), and the news says it.
      const startTown = t.game.settlementAt(t.a);
      assert.ok(startTown);
      const jobs = t.game.living.boardJobs(startTown as { id: string; name: string; x: number; y: number }, dayOf(t.env.clock().getTime()));
      const bounty = jobs.find((j) => j.target.bandId === b.id);
      if (Math.hypot(b.tx - (startTown as { x: number }).x, b.ty - (startTown as { y: number }).y) <= 220) assert.ok(bounty, 'a bounty on the band');
      const news = t.game.living.newsAt(b.targetPlace);
      assert.ok(news && news.lines.some((l) => l.includes(b.name)), 'the target hears of it');
      // Nobody stops it.
      const folkBefore = t.game.npcs.ensure(b.targetPlace).filter((n) => n.alive).length;
      t.env.clock.set(new Date(b.arriveAt + 1000));
      t.game.living.resolveDue(t.env.clock().getTime());
      assert.equal(t.game.living.activeBands().length, 0);
      const folkAfter = t.game.npcs.ensure(b.targetPlace).filter((n) => n.alive).length;
      assert.ok(folkAfter < folkBefore, 'some of its people really died');
      assert.ok(folkAfter > 0 || folkBefore === 1, 'someone lived to tell it');
      const shut = t.game.living.shutReason(b.targetPlace);
      assert.match(shut ?? '', /Burnt out/);
      standAt(t.game, t.a, target!.x, target!.y);
      const tc = t.game.townCheck(t.a.id, 'shop');
      assert.equal(!tc.ok && tc.error, 'service_shut', 'services closed');
      const raids = t.game.living.activeRaids();
      assert.equal(raids.length, 1);
      assert.ok(t.game.living.publicView().raided.some((r) => r.placeId === b.targetPlace), 'shown burnt on the map');
      // Revenge work near here, and a lead from the survivors when the band came out of somewhere.
      const revenge = t.game.living.boardJobs({ id: 'x', name: 'Somewhere', x: target!.x, y: target!.y }, dayOf(t.env.clock().getTime())).filter((j) => j.id.includes(':r'));
      assert.equal(revenge.length, 1);
      assert.equal(revenge[0].type, 'bounty');
      if (b.originPlace) assert.ok((t.game.ctx.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE place_id = ? AND text LIKE ?').get(b.originPlace, 'Survivors%') as { n: number }).n >= 1);
      const ev = t.game.living.eventsNear(0, 0, t.env.clock().getTime()).map((e) => e.kind);
      assert.ok(ev.includes('raid') && ev.includes('band'));
      // It rebuilds.
      t.env.clock.set(new Date(b.arriveAt + RAID_RECOVER_MS + 1000));
      assert.equal(t.game.living.shutReason(b.targetPlace), null, 'rebuilt: services open again');
      assert.equal(t.game.living.activeRaids().length, 0);
      const rebuilt = t.game.living.newsAt(t.game.settlementAt(t.a)?.id ?? b.targetPlace);
      assert.ok(rebuilt && rebuilt.lines.some((l) => /rebuilt/.test(l)));
    } finally {
      await t.done();
    }
  });

  test('a band broken in a fight stops: no raid, it is news, and Clear jobs on it resolve for every holder', async () => {
    const t = setup();
    try {
      const b = bandSetup(t.env, t.game);
      // Someone holds the bounty on it (taken at a board earlier).
      const start = t.game.discoveredPlaces().find((p) => p.start);
      assert.ok(start);
      const job = t.game.living.boardJobs({ id: start.id, name: start.name, x: b.tx, y: b.ty }, dayOf(t.env.clock().getTime())).find((j) => j.target.bandId === b.id);
      assert.ok(job, 'a bounty on the band near its target');
      const holder = hero(t.game, t.pid, 'Kes');
      t.env.ctx.db.prepare('INSERT INTO jobs_taken (adventurer_id, job_id, type, spec, progress, share, taken_at) VALUES (?, ?, ?, ?, 0, 1, ?)').run(holder.id, job.id, job.type, JSON.stringify(job), t.env.clock().toISOString());
      const [x, y] = wildTile(t.game, 50);
      standAt(t.game, t.a, x, y);
      t.a.encounterSteps = ENCOUNTER_GRACE_STEPS;
      assert.ok(t.game.fights.startRoamFight(t.a, x, y, b.foes, b.danger, { kind: 'roam', species: b.species, bandId: b.id, siteId: null }));
      const f = t.game.fights.get(t.a.fightId as number);
      assert.ok(f);
      for (const c of f.combatants) if (c.side === 'foe') c.status = 'dead';
      f.status = 'won';
      t.game.fights.tick(t.env.clock().getTime());
      assert.equal(t.game.living.activeBands().length, 0, 'stopped');
      t.env.clock.set(new Date(b.arriveAt + 1000));
      t.game.living.resolveDue(t.env.clock().getTime());
      assert.equal(t.game.living.activeRaids().length, 0, 'no raid');
      const ev = t.game.living.eventsNear(0, 0, t.env.clock().getTime());
      assert.ok(ev.some((e) => e.kind === 'band_killed' && e.text.includes('Ada')));
      assert.equal((t.game.ctx.db.prepare('SELECT status FROM bands WHERE id = ?').get(b.id) as { status: string }).status, 'killed');
      const taken = t.env.ctx.db.prepare('SELECT resolved_at, share FROM jobs_taken WHERE adventurer_id = ?').get(holder.id) as { resolved_at: string | null; share: number };
      assert.ok(taken.resolved_at, 'the Clear resolved for a holder who was not in the fight');
      assert.equal(taken.share, 0.25);
    } finally {
      await t.done();
    }
  });

  test('coming back after days away finds what happened (bounded catch-up), and bands stay bounded per region', async () => {
    const t = setup();
    try {
      const now = t.env.clock().getTime();
      t.game.living.formBands(0, 0, now);
      t.env.clock.set(new Date(now + 30 * DAY_MS));
      t.game.living.formBands(0, 0, t.env.clock().getTime());
      assert.ok(t.game.living.activeBands().filter((b) => b.rx === 0 && b.ry === 0).length <= 1, 'at most one active band in a region');
      const total = (t.game.ctx.db.prepare('SELECT COUNT(*) AS n FROM bands').get() as { n: number }).n;
      assert.ok(total >= 1, 'something happened while away');
      assert.ok(total <= 14, 'catch-up is bounded (14 days back at most)');
    } finally {
      await t.done();
    }
  });
});

describe('the 3a gaps', () => {
  test('a brand-new adventurer gets an opening scene (template without the AI)', async () => {
    const t = setup();
    try {
      await t.game.dm.idle();
      const story = lines(t.game, t.a);
      assert.ok(story.some((l) => l.startsWith('dm:') && /Tap the map to walk/.test(l)), story.join(' | '));
    } finally {
      await t.done();
    }
  });

  test('a brand-new adventurer gets a DM opening when the budget allows', async () => {
    const t = setup({ ai: true });
    try {
      await t.game.dm.idle();
      assert.ok(t.env.ctx.db.prepare("SELECT 1 FROM ai_ledger WHERE feature = 'scene_opening' AND outcome = 'ok'").get());
    } finally {
      await t.done();
    }
  });

  test('dungeon, ruin and landmark arrivals never reuse town text', async () => {
    const t = setup();
    try {
      const town = t.game.dm.arrivalTemplate('Brackwell', 'settlement', true, t.a);
      for (const kind of ['dungeon', 'ruin', 'landmark', 'cave', 'stones', 'farmstead']) {
        const text = t.game.dm.arrivalTemplate('The Place', kind, true, t.a);
        assert.ok(!text.includes('wary faces') && text !== town.replace('Brackwell', 'The Place'), `${kind}: ${text}`);
      }
      assert.match(t.game.dm.arrivalTemplate('The Black Delve', 'dungeon', true, t.a), /mouth of The Black Delve/);
    } finally {
      await t.done();
    }
  });
});

describe('admin: life on the map', () => {
  test('GET /admin/world/life: roamers, bands with target and ETA, burnt hamlets, happenings, places by kind', async () => {
    const t = setup();
    const server = await listen(createAdminApp(t.env.ctx, t.game));
    try {
      const r = await call(server.url, 'GET', '/admin/world/life', { headers: { 'x-quest-admin-token': ADMIN_TOKEN } });
      assert.equal(r.status, 200);
      for (const k of ['at', 'entities', 'happenings', 'bands', 'raided', 'bandTotals', 'places']) assert.ok(k in r.body, k);
      assert.equal(typeof r.body.entities.total, 'number');
      assert.ok(r.body.places.hamlet > 0);
      assert.equal((await call(server.url, 'GET', '/admin/world/life')).status, 401);
    } finally {
      await server.close();
      await t.done();
    }
  });
});

void teleport;
