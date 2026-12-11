// Phase 4a on the live game: factions and standing, the chronicle, and arcs
// (offers from real ids, accept / Not now / join / abandon, planning on the
// planner tier with the template fallback at the cap, beats on real events,
// deadlines on an injected clock, shared arcs, rewards once), the routes'
// ownership checks and the DM's context. Every test pins the clock it uses.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeTransport } from '../ai/fake.ts';
import type { FakeTransport } from '../ai/fake.ts';
import { record } from '../ai/ledger.ts';
import { ARC_OFFER_MS, MAX_PENDING_OFFERS } from '../rules/arcs.ts';
import { STANDING_GAIN_PER_DAY } from '../rules/factions.ts';
import type { FightState } from '../rules/fight.ts';
import { regionSites } from '../world/sites.ts';
import { isWalkable } from '../world/tiles.ts';
import { createSession } from './auth.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, hero, teleport } from './phase2-helpers.ts';
import { createPublicApp } from './routes-public.ts';
import { createAdminApp } from './routes-admin.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';
import type { TestEnv } from './test-helpers.ts';

const SEED = 424242;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function setup(opts: { ai?: boolean; script?: FakeTransport['script'] } = {}) {
  const env = makeEnv();
  const fake = fakeTransport(opts.script ?? []);
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 7, aiTransport: opts.ai ? fake : null, openingScenes: false });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  const start = game.discoveredPlaces().find((p) => p.start);
  assert.ok(start);
  const npcs = game.npcs.ensure(start.id);
  game.factions.ensure(0, 0);
  const done = async (): Promise<void> => {
    await game.arcs.idle();
    await game.dm.idle();
    env.cleanup();
  };
  return { env, game, fake, pid, a, start, npcs, done };
}

type T = ReturnType<typeof setup>;

function boardKeeper(t: T) {
  const n = t.npcs.find((x) => x.role === 'board_keeper' && x.alive);
  assert.ok(n);
  return n;
}

/** A place of one of these kinds in region (0, 0), from the places table. */
function placeOfKind(t: T, kinds: string[]): { id: string; kind: string; x: number; y: number } {
  const p = t.env.ctx.db.prepare(`SELECT id, kind, x, y FROM places WHERE rx = 0 AND ry = 0 AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY id LIMIT 1`).get(...kinds) as { id: string; kind: string; x: number; y: number } | undefined;
  assert.ok(p, `region (0, 0) has a ${kinds.join(' or ')}`);
  return p;
}

