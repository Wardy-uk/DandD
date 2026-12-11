// Phase 5a: offers you cannot miss (a story card, Not now parks, one reminder,
// asked again at the target), "What now" (ranked, at most four, per adventurer,
// never naming somewhere nobody has found), engine bearings in the DM's scene,
// and Go walking the whole way and stopping for trouble. Every test pins the
// clock it uses.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeTransport } from '../ai/fake.ts';
import type { Entity } from '../rules/life.ts';
import { AUTO_STEP_MS } from '../rules/tuning.ts';
import { bearing8, bearingWord, whereText } from '../world/bearing.ts';
import { isWalkable } from '../world/tiles.ts';
import { createSession } from './auth.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, hero, teleport, wildTile } from './phase2-helpers.ts';
import { createPublicApp } from './routes-public.ts';
import { call, listen, makeEnv } from './test-helpers.ts';
import { WHAT_NOW_MAX, pickWhatNow } from './whatnow.ts';
import type { WhatNowItem } from './whatnow.ts';

const SEED = 424242;
const HOUR = 3_600_000;

function setup(opts: { ai?: boolean } = {}) {
  const env = makeEnv();
  const fake = fakeTransport([]);
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 7, aiTransport: opts.ai ? fake : null, openingScenes: false });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  const start = game.discoveredPlaces().find((p) => p.start);
  assert.ok(start);
  game.npcs.ensure(start.id);
  game.factions.ensure(0, 0);
  const sent: Array<{ playerId: number; msg: Record<string, unknown> }> = [];
  game.onEvent((e) => {
    if (e.to === 'player') sent.push({ playerId: e.playerId, msg: e.msg as Record<string, unknown> });
  });
  const done = async (): Promise<void> => {
    await game.arcs.idle();
    await game.dm.idle();
    env.cleanup();
  };
  return { env, game, fake, pid, a, start, sent, done };
}

type T = ReturnType<typeof setup>;

/** Places in region (0, 0) of these kinds that nobody has found yet, with their real names. */
function unfound(t: T, kinds = ['camp', 'cave', 'ruin']): Array<{ id: string; name: string; x: number; y: number }> {
  const found = new Set(t.game.discoveredPlaces().map((p) => p.id));
  const rows = t.env.ctx.db.prepare(`SELECT id, name, x, y FROM places WHERE rx = 0 AND ry = 0 AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY id`).all(...kinds) as Array<{ id: string; name: string; x: number; y: number }>;
  const out = rows.filter((r) => !found.has(r.id));
  assert.ok(out.length >= 3, 'region (0, 0) has unfound places');
  return out;
}

let leadSeq = 0;
function offerLead(t: T, a: Adv, placeId: string) {
  const id = Number(t.env.ctx.db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (0, 0, ?, ?, 'template', ?)").run(placeId, `Lead ${++leadSeq}.`, t.env.clock().toISOString()).lastInsertRowid);
  const arc = t.game.arcs.offer(a, { k: 'lead', placeId, giverNpcId: null, leadId: id });
  assert.ok(arc);
  return arc;
}

function cards(t: T, a: Adv, card: string, arcId: number) {
  return t.game.dm.history(a.id, null, 100).lines.filter((l) => l.card === card && l.arcId === arcId);
}

function standNear(t: T, a: Adv, p: { x: number; y: number }): void {
  t.game.ensureRing(p.x, p.y);
  for (let r = 0; r <= 3; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (!isWalkable(t.game.terrainAt(p.x + dx, p.y + dy))) continue;
        t.game.leaveTo(a, 'world', p.x + dx, p.y + dy);
        teleport(t.game, a, p.x + dx, p.y + dy);
        return;
      }
  throw new Error('no tile');
}

/** A quiet road: no encounters, no happenings, no roamers (each test adds what it is about). */
function quiet(t: T, a: Adv): void {
  a.encounterSteps = -1e9;
  (t.game.happenings as unknown as { onStep: () => void }).onStep = () => {};
  t.game.life.sim.entities.clear();
}

function step(t: T): void {
  t.env.clock.advance(AUTO_STEP_MS);
  t.game.tick();
}

function entity(extra: Partial<Entity> & Pick<Entity, 'id' | 'kind' | 'x' | 'y'>): Entity {
  return { name: extra.kind, homeX: extra.x, homeY: extra.y, foes: [], danger: 1, dirX: 1, dirY: 0, nextAt: Number.MAX_SAFE_INTEGER, target: null, looked: new Map(), npcId: null, bandId: null, siteId: null, bornAt: 0, pausedUntil: 0, ...extra };
}

function notices(t: T): string[] {
  return t.sent.filter((s) => s.msg.t === 'notice').map((s) => String(s.msg.text));
}

describe('offers you cannot miss', () => {
  test('an offer is a story card; the DM may bring it up once; Not now parks it (still offered, in What now); one reminder under a day; asked again at its target', async () => {
    const t = setup();
    try {
      const camp = unfound(t)[0];
      const arc = offerLead(t, t.a, camp.id);
      const card = cards(t, t.a, 'offer', arc.id);
      assert.equal(card.length, 1, 'one card when made');
      assert.match(card[0].speaker ?? '', /^An offer, from what you heard/);
      assert.ok(!card[0].text.includes(camp.name), 'the card never names a place nobody has found');
      // The DM is told once while it waits.
      const first = t.game.arcs.offersContext(t.a);
      assert.equal(first.length, 2);
      assert.ok(!/Not now/.test(first[1]));
      assert.deepEqual(t.game.arcs.offersContext(t.a), [], 'only once');
      // Not now parks it: not declined, still waiting, one more mention allowed.
      assert.deepEqual(t.game.arcs.park(t.a.id, arc.id), { ok: true });
      const view = t.game.arcs.list(t.a.id).find((x) => x.id === arc.id);
      assert.equal(view?.relation, 'offer');
      assert.equal(view?.parked, true);
      assert.ok(t.game.arcs.waitingOffers(t.a.id).some((x) => x.id === arc.id));
      const line = t.game.whatNow.items(t.a).find((i) => i.key === `offer:${arc.id}`);
      assert.ok(line, 'a What now line');
      assert.equal(line.action, 'accept');
      assert.match(line.detail, /offer, put off, 3 days left/);
      const again = t.game.arcs.offersContext(t.a);
      assert.match(again[1] ?? '', /said Not now: mention it at most this once more/);
      assert.deepEqual(t.game.arcs.offersContext(t.a), [], 'and then no more');
      assert.deepEqual(t.game.arcs.park(t.a.id, 99999), { ok: false, error: 'no_such_offer' });
      // One reminder when under a day is left.
      assert.ok(arc.offerExpires);
      t.env.clock.set(new Date(arc.offerExpires - 23 * HOUR));
      t.game.arcs.check(t.env.clock().getTime());
      const rem = cards(t, t.a, 'reminder', arc.id);
      assert.equal(rem.length, 1, 'one reminder');
      assert.match(rem[0].speaker ?? '', /^Still offered to you, 23 h left$/);
      t.env.clock.advance(HOUR);
      t.game.arcs.check(t.env.clock().getTime());
      assert.equal(cards(t, t.a, 'reminder', arc.id).length, 1, 'only one');
      // Standing at its target asks again (once per arrival).
      standNear(t, t.a, camp);
      t.game.arcs.onArrive(t.a, camp.id);
      t.game.arcs.onArrive(t.a, camp.id);
      const here = cards(t, t.a, 'here', arc.id);
      assert.equal(here.length, 1);
      assert.equal(here[0].speaker, 'You are standing at its target');
      const top = t.game.whatNow.items(t.a)[0];
      assert.equal(top.key, `offer:${arc.id}`, 'an offer here comes first');
      // Gone once it runs out.
      t.env.clock.set(new Date(arc.offerExpires + 1000));
      t.game.arcs.check(t.env.clock().getTime());
      assert.ok(!t.game.arcs.waitingOffers(t.a.id).some((x) => x.id === arc.id));
      assert.ok(!t.game.whatNow.items(t.a).some((i) => i.key === `offer:${arc.id}`));
    } finally {
      await t.done();
    }
  });

  test('a short offer (a day or less) gets no reminder straight after its card', async () => {
    const t = setup();
    try {
      const arc = offerLead(t, t.a, unfound(t)[0].id);
      t.env.ctx.db.prepare('UPDATE arcs SET offer_expires_at = ?, created_at = ? WHERE id = ?').run(new Date(t.env.clock().getTime() + 20 * HOUR).toISOString(), t.env.clock().toISOString(), arc.id);
      t.game.arcs.check(t.env.clock().getTime());
      assert.equal(cards(t, t.a, 'reminder', arc.id).length, 0);
      assert.equal(cards(t, t.a, 'offer', arc.id).length, 1, 'positive control: its card is there');
    } finally {
      await t.done();
    }
  });
});

describe('What now', () => {
  const it = (kind: WhatNowItem['kind'], key: string): WhatNowItem => ({ key, kind, headline: key, detail: key, bearing: null, tiles: null, where: null, action: null, arcId: null });

  test('ranked by relevance, at most two per kind (one site, one group of monsters), one line per place, at most four', () => {
    const picked = pickWhatNow([
      { rank: 70, placeId: 's1', item: it('site', 'site1') },
      { rank: 50, placeId: 'p1', item: it('offer', 'offer1') },
      { rank: 30, placeId: 'p2', item: it('arc', 'arc1') },
      { rank: 50.1, placeId: 'p3', item: it('offer', 'offer2') },
      { rank: 50.2, placeId: 'p4', item: it('offer', 'offer3') },
      { rank: 15, placeId: null, item: it('foes', 'wolves') },
      { rank: 16, placeId: null, item: it('foes', 'goblins') },
      { rank: 80, placeId: null, item: it('gather', 'gather') },
    ]);
    assert.equal(picked.length, WHAT_NOW_MAX);
    assert.deepEqual(picked.map((i) => i.key), ['wolves', 'arc1', 'offer1', 'offer2']);
    // One line per place: an arc's target is not also "a place nearby"; a short list may show two places.
    const short = pickWhatNow([
      { rank: 30, placeId: 'p1', item: it('arc', 'arc1') },
      { rank: 70, placeId: 'p1', item: it('site', 'same') },
      { rank: 70.1, placeId: 's2', item: it('site', 'site2') },
      { rank: 70.2, placeId: 's3', item: it('site', 'site3') },
      { rank: 70.3, placeId: 's4', item: it('site', 'site4') },
    ]);
    assert.deepEqual(short.map((i) => i.key), ['arc1', 'site2', 'site3']);
    assert.deepEqual(pickWhatNow([]), []);
  });

  test('on the live game: the arc step first, then offers; never more than four; never names a place nobody has found; empty in a fight', async () => {
    const t = setup();
    try {
      const places = unfound(t);
      const arc = offerLead(t, t.a, places[0].id);
      assert.equal(t.game.arcs.accept(t.a.id, arc.id).ok, true);
      await t.game.arcs.idle();
      const o1 = offerLead(t, t.a, places[1].id);
      const o2 = offerLead(t, t.a, places[2].id);
      const items = t.game.whatNow.items(t.a);
      assert.ok(items.length >= 3 && items.length <= WHAT_NOW_MAX, JSON.stringify(items));
      assert.equal(items[0].key, `arc:${arc.id}`);
      assert.equal(items[0].action, 'go');
      const keys = items.map((i) => i.key);
      assert.ok(keys.includes(`offer:${o1.id}`) && keys.includes(`offer:${o2.id}`));
      assert.ok(keys.indexOf(`offer:${o1.id}`) > 0);
      assert.equal(new Set(keys).size, keys.length);
      for (const i of items) assert.ok(i.headline && i.detail, 'a headline and a second line');
      const text = JSON.stringify(items) + t.game.whatNow.contextFor(t.a).join('\n');
      for (const p of unfound(t)) assert.ok(!text.includes(p.name), `${p.name} is not named`);
      assert.match(text, /WHAT NOW/, 'positive control: the DM gets the list');
      // Below ground and in a fight there is nothing to suggest.
      t.a.fightId = 12345;
      assert.deepEqual(t.game.whatNow.items(t.a), []);
      t.a.fightId = null;
      // Live: the player is sent the list when it changes, and only theirs.
      t.game.whatNow.refresh(t.a.id);
      const pushed = t.sent.filter((s) => s.msg.t === 'whatnow');
      assert.ok(pushed.length >= 1);
      assert.ok(pushed.every((s) => s.playerId === t.pid && s.msg.advId === t.a.id));
    } finally {
      await t.done();
    }
  });

  test('per adventurer: another player never sees your offers or your arc, by push, by route or by Go', async () => {
    const env = makeEnv();
    const game = new Game(env.ctx, { seed: SEED, rngSeed: 7, openingScenes: false });
    const s = await listen(createPublicApp(env.ctx, { game }));
    try {
      const p1 = addPlayer(env, 'Wren');
      const p2 = addPlayer(env, 'Kestrel');
      const a = hero(game, p1, 'Ada');
      const b = hero(game, p2, 'Kes');
      game.playerConnection(p1, 1);
      game.attach(a.id, 1);
      game.playerConnection(p2, 1);
      game.attach(b.id, 1);
      const sent: Array<{ playerId: number; text: string }> = [];
      game.onEvent((e) => {
        if (e.to === 'player' && (e.msg as { t: string }).t === 'whatnow') sent.push({ playerId: e.playerId, text: JSON.stringify(e.msg) });
      });
      const found = new Set(game.discoveredPlaces().map((p) => p.id));
      const camp = (env.ctx.db.prepare("SELECT id FROM places WHERE rx = 0 AND ry = 0 AND kind IN ('camp', 'cave', 'ruin') ORDER BY id").all() as Array<{ id: string }>).find((p) => !found.has(p.id));
      assert.ok(camp);
      const lead = Number(env.ctx.db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (0, 0, ?, 'x', 'template', ?)").run(camp.id, env.clock().toISOString()).lastInsertRowid);
      const arc = game.arcs.offer(a, { k: 'lead', placeId: camp.id, giverNpcId: null, leadId: lead });
      assert.ok(arc);
      env.clock.advance(2000);
      game.tick();
      const mine = game.whatNow.items(a).map((i) => i.key);
      const theirs = game.whatNow.items(b).map((i) => i.key);
      assert.ok(mine.includes(`offer:${arc.id}`), 'positive control: Ada sees her offer');
      assert.ok(!theirs.some((k) => k === `offer:${arc.id}` || k === `arc:${arc.id}`), 'Kes does not');
      assert.ok(sent.some((m) => m.playerId === p1 && m.text.includes(`offer:${arc.id}`)), 'pushed to Ada');
      assert.ok(!sent.some((m) => m.playerId === p2 && m.text.includes(`offer:${arc.id}`)), 'never pushed to Kes');
      const c1 = createSession(env.ctx, p1);
      const c2 = createSession(env.ctx, p2);
      const get = (id: number, cookie: string) => call(s.url, 'GET', `/api/adventurers/${id}/whatnow`, { cookie });
      assert.equal((await get(a.id, c2)).status, 404, 'not your adventurer');
      const own = await get(a.id, c1);
      assert.equal(own.status, 200);
      assert.ok(own.body.items.some((i: WhatNowItem) => i.key === `offer:${arc.id}`));
      assert.ok(!(await get(b.id, c2)).body.items.some((i: WhatNowItem) => i.key === `offer:${arc.id}`));
      assert.equal((await call(s.url, 'POST', `/api/adventurers/${b.id}/arcs/${arc.id}/park`, { cookie: c2, json: {} })).status, 404, 'Kes cannot put off Ada’s offer');
      // Go to someone else's offer, or somewhere nobody has found, is refused like nowhere at all.
      const go = game.walks.go(b.id, `offer:${arc.id}`);
      assert.deepEqual(go, game.walks.go(b.id, 'offer:99999'));
      assert.equal(go.ok, false);
      assert.equal(game.walks.go(a.id, `place:${camp.id}`).ok, false, 'an unfound place is not a Go target');
    } finally {
      await s.close();
      await game.arcs.idle();
      env.cleanup();
    }
  });
});

describe('engine bearings for the DM', () => {
  test('the bearing words: screen y grows south, so up and left is north-west (never south)', () => {
    assert.equal(bearing8(-10, -10), 'NW');
    assert.equal(bearingWord('NW'), 'north-west');
    assert.equal(bearing8(0, 12), 'S');
    assert.equal(bearing8(5, 0), 'E');
    assert.equal(bearing8(0, 0), null);
    assert.equal(whereText({ x: 20, y: 20 }, { x: 6, y: 6 }), '14 tiles north-west');
    assert.equal(whereText({ x: 0, y: 0 }, { x: 1, y: -1 }), '1 tile north-east');
    assert.equal(whereText({ x: 3, y: 3 }, { x: 3, y: 3 }), 'here');
  });

  test('the scene gives a known place its engine bearing and distance (a town to the north-west reads north-west)', async () => {
    const t = setup({ ai: true });
    try {
      // Stand south-east of the start town, so it lies to the north-west.
      let spot: [number, number] | null = null;
      for (let d = 16; d < 30 && !spot; d++) {
        t.game.ensureRing(t.start.x + d, t.start.y + d);
        if (isWalkable(t.game.terrainAt(t.start.x + d, t.start.y + d)) && !t.game.settlementAt({ x: t.start.x + d, y: t.start.y + d, plane: 'world' })) spot = [t.start.x + d, t.start.y + d];
      }
      assert.ok(spot);
      t.game.leaveTo(t.a, 'world', spot[0], spot[1]);
      teleport(t.game, t.a, spot[0], spot[1]);
      const d = spot[0] - t.start.x;
      t.game.dm.say(t.a.id, 'Which way is town?', null);
      await t.game.dm.idle();
      assert.ok(t.fake.requests.length >= 1);
      const scene = (t.fake.requests[0].messages[0].content as Array<{ text: string }>)[1].text;
      assert.match(scene, new RegExp(`- ${t.start.id} \\| ${t.start.name} \\| [^|]+ \\| ${d} tiles north-west`));
      assert.ok(!new RegExp(`${t.start.name} \\| [^|]+ \\| [^\\n]*south`).test(scene), 'never another direction');
      assert.match(scene, /WHAT NOW/);
      const system = JSON.stringify(t.fake.requests[0].system ?? '');
      assert.match(system, /DIRECTIONS AND DISTANCES/);
      assert.match(system, /Never work out, guess or reverse a direction yourself/);
    } finally {
      await t.done();
    }
  });
});

describe('Go walks the whole way and stops for trouble', () => {
  /** Out in the wilds about d tiles from the start town, on a quiet road. */
  function outThere(t: T, d = 30): void {
    const [x, y] = wildTile(t.game, d);
    t.game.leaveTo(t.a, 'world', x, y);
    teleport(t.game, t.a, x, y);
    t.a.inTown = null;
    quiet(t, t.a);
  }

  test('arrival: walked in legs to a found place 70 tiles off, "You are at" on the banner, What now no longer says Carry on', async () => {
    const t = setup();
    try {
      outThere(t, 70);
      const r = t.game.walks.go(t.a.id, `place:${t.start.id}`);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.ok(t.game.walks.walking(t.a.id));
      assert.ok(t.game.dm.history(t.a.id, null, 20).lines.some((l) => l.text.startsWith(`Walking to ${t.start.name}, `)));
      // Places coming into sight may stop it on the way: Carry on, as a player would.
      for (let i = 0; i < 4000 && !notices(t).includes(`You are at ${t.start.name}`); i++) {
        if (!t.game.walks.walking(t.a.id) && t.game.walks.carryOf(t.a.id)) assert.equal(t.game.walks.go(t.a.id, 'carry').ok, true);
        step(t);
      }
      assert.ok(notices(t).includes(`You are at ${t.start.name}`), notices(t).join(' | '));
      assert.ok(t.sent.filter((m) => m.msg.t === 'path').length >= 2, 'more than one leg (a leg is at most 48 tiles)');
      assert.equal(t.game.walks.walking(t.a.id), false);
      assert.equal(t.game.walks.carryOf(t.a.id), null);
      assert.ok(!t.game.whatNow.items(t.a).some((i) => i.kind === 'carry'));
      assert.ok(t.game.localPlace(t.a)?.id === t.start.id || Math.max(Math.abs(t.a.x - t.start.x), Math.abs(t.a.y - t.start.y)) <= 2);
    } finally {
      await t.done();
    }
  });

  test('a hostile coming at you stops it: a short line, a banner, Carry on in What now; Carry on does not stop for the same one twice; a new order ends Carry on', async () => {
    const t = setup();
    try {
      outThere(t);
      // Wolves already after you, five tiles east, when the walk starts (it moves about 11 tiles a tick at travel speed).
      t.game.life.sim.entities.set(901, entity({ id: 901, kind: 'wolves', x: t.a.x + 5, y: t.a.y, target: t.a.id }));
      assert.equal(t.game.walks.go(t.a.id, `place:${t.start.id}`).ok, true);
      step(t);
      assert.equal(t.game.walks.walking(t.a.id), false, 'stopped');
      const stops = () => t.game.dm.history(t.a.id, null, 50).lines.filter((l) => l.card === 'stopped');
      assert.equal(stops().length, 1);
      assert.match(stops()[0].speaker ?? '', /^Stopped after \d+ tiles?$/);
      assert.match(stops()[0].text, /^Wolves (is|are) coming at you from the (north|south|east|west|north-east|north-west|south-east|south-west), \d+ tiles? off\.$/i);
      assert.ok(notices(t).some((n) => /^Stopped: wolves coming$/i.test(n)), notices(t).join(' | '));
      const items = t.game.whatNow.items(t.a);
      assert.equal(items[0].key, 'carry');
      assert.equal(items[0].headline, `Carry on: ${t.start.name}`);
      assert.match(items[0].detail, /stopped: wolves coming/i);
      assert.equal(items[0].action, 'go');
      assert.ok(items.some((i) => i.kind === 'foes' && i.action === null), 'the wolves are a line with no button');
      // Carry on: the same wolves do not stop it again, and it gets there.
      assert.equal(t.game.walks.go(t.a.id, 'carry').ok, true);
      for (let i = 0; i < 200 && !notices(t).includes(`You are at ${t.start.name}`); i++) step(t);
      assert.ok(notices(t).includes(`You are at ${t.start.name}`), notices(t).join(' | '));
      assert.equal(stops().length, 1, 'no second stop for the same wolves');
      // Stopped again out there: a new move order ends the walk and its Carry on.
      outThere(t);
      t.game.life.sim.entities.set(902, entity({ id: 902, kind: 'wolves', x: t.a.x, y: t.a.y - 4, target: t.a.id }));
      assert.equal(t.game.walks.go(t.a.id, `place:${t.start.id}`).ok, true);
      step(t);
      assert.equal(stops().length, 2);
      assert.ok(t.game.walks.carryOf(t.a.id));
      t.game.requestMove(t.a.id, t.a.x + 1, t.a.y);
      assert.equal(t.game.walks.walking(t.a.id), false);
      assert.equal(t.game.walks.carryOf(t.a.id), null);
      assert.equal(t.game.walks.go(t.a.id, 'carry').ok, false, 'nothing to carry on');
    } finally {
      await t.done();
    }
  });

  test('a new place in sight stops it (not the target itself); an offer stops it with no banner', async () => {
    const t = setup();
    try {
      outThere(t);
      const other = unfound(t)[0];
      assert.equal(t.game.walks.go(t.a.id, `place:${t.start.id}`).ok, true);
      step(t);
      t.game.walks.onSight(t.a, t.start.id);
      assert.ok(t.game.walks.walking(t.a.id), 'the target coming into sight is not a stop');
      t.game.walks.onSight(t.a, other.id);
      assert.equal(t.game.walks.walking(t.a.id), false);
      const stop = t.game.dm.history(t.a.id, null, 20).lines.filter((l) => l.card === 'stopped');
      assert.equal(stop.length, 1);
      assert.match(stop[0].text, /comes into sight, /);
      assert.ok(notices(t).some((n) => /^Stopped: .+ in sight$/.test(n)));
      // An offer while walking: stopped, its card in the story, never the banner.
      assert.equal(t.game.walks.go(t.a.id, 'carry').ok, true);
      const before = notices(t).length;
      const arc = offerLead(t, t.a, unfound(t)[1].id);
      assert.equal(t.game.walks.walking(t.a.id), false);
      assert.equal(notices(t).length, before, 'no banner for an offer');
      assert.equal(cards(t, t.a, 'offer', arc.id).length, 1);
      assert.ok(t.game.whatNow.items(t.a).some((i) => i.key === 'carry'));
    } finally {
      await t.done();
    }
  });
});