let leadSeq = 0;
/** A lead to a place, heard from the board-keeper: an arc offer from it. */
function offerLead(t: T, a: Adv, placeId: string) {
  const id = Number(t.env.ctx.db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (0, 0, ?, ?, 'template', ?)").run(placeId, `Lead ${++leadSeq}.`, t.env.clock().toISOString()).lastInsertRowid);
  return t.game.arcs.offer(a, { k: 'lead', placeId, giverNpcId: boardKeeper(t).id, leadId: id });
}

/** A walkable tile next to a place (to stand at it). */
function besides(t: T, p: { x: number; y: number }): [number, number] {
  t.game.ensureRing(p.x, p.y);
  for (let r = 0; r <= 3; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (isWalkable(t.game.terrainAt(p.x + dx, p.y + dy))) return [p.x + dx, p.y + dy];
  throw new Error('no tile');
}

function standAt(t: T, a: Adv, p: { x: number; y: number }): void {
  const [x, y] = besides(t, p);
  t.game.ensureRing(x, y);
  t.game.leaveTo(a, 'world', x, y);
  teleport(t.game, a, x, y);
}

/** Wins the fight an adventurer is in (every foe dead), through the real end of a fight. */
function winFight(t: T, a: Adv): FightState {
  assert.notEqual(a.fightId, null, 'in a fight');
  const s = t.game.fights.get(a.fightId as number) as FightState;
  for (const c of s.combatants) if (c.side === 'foe') {
    c.status = 'dead';
    c.hp = 0;
  }
  s.status = 'won';
  (t.game.fights as unknown as { finish(s: FightState): void }).finish(s);
  return s;
}

function facts(t: T, kind: string): string[] {
  return (t.env.ctx.db.prepare('SELECT text FROM world_events WHERE kind = ? ORDER BY id').all(kind) as Array<{ text: string }>).map((r) => r.text);
}

describe('factions and standing on the live game', () => {
  test('made for a region the first time it is needed; the start town is held by its ruler; only found holdings reach a client', async () => {
    const t = setup();
    try {
      const fs = t.game.factions.inRegion(0, 0);
      assert.ok(fs.length >= 2 && fs.length <= 3);
      const holder = t.game.factions.ownerOf(t.start.id);
      assert.equal(holder?.id, fs[0].id, 'the ruler holds the start town');
      assert.equal(holder?.kind, 'lord');
      const found = new Set(t.game.discoveredPlaces().map((p) => p.id));
      for (const f of t.game.factions.publicView()) {
        for (const h of f.holdings) assert.ok(found.has(h), `${h} is found`);
        if (f.seat) assert.ok(found.has(f.seat));
      }
      assert.ok(t.game.factions.holdings(fs[0].id).some((h) => !found.has(h)), 'positive control: some holdings are not found yet, and are hidden');
      // Faction-aware news: who holds the town, and what they want.
      const news = t.game.living.newsAt(t.start.id);
      assert.ok(news?.lines.some((l) => l.includes(holder?.name ?? '?') && l.includes('mean to')), news?.lines.join(' | '));
      // Made once: a second look changes nothing.
      const before = t.env.ctx.db.prepare('SELECT COUNT(*) AS n FROM factions').get() as { n: number };
      t.game.factions.ensure(0, 0);
      assert.deepEqual(t.env.ctx.db.prepare('SELECT COUNT(*) AS n FROM factions').get(), before);
    } finally {
      await t.done();
    }
  });

  test('gains are capped per faction per day; a talk nudge once a day; losses are not capped; the sheet shows it', async () => {
    const t = setup();
    try {
      const lord = t.game.factions.ownerOf(t.start.id);
      assert.ok(lord);
      for (let i = 0; i < 4; i++) t.game.factions.change(t.a, lord.id, 1, 'job', 'work');
      assert.equal(t.game.factions.standing(t.a.id, lord.id), STANDING_GAIN_PER_DAY, 'two steps a day at most');
      assert.equal(t.game.factions.talkNudge(t.a, lord.id, 1).ok, true, 'a nudge is recorded (and capped like any gain)');
      assert.equal(t.game.factions.standing(t.a.id, lord.id), STANDING_GAIN_PER_DAY);
      assert.equal(t.game.factions.talkNudge(t.a, lord.id, 1).ok, false, 'once a day');
      t.env.clock.advance(DAY);
      t.game.factions.change(t.a, lord.id, 1, 'job', 'work');
      assert.equal(t.game.factions.standing(t.a.id, lord.id), 3, 'a new day');
      t.game.factions.change(t.a, lord.id, -2, 'killed', 'a killing');
      t.game.factions.change(t.a, lord.id, -2, 'killed', 'a killing');
      assert.equal(t.game.factions.standing(t.a.id, lord.id), -1, 'losses are not capped');
      const sheet = t.game.sheet(t.a.id) as { standing: Array<{ factionId: string; name: string; tier: string; value: number }> };
      const row = sheet.standing.find((s) => s.factionId === lord.id);
      assert.deepEqual([row?.name, row?.value, row?.tier], [lord.name, -1, 'wary'], 'on the sheet');
      assert.equal(facts(t, 'standing').length > 0, true, 'standing changes are chronicle facts');
    } finally {
      await t.done();
    }
  });

  test('prices: wary pays more, sworn less, stacked with a talked-down discount and capped; hostile is refused; hunted is attacked on entry', async () => {
    const t = setup();
    try {
      const lord = t.game.factions.ownerOf(t.start.id);
      assert.ok(lord);
      const price = () => (t.game.shop(t.a.id) as unknown as { shop: { stock: Array<{ base: string; price: number }> } }).shop.stock.find((s) => s.base === 'potion')?.price as number;
      const base = price();
      const set = (v: number) => t.env.ctx.db.prepare('INSERT INTO standing (adventurer_id, faction_id, value, met_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(t.a.id, lord.id, v, 'x', 'x');
      set(-1);
      assert.ok(price() > base, `wary: ${price()} > ${base}`);
      set(3);
      assert.ok(price() < base, `sworn: ${price()} < ${base}`);
      const smith = t.npcs.find((n) => n.role === 'shopkeeper');
      assert.ok(smith);
      t.game.npcs.setDiscount(t.a.id, t.start.id, 'shop', smith.id, 20, DAY);
      const capped = price();
      assert.equal(capped, Math.max(1, Math.round(base * 0.75)), 'sworn (15) + heroic haggle (20) is capped at 25% off');
      set(-2);
      assert.equal((t.game.buy(t.a.id, 'potion') as { error: string }).error, 'faction_hostile');
      assert.equal((t.game.townCheck(t.a.id, 'healer') as { error: string }).error, 'faction_hostile');
      // Hunted: walking into one of its holdings brings its guards.
      set(-3);
      const [wx, wy] = [t.start.x + 40, t.start.y];
      standAt(t, t.a, { x: wx, y: wy });
      assert.equal(t.game.settlementAt(t.a), null);
      (t.game as unknown as { enterSettlement(a: Adv, town: unknown): void }).enterSettlement(t.a, t.game.settlementAt({ x: t.start.x, y: t.start.y, plane: 'world' }));
      assert.notEqual(t.a.fightId, null, 'the guards attack on sight');
    } finally {
      await t.done();
    }
  });
});

describe('arc offers', () => {
  test('a lead becomes an offer built from real ids; Not now declines it for good; never the same thing twice to one player', async () => {
    const t = setup();
    try {
      const camp = placeOfKind(t, ['camp', 'cave', 'ruin']);
      const arc = offerLead(t, t.a, camp.id);
      assert.ok(arc, 'offered');
      assert.equal(arc.status, 'offered');
      const db = t.env.ctx.db;
      for (const b of arc.beats) {
        if (b.placeId) assert.ok(db.prepare('SELECT 1 FROM places WHERE id = ?').get(b.placeId), `place ${b.placeId}`);
        if (b.npcId !== null) assert.ok(db.prepare('SELECT 1 FROM npcs WHERE id = ? AND alive = 1').get(b.npcId), `npc ${b.npcId}`);
      }
      const view = t.game.arcs.list(t.a.id);
      assert.equal(view.length, 1);
      assert.equal(view[0].relation, 'offer');
      assert.ok(!/\{place:/.test(view[0].goal + view[0].pitch + (view[0].beat?.text ?? '')), 'tokens rendered for the reader');
      assert.ok(t.game.dm.history(t.a.id, null, 10).lines.some((l) => l.kind === 'system' && /Accept or Not now/.test(l.text)), 'told in the story');
      assert.deepEqual(t.game.arcs.decline(t.a.id, arc.id), { ok: true });
      assert.equal(t.game.arcs.get(arc.id)?.status, 'declined');
      assert.equal(t.game.arcs.list(t.a.id).length, 0);
      // The same lead is never offered again to this player, nor to another of their adventurers.
      const lead = Number(arc.key.split(':')[1]);
      assert.equal(t.game.arcs.offer(t.a, { k: 'lead', placeId: camp.id, giverNpcId: null, leadId: lead }), null);
      const b2 = hero(t.game, t.pid, 'Bea');
      assert.equal(t.game.arcs.offer(b2, { k: 'lead', placeId: camp.id, giverNpcId: null, leadId: lead }), null);
    } finally {
      await t.done();
    }
  });

  test('at most 3 offers waiting; at most one deed offer a day; offers run out after a few days (pinned clock)', async () => {
    const t = setup();
    try {
      const places = t.env.ctx.db.prepare("SELECT id FROM places WHERE rx = 0 AND ry = 0 AND kind IN ('camp', 'cave', 'ruin', 'dungeon', 'stones', 'gallows', 'wreck') ORDER BY id").all() as Array<{ id: string }>;
      assert.ok(places.length >= MAX_PENDING_OFFERS + 1);
      const made = places.map((p) => offerLead(t, t.a, p.id)).filter((x) => x !== null);
      assert.equal(made.length, MAX_PENDING_OFFERS);
      // A deed offer: one a day.
      for (const id of made.map((m) => m.id)) t.game.arcs.decline(t.a.id, id);
      const lord = t.game.factions.ownerOf(t.start.id);
      assert.ok(lord);
      assert.ok(t.game.arcs.offerDeed(t.a, { k: 'hostile', factionId: lord.id }), 'a deed offer');
      const smith = t.npcs.find((n) => n.role === 'smith');
      assert.ok(smith);
      assert.equal(t.game.arcs.offerDeed(t.a, { k: 'killed_npc', npcId: smith.id, placeId: t.start.id, factionId: lord.id }), null, 'one a day');
      const offered = t.game.arcs.list(t.a.id).filter((x) => x.relation === 'offer');
      assert.equal(offered.length, 1);
      t.env.clock.advance(ARC_OFFER_MS - 1000);
      assert.equal(t.game.arcs.list(t.a.id).filter((x) => x.relation === 'offer').length, 1, 'not yet');
      t.env.clock.advance(2000);
      assert.equal(t.game.arcs.list(t.a.id).filter((x) => x.relation === 'offer').length, 0, 'gone');
      assert.equal(t.game.arcs.get(offered[0].id)?.status, 'expired');
      assert.deepEqual(t.game.arcs.accept(t.a.id, offered[0].id), { ok: false, error: 'no_such_offer' });
      assert.ok(t.game.arcs.offerDeed(t.a, { k: 'killed_npc', npcId: smith.id, placeId: t.start.id, factionId: lord.id }), 'another day, another deed');
    } finally {
      await t.done();
    }
  });
});

describe('planning at accept', () => {
  test('no AI: the rules template stands, play goes on', async () => {
    const t = setup();
    try {
      const arc = offerLead(t, t.a, placeOfKind(t, ['camp', 'cave', 'ruin']).id);
      assert.ok(arc);
      assert.deepEqual(t.game.arcs.accept(t.a.id, arc.id), { ok: true });
      await t.game.arcs.idle();
      const got = t.game.arcs.get(arc.id);
      assert.equal(got?.status, 'active');
      assert.equal(got?.planner, 'template');
      assert.deepEqual(got?.beats.map((b) => b.kind), arc.beats.map((b) => b.kind));
    } finally {
      await t.done();
    }
  });

  test('at the monthly cap: no call, a skipped_budget row, the template', async () => {
    const t = setup({ ai: true });
    try {
      record(t.env.ctx.db, t.env.clock(), { feature: 'test', playerId: null, adventurerId: null, model: 'claude-sonnet-5-5', tokens: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 }, costUsd: 1000, outcome: 'ok', fallback: false });
      assert.equal(t.game.ai.band(), 'capped');
      const arc = offerLead(t, t.a, placeOfKind(t, ['camp', 'cave', 'ruin']).id);
      assert.ok(arc);
      const before = t.fake.requests.length;
      t.game.arcs.accept(t.a.id, arc.id);
      await t.game.arcs.idle();
      assert.equal(t.fake.requests.length, before, 'no AI call at the cap');
      assert.equal(t.game.arcs.get(arc.id)?.planner, 'template');
      assert.ok(t.env.ctx.db.prepare("SELECT 1 FROM ai_ledger WHERE feature = 'arc_plan' AND outcome = 'skipped_budget'").get());
    } finally {
      await t.done();
    }
  });

  test('the planner tier (Opus 5.5) writes the plan; a valid one replaces the text and may add beats; an invalid one twice falls back to the template', async () => {
    let seedBeats = 0;
    let npc = 0;
    const plan = () => ({
      text: JSON.stringify({
        goal: 'Burn them out of the camp before the frost.',
        beats: [
          { seed_beat: null, kind: 'talk', place_id: null, npc_id: npc, foe_id: null, options: null, text: 'Ask about the camp.', clue: 'They drink at the inn.' },
          ...Array.from({ length: seedBeats }, (_, i) => ({ seed_beat: i, kind: null, place_id: null, npc_id: null, foe_id: null, options: null, text: `Planned step ${i}.`, clue: `Planned clue ${i}.` })),
        ],
      }),
    });
    const t = setup({ ai: true, script: [] });
    try {
      const where = placeOfKind(t, ['camp', 'cave', 'ruin']);
      npc = t.npcs.find((n) => n.role === 'innkeeper')?.id as number;
      const arc = offerLead(t, t.a, where.id);
      assert.ok(arc);
      await t.game.arcs.idle();
      seedBeats = arc.beats.length;
      t.fake.script.push(plan);
      const before = t.fake.requests.length;
      t.game.arcs.accept(t.a.id, arc.id);
      await t.game.arcs.idle();
      const req = t.fake.requests[before];
      assert.equal(req.model, 'claude-opus-5-5', 'the planner tier');
      assert.ok(req.output_config?.format, 'structured output');
      assert.equal(t.env.ctx.db.prepare("SELECT COUNT(*) AS n FROM ai_ledger WHERE feature = 'arc_plan'").get()?.n, 1);
      assert.ok(!JSON.stringify(req.messages).includes('player, untrusted'), 'no player words in the planner prompt');
      const got = t.game.arcs.get(arc.id);
      assert.equal(got?.planner, 'claude-opus-5-5');
      assert.equal(got?.goal, 'Burn them out of the camp before the frost.');
      assert.equal(got?.beats.length, seedBeats + 1);
      assert.equal(got?.beats[0].npcId, npc);
      assert.deepEqual(got?.beats.slice(1).map((b) => b.kind), arc.beats.map((b) => b.kind), 'the engine’s beats are kept');
      // The planner's words are shown to members, but never written into the chronicle (engine text only).
      standAt(t, t.a, t.start);
      assert.equal(t.game.arcs.onTalk(t.a, npc).done, true, 'the planner’s added beat is done on a real talk');
      const written = (t.env.ctx.db.prepare("SELECT text FROM world_events WHERE kind LIKE 'arc_%'").all() as Array<{ text: string }>).map((r) => r.text).join(' | ');
      assert.ok(written.length > 0);
      assert.ok(!/Burn them out|Ask about the camp|Planned step/.test(written), written);
      // An invalid plan (a made-up NPC), twice: the template stands.
      const arc2 = offerLead(t, t.a, placeOfKind(t, ['dungeon']).id);
      assert.ok(arc2);
      await t.game.arcs.idle();
      const bad = { text: JSON.stringify({ goal: 'x', beats: [{ seed_beat: null, kind: 'talk', place_id: null, npc_id: 99999, foe_id: null, options: null, text: 'x', clue: 'y' }, ...arc2.beats.map((_, i) => ({ seed_beat: i, kind: null, place_id: null, npc_id: null, foe_id: null, options: null, text: 'x', clue: 'y' }))] }) };
      t.fake.script.push(bad, bad);
      const n0 = t.fake.requests.length;
      t.game.arcs.accept(t.a.id, arc2.id);
      await t.game.arcs.idle();
      assert.equal(t.fake.requests.length - n0, 2, 'one retry');
      const got2 = t.game.arcs.get(arc2.id);
      assert.equal(got2?.planner, 'template');
      assert.equal(got2?.beats.length, arc2.beats.length);
      assert.ok(!got2?.beats.some((b) => b.npcId === 99999));
    } finally {
      await t.done();
    }
  });
});

describe('beats on real events, success, rewards once', () => {
  test('a lair: reach it, its foe comes out (a normal fight, source arc), win, tell the giver; paid once; weighty news', async () => {
    const t = setup();
    try {
      const lair = placeOfKind(t, ['camp', 'cave', 'ruin']);
      const arc = offerLead(t, t.a, lair.id);
      assert.ok(arc);
      assert.deepEqual(arc.beats.map((b) => b.kind), ['reach', 'defeat', 'talk']);
      t.game.arcs.accept(t.a.id, arc.id);
      standAt(t, t.a, lair);
      t.game.arcs.onArrive(t.a, lair.id);
      let got = t.game.arcs.get(arc.id);
      assert.equal(got?.beatIndex, 1, 'reached');
      assert.ok(t.a.fightId !== null, 'the arc’s foe came out');
      const fight = t.game.fights.get(t.a.fightId as number);
      assert.deepEqual(fight?.source, { kind: 'arc', arcId: arc.id, beat: 1 });
      const goldBefore = t.a.gold + t.a.goldUnbanked;
      const xpBefore = t.a.xp;
      winFight(t, t.a);
      got = t.game.arcs.get(arc.id);
      assert.equal(got?.beatIndex, 2, 'the foe is beaten');
      // Tell the giver: they must be here (the DM's tool refuses otherwise).
      const giver = boardKeeper(t);
      assert.equal(t.game.arcs.dmBeat(t.a, arc.id, giver.id, null).ok, false, 'not here');
      standAt(t, t.a, t.start);
      assert.equal(t.game.arcs.dmBeat(t.a, arc.id, 99999, null).ok, false, 'someone else');
      assert.equal(t.game.arcs.dmBeat(t.a, arc.id + 1000, giver.id, null).ok, false, 'not an arc they are on');
      const r = t.game.arcs.dmBeat(t.a, arc.id, giver.id, null);
      assert.equal(r.ok, true, r.text);
      got = t.game.arcs.get(arc.id);
      assert.equal(got?.status, 'done');
      assert.ok(t.a.gold + t.a.goldUnbanked > goldBefore, 'paid gold');
      assert.ok(t.a.xp > xpBefore, 'paid XP');
      const paid = t.a.gold + t.a.goldUnbanked;
      // Nothing twice: the same event again, and a direct second completion.
      t.game.arcs.onTalk(t.a, giver.id, arc.id);
      (t.game.arcs as unknown as { complete(a: unknown): void }).complete(t.game.arcs.get(arc.id));
      assert.equal(t.a.gold + t.a.goldUnbanked, paid, 'paid once');
      assert.equal(facts(t, 'arc_done').length, 1);
      assert.ok(facts(t, 'arc_beat').length >= 2);
      assert.ok(t.game.living.eventsNear(0, 0, t.env.clock().getTime()).some((e) => e.kind === 'arc_done'), 'in the news');
    } finally {
      await t.done();
    }
  });

  test('a find hands over a relic, and the deliver beat takes it (the hand-over button); gold for amends', async () => {
    const t = setup();
    try {
      const site = placeOfKind(t, ['stones', 'gallows', 'wreck']);
      const arc = offerLead(t, t.a, site.id);
      assert.ok(arc);
      assert.deepEqual(arc.beats.map((b) => b.kind).slice(-2), ['find', 'deliver']);
      t.game.arcs.accept(t.a.id, arc.id);
      // The first step (a talk or reach), then the find.
      const first = arc.beats[0];
      if (first.kind === 'talk') {
        standAt(t, t.a, t.start);
        assert.equal(t.game.arcs.onTalk(t.a, first.npcId as number).done, true);
      } else t.game.arcs.onArrive(t.a, site.id);
      standAt(t, t.a, site);
      t.game.arcs.onArrive(t.a, site.id);
      const got = t.game.arcs.get(arc.id);
      assert.equal(got?.beatIndex, 2);
      assert.ok(got?.relicItem && t.a.char?.items.some((i) => i.id === got.relicItem && i.base === 'arcrelic'), 'the relic is carried');
      assert.equal(t.game.arcs.handOver(t.a.id, arc.id).ok, false, 'the giver is not here');
      standAt(t, t.a, t.start);
      assert.equal(t.game.arcs.handOver(t.a.id, arc.id).ok, true);
      assert.equal(t.game.arcs.get(arc.id)?.status, 'done');
      assert.ok(!t.a.char?.items.some((i) => i.base === 'arcrelic'), 'handed over');
    } finally {
      await t.done();
    }
  });
});

describe('deadlines (injected clock)', () => {
  test('a band’s ETA: done in time, the beat moves on; missed, the arc fails with its failure effects, news and a fact', async () => {
    const t = setup();
    try {
      const hamlet = regionSites(SEED, 0, 0).find((p) => p.kind === 'hamlet' && t.game.placeInfo(p.id));
      assert.ok(hamlet);
      t.game.npcs.ensure(hamlet.id);
      const eta = t.env.clock().getTime() + 30 * HOUR;
      const arc = t.game.arcs.offer(t.a, { k: 'band', bandId: 9001, targetPlaceId: hamlet.id, originPlaceId: null, eta, species: 'goblins' });
      assert.ok(arc);
      assert.equal(arc.deadline, eta);
      assert.ok(t.game.arcs.list(t.a.id)[0].deadline, 'the deadline is shown at offer time');
      t.game.arcs.accept(t.a.id, arc.id);
      const holder = t.game.factions.ownerOf(hamlet.id);
      assert.ok(holder, 'the hamlet is held (by the ruler)');
      const standingBefore = t.game.factions.standing(t.a.id, holder.id);
      t.env.clock.advance(29 * HOUR);
      t.game.arcs.check(t.env.clock().getTime());
      assert.equal(t.game.arcs.get(arc.id)?.status, 'active', 'not yet');
      t.env.clock.advance(HOUR);
      t.game.arcs.check(t.env.clock().getTime());
      assert.equal(t.game.arcs.get(arc.id)?.status, 'failed');
      assert.equal(facts(t, 'arc_failed').length, 1);
      assert.ok(t.game.living.eventsNear(0, 0, t.env.clock().getTime()).some((e) => e.kind === 'arc_failed'), 'news');
      assert.equal(t.game.factions.standing(t.a.id, holder.id), standingBefore - 1, 'failure effects');
      // A second band arc: broken by anyone, the defeat beat is done.
      const arc2 = t.game.arcs.offer(t.a, { k: 'band', bandId: 9002, targetPlaceId: hamlet.id, originPlaceId: null, eta: t.env.clock().getTime() + 30 * HOUR, species: 'goblins' });
      assert.ok(arc2);
      t.game.arcs.accept(t.a.id, arc2.id);
      standAt(t, t.a, hamlet);
      t.game.arcs.onArrive(t.a, hamlet.id);
      const head = arc2.beats.find((b) => b.kind === 'talk');
      assert.ok(head, 'the headman is warned');
      assert.equal(t.game.arcs.onTalk(t.a, head.npcId as number).done, true);
      t.game.arcs.onBandGone(9002, 'killed', [t.a.id]);
      const got = t.game.arcs.get(arc2.id);
      assert.notEqual(got?.beats.find((b) => b.kind === 'defeat')?.doneAt, null, 'broken by a member: done');
      const arc3Raid = t.game.arcs.offer(t.a, { k: 'band', bandId: 9003, targetPlaceId: hamlet.id, originPlaceId: null, eta: t.env.clock().getTime() + 30 * HOUR, species: 'goblins' });
      assert.ok(arc3Raid);
      t.game.arcs.accept(t.a.id, arc3Raid.id);
      t.game.arcs.onBandGone(9003, 'raided');
      assert.equal(t.game.arcs.get(arc3Raid.id)?.status, 'failed', 'the band got there first');
    } finally {
      await t.done();
    }
  });
});

describe('shared arcs, abandoning', () => {
  test('two adventurers at one table: the other is invited and joins; any member’s step counts; each paid once; one adventurer per player', async () => {
    const t = setup();
    try {
      const p2 = addPlayer(t.env, 'Kestrel');
      const b = hero(t.game, p2, 'Kes');
      t.game.playerConnection(p2, 1);
      t.game.attach(b.id, 1);
      teleport(t.game, b, t.a.x + 1, t.a.y);
      assert.ok(t.game.dm.tableOf(t.a).some((m) => m.id === b.id), 'one table');
      const lair = placeOfKind(t, ['camp', 'cave', 'ruin']);
      const arc = offerLead(t, t.a, lair.id);
      assert.ok(arc);
      assert.equal(t.game.arcs.list(b.id).length, 0, 'an offer is the owner’s alone');
      assert.deepEqual(t.game.arcs.accept(b.id, arc.id), { ok: false, error: 'no_such_offer' }, 'nobody else can accept it');
      t.game.arcs.accept(t.a.id, arc.id);
      const inv = t.game.arcs.list(b.id);
      assert.equal(inv.length, 1);
      assert.equal(inv[0].relation, 'invite');
      assert.deepEqual(t.game.arcs.accept(b.id, arc.id), { ok: true });
      assert.deepEqual(t.game.arcs.list(b.id)[0].members.sort(), ['Ada', 'Kes']);
      // Kes's other adventurer cannot also be on it.
      const b2 = hero(t.game, p2, 'Kit');
      assert.throws(() => t.env.ctx.db.prepare("INSERT INTO arc_members (arc_id, adventurer_id, player_id, status, invited_at) VALUES (?, ?, ?, 'invited', 'x')").run(arc.id, b2.id, p2));
      // Kes reaches the lair and beats its foe: progress for both.
      standAt(t, b, lair);
      t.game.arcs.onArrive(b, lair.id);
      assert.notEqual(b.fightId, null);
      winFight(t, b);
      assert.equal(t.game.arcs.get(arc.id)?.beatIndex, 2);
      const before = [t.a.gold + t.a.goldUnbanked, b.gold + b.goldUnbanked];
      standAt(t, t.a, t.start);
      t.game.arcs.dmBeat(t.a, arc.id, boardKeeper(t).id, null);
      assert.equal(t.game.arcs.get(arc.id)?.status, 'done');
      assert.ok(t.a.gold + t.a.goldUnbanked > before[0] && b.gold + b.goldUnbanked > before[1], 'both paid');
      const rewarded = t.env.ctx.db.prepare('SELECT COUNT(*) AS n FROM arc_members WHERE arc_id = ? AND rewarded_at IS NOT NULL').get(arc.id) as { n: number };
      assert.equal(rewarded.n, 2);
      assert.ok(t.game.dm.history(b.id, null, 50).lines.some((l) => /It is done/.test(l.text)), 'members are told');
    } finally {
      await t.done();
    }
  });

  test('abandon: the arc resolves off screen by the rules, a fact, a step down with its patron; never offered again', async () => {
    const t = setup();
    try {
      const lair = placeOfKind(t, ['camp', 'cave', 'ruin']);
      const arc = offerLead(t, t.a, lair.id);
      assert.ok(arc);
      t.game.arcs.accept(t.a.id, arc.id);
      const patron = t.game.arcs.get(arc.id)?.patron;
      assert.ok(patron, 'a lair arc has the ruler as patron');
      const before = t.game.factions.standing(t.a.id, patron);
      assert.deepEqual(t.game.arcs.abandon(t.a.id, arc.id), { ok: true });
      const got = t.game.arcs.get(arc.id);
      assert.equal(got?.status, 'abandoned');
      assert.ok(got?.outcome?.text, 'a rules-picked outcome');
      assert.equal(facts(t, 'arc_abandoned').length, 1);
      assert.equal(t.game.factions.standing(t.a.id, patron), before - 1);
      assert.equal(t.game.arcs.offer(t.a, { k: 'lead', placeId: lair.id, giverNpcId: null, leadId: Number(arc.key.split(':')[1]) }), null, 'no abandon-and-retake');
      assert.deepEqual(t.game.arcs.abandon(t.a.id, arc.id), { ok: false, error: 'no_such_arc' });
    } finally {
      await t.done();
    }
  });
});

describe('the DM: context, the check floor, retrieval', () => {
  test('a turn’s scene carries the factions, the current arc step and chronicle facts; a table’s narration leaves private facts out', async () => {
    const t = setup({ ai: true });
    try {
      const arc = offerLead(t, t.a, placeOfKind(t, ['camp', 'cave', 'ruin']).id);
      assert.ok(arc);
      t.game.arcs.accept(t.a.id, arc.id);
      await t.game.arcs.idle();
      const lord = t.game.factions.ownerOf(t.start.id);
      assert.ok(lord);
      t.game.factions.change(t.a, lord.id, 1, 'job', 'work');
      const n0 = t.fake.requests.length;
      t.game.dm.say(t.a.id, 'What do people say about the lord?', null);
      await t.game.dm.idle();
      const scene = (t.fake.requests[n0].messages[0].content as Array<{ text: string }>)[1].text;
      assert.match(scene, /Factions in this region/);
      assert.match(scene, new RegExp(`ARCS this adventurer is on[\\s\\S]*arc ${arc.id}`));
      assert.match(scene, /What the world remembers/);
      assert.match(scene, /is now known to/, 'their own standing fact');
      const pub = t.game.dm.publicSceneText(t.a, [t.a], false);
      assert.ok(!/is now known to/.test(pub), 'private facts never go to a table');
    } finally {
      await t.done();
    }
  });

  test('haggling and bluffing are Normal or harder: an Easy check for them is refused, a Normal one is rolled', async () => {
    const t = setup();
    try {
      const st = { speaker: t.a, members: [t.a], placeId: t.start.id, checks: [], npcId: null };
      const exec = (input: Record<string, unknown>) => t.game.dm.exec('request_check', input, st as never);
      assert.equal(exec({ stat: 'wits', skill: 'persuade', difficulty: 'easy', reason: 'asking nicely', npc_id: null }).ok, false);
      assert.equal(exec({ stat: 'wits', skill: null, difficulty: 'easy', reason: 'haggle the price down', npc_id: null }).ok, false);
      assert.equal(exec({ stat: 'spirit', skill: null, difficulty: 'easy', reason: 'bluff the guard', npc_id: null }).ok, false);
      assert.equal(exec({ stat: 'agility', skill: 'athletics', difficulty: 'easy', reason: 'climb the wall', npc_id: null }).ok, true, 'other easy checks are fine');
      assert.equal(exec({ stat: 'wits', skill: 'persuade', difficulty: 'normal', reason: 'haggle the price down', npc_id: null }).ok, true);
    } finally {
      await t.done();
    }
  });

  test('pruning: light facts older than 30 days go, weighty ones stay', async () => {
    const t = setup();
    try {
      const old = t.env.clock().getTime() - 31 * DAY;
      const light = t.game.chronicle.write('fight_won', 0, 0, null, 'Old and light.', [{ kind: 'adv', ref: String(t.a.id) }], {}, old);
      const heavy = t.game.chronicle.write('arc_done', 0, 0, null, 'Old and weighty.', [{ kind: 'adv', ref: String(t.a.id) }], {}, old);
      const fresh = t.game.chronicle.write('fight_won', 0, 0, null, 'New and light.', [], {}, t.env.clock().getTime());
      assert.ok(light && heavy && fresh);
      assert.equal(t.game.chronicle.prune(), 1);
      const ids = (t.env.ctx.db.prepare('SELECT id FROM world_events WHERE id IN (?, ?, ?)').all(light, heavy, fresh) as Array<{ id: number }>).map((r) => r.id).sort();
      assert.deepEqual(ids, [heavy, fresh].sort());
      assert.equal(t.env.ctx.db.prepare('SELECT COUNT(*) AS n FROM event_tags WHERE event_id = ?').get(light)?.n, 0, 'its tags go too');
    } finally {
      await t.done();
    }
  });
});

describe('routes', () => {
  test('arcs: your own adventurers only, and only arcs offered to or carried by that adventurer', async () => {
    const env: TestEnv = makeEnv();
    const game = new Game(env.ctx, { seed: SEED, rngSeed: 7, openingScenes: false });
    const app = createPublicApp(env.ctx, { game });
    const s = await listen(app);
    const admin = await listen(createAdminApp(env.ctx, game));
    try {
      const p1 = addPlayer(env, 'Wren');
      const p2 = addPlayer(env, 'Kestrel');
      const a = hero(game, p1, 'Ada');
      const b = hero(game, p2, 'Kes');
      const c1 = createSession(env.ctx, p1);
      const c2 = createSession(env.ctx, p2);
      const camp = env.ctx.db.prepare("SELECT id FROM places WHERE rx = 0 AND ry = 0 AND kind IN ('camp', 'cave', 'ruin') ORDER BY id LIMIT 1").get() as { id: string };
      const lead = Number(env.ctx.db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (0, 0, ?, 'x', 'template', ?)").run(camp.id, env.clock().toISOString()).lastInsertRowid);
      const arc = game.arcs.offer(a, { k: 'lead', placeId: camp.id, giverNpcId: null, leadId: lead });
      assert.ok(arc);
      const get = (id: number, cookie: string) => call(s.url, 'GET', `/api/adventurers/${id}/arcs`, { cookie });
      const post = (id: number, aid: number, what: string, cookie: string, json: unknown = {}) => call(s.url, 'POST', `/api/adventurers/${id}/arcs/${aid}/${what}`, { cookie, json });
      assert.equal((await get(a.id, c2)).status, 404, 'not your adventurer');
      assert.equal((await get(a.id, c1)).body.arcs.length, 1);
      assert.equal((await post(a.id, arc.id, 'accept', c2)).status, 404, 'not your adventurer');
      assert.equal((await post(b.id, arc.id, 'accept', c2)).status, 404, 'not offered to Kes');
      assert.equal((await post(b.id, arc.id, 'abandon', c2)).status, 404);
      assert.equal((await post(a.id, arc.id, 'nonsense', c1)).status, 404);
      assert.equal((await post(a.id, arc.id, 'accept', c1, { extra: 1 })).status, 400, 'unknown fields refused');
      const ok = await post(a.id, arc.id, 'accept', c1);
      assert.equal(ok.status, 200);
      assert.equal(ok.body.arcs[0].relation, 'member');
      assert.equal((await post(a.id, arc.id, 'choose', c1, { choice: 'x' })).status, 400, 'nothing to choose');
      assert.equal((await post(a.id, arc.id, 'accept', c1)).status, 404, 'once');
      // The admin's read-only view.
      const f = await call(admin.url, 'GET', '/admin/world/factions', { headers: { 'x-quest-admin-token': ADMIN_TOKEN } });
      assert.equal(f.status, 200);
      assert.ok(f.body.factions.length >= 2);
      assert.ok(f.body.factions[0].holdings.length >= 1 && Array.isArray(f.body.factions[0].relations));
      assert.equal(f.body.arcs.active, 1);
      assert.equal((await call(admin.url, 'GET', '/admin/world/factions')).status, 401);
    } finally {
      await s.close();
      await admin.close();
      await game.arcs.idle();
      env.cleanup();
    }
  });
});


describe('phase 5a parked offers', () => {
  test('Not now parks rather than declines an offer, and accepting later still works', async () => {
    const t = setup();
    try {
      const target = placeOfKind(t, ['stones', 'gallows', 'wreck', 'cave', 'shrine', 'watchtower', 'camp', 'mill', 'farmstead']);
      const arc = offerLead(t, t.a, target.id);
      assert.ok(arc);

      assert.deepEqual(t.game.arcs.park(t.a.id, arc.id), { ok: true });
      let view = t.game.arcs.list(t.a.id).find((x) => x.id === arc.id);
      assert.ok(view);
      assert.equal(view.relation, 'offer');
      assert.equal(view.parked, true);
      assert.equal(t.game.arcs.get(arc.id)?.status, 'offered');

      assert.deepEqual(t.game.arcs.accept(t.a.id, arc.id), { ok: true });
      view = t.game.arcs.list(t.a.id).find((x) => x.id === arc.id);
      assert.equal(view?.relation, 'member');
      assert.equal(view?.parked, false);
      assert.equal(t.game.arcs.get(arc.id)?.status, 'active');
    } finally {
      await t.done();
    }
  });
});

describe('phase 5a arc awareness metadata', () => {
  test('an offer never exposes an undiscovered target id or name, then exposes both after discovery', async () => {
    const t = setup();
    try {
      const target = placeOfKind(t, ['stones', 'gallows', 'wreck', 'cave', 'shrine', 'watchtower', 'camp', 'mill', 'farmstead']);
      const info = t.game.placeInfo(target.id);
      assert.ok(info);
      assert.equal(info.discovered, false, 'positive control: target begins undiscovered');

      const arc = offerLead(t, t.a, target.id);
      assert.ok(arc);
      let view = t.game.arcs.list(t.a.id).find((x) => x.id === arc.id);
      assert.ok(view);
      assert.equal(view.targetPlaceId, null);
      assert.equal(view.targetPlaceName, null);

      // Discover through the same game method exploration uses. The cast only
      // reaches a private method so this test can exercise the public view
      // without fabricating a second copy of the places cache.
      (t.game as unknown as { discover(placeId: string, a: Adv): void }).discover(target.id, t.a);
      view = t.game.arcs.list(t.a.id).find((x) => x.id === arc.id);
      assert.equal(view?.targetPlaceId, target.id);
      assert.equal(view?.targetPlaceName, info.name);
    } finally {
      await t.done();
    }
  });
});
