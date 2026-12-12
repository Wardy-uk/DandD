// Phase 5c: mysteries end to end on the fake AI with the proof scenario as a
// fixture (src/server/mystery-fixture.ts, invented text). Seeding (one
// transaction, one retry, the nightly retry, the cap, never two in flight,
// boot), the stage gate in every scene and payload, stages by either route,
// checks (the failed-check note, a natural 20's glimpse), escalation on an
// injected clock (one step per game day, unless, guardrails, paused, never
// before first contact or after resolution), missing people, each resolving
// condition, and the Open questions rules. Every test pins its clock.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AiParams } from '../ai/client.ts';
import { fakeTransport } from '../ai/fake.ts';
import type { FakeTransport } from '../ai/fake.ts';
import { record } from '../ai/ledger.ts';
import { BIG_MOMENT } from '../ai/prompts.ts';
import type { CheckResult } from '../rules/talk.ts';
import { buildPublicScene, buildScene } from './context.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { FAILED_CHECK_NOTE, RETRY_MS } from './mysteries.ts';
import type { MysteryRow } from './mysteries.ts';
import { proofSeed, proofTexts } from './mystery-fixture.ts';
import { addPlayer, hero, teleport } from './phase2-helpers.ts';
import { makeEnv } from './test-helpers.ts';

const SEED = 424242;
const MIN = 60_000;
/** One game day is four real hours (the clock runs at x6). */
const GAME_DAY_REAL = 4 * 3_600_000;

function setup(script: FakeTransport['script'] = []) {
  const env = makeEnv();
  const fake = fakeTransport(script);
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 7, aiTransport: fake, openingScenes: false });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  const db = env.ctx.db;
  const pick = (kind: string): { id: string; x: number; y: number } => {
    const p = db.prepare('SELECT id, x, y FROM places WHERE rx = 0 AND ry = 0 AND kind = ? ORDER BY id LIMIT 1').get(kind) as { id: string; x: number; y: number } | undefined;
    assert.ok(p, kind);
    return p;
  };
  const town = pick('hamlet');
  const held = pick('cave');
  const shut = pick('farmstead');
  const fixture = proofSeed({ town: town.id, held: held.id, shut: shut.id });
  const done = async (): Promise<void> => {
    await game.mysteries.idle();
    await game.arcs.idle();
    await game.dm.idle();
    env.cleanup();
  };
  return { env, db, game, fake, a, town, held, shut, fixture, done };
}
type T = ReturnType<typeof setup>;

/** Seeds the fixture into region (0, 0) through the real seed path (one fake reply). */
async function seeded(t: T): Promise<MysteryRow> {
  t.fake.script.push({ text: JSON.stringify(t.fixture) });
  assert.deepEqual(t.game.mysteries.seed(0, 0), { ok: true });
  await t.game.mysteries.idle();
  const m = t.game.mysteries.active(0, 0);
  assert.ok(m, 'seeded');
  return m;
}

function second(t: T, name: string): Adv {
  const p = addPlayer(t.env, `${name}-player`);
  const b = hero(t.game, p, name);
  t.game.playerConnection(p, 1);
  t.game.attach(b.id, 1);
  return b;
}

/** Stands an adventurer in the hamlet and makes the arrival (first contact the first time). */
function arriveTown(t: T, a: Adv): number | null {
  teleport(t.game, a, t.town.x, t.town.y);
  return t.game.mysteries.arrive(a, t.town.id);
}

/** The fact id of a fixture fact, by its text. */
function factId(t: T, m: MysteryRow, key: string): number {
  const text = (t.fixture.facts as Array<{ key: string; text: string }>).find((f) => f.key === key)?.text;
  const r = t.db.prepare('SELECT id FROM facts WHERE mystery_id = ? AND text = ?').get(m.id, text ?? '') as { id: number } | undefined;
  assert.ok(r, key);
  return Number(r.id);
}
const factText = (t: T, key: string): string => (t.fixture.facts as Array<{ key: string; text: string }>).find((f) => f.key === key)?.text as string;
const threadId = (t: T, m: MysteryRow, idx: number): number => Number((t.db.prepare('SELECT id FROM mystery_threads WHERE mystery_id = ? AND idx = ?').get(m.id, idx) as { id: number }).id);
const npcByName = (t: T, name: string): number => Number((t.db.prepare('SELECT id FROM npcs WHERE name = ?').get(name) as { id: number }).id);
const harms = (t: T, m: MysteryRow) => t.db.prepare('SELECT step_idx, kind, applied_at, skipped, undone_at FROM mystery_harms WHERE mystery_id = ? ORDER BY step_idx').all(m.id) as Array<{ step_idx: number; kind: string; applied_at: string | null; skipped: string | null; undone_at: string | null }>;

function roll(over: Partial<CheckResult>): CheckResult {
  return { stat: 'wits', skill: 'notice', difficulty: 'normal', dc: 12, rolls: [14], kept: 14, bonus: 2, total: 16, passed: true, ...over };
}

/** The mystery tick at the pinned clock's now. */
function tick(t: T): void {
  t.game.mysteries.tick(t.env.clock().getTime());
}
/** Moves the pinned clock on (the mystery tick runs at most once a real minute). */
function later(t: T, ms: number): void {
  t.env.clock.advance(Math.max(ms, MIN + 1000));
}

const allText = (t: T): string[] => [...proofTexts(t.fixture), ...(t.fixture.threads as Array<{ question: string }>).map((q) => q.question)];

describe('seeding', () => {
  test('a valid seed inserts everything in one transaction: people, threads, hidden facts by stage, the ward, the attempt; no prose outside facts and threads', async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      assert.equal(m.placeId, t.town.id);
      assert.equal(m.firstContactAt, null);
      assert.equal(t.fake.requests.length, 1);
      const req = t.fake.requests[0];
      assert.equal(req.max_tokens, 16_000);
      assert.equal(Number((t.db.prepare('SELECT COUNT(*) AS n FROM mystery_threads WHERE mystery_id = ?').get(m.id) as { n: number }).n), 3);
      const facts = t.db.prepare('SELECT stage, hidden, source FROM facts WHERE mystery_id = ? ORDER BY id').all(m.id) as Array<{ stage: number; hidden: number; source: string }>;
      assert.equal(facts.length, 8, 'the hook and seven facts');
      assert.ok(facts.every((f) => Number(f.hidden) === 1 && f.source === 'dm'));
      assert.deepEqual(facts.map((f) => Number(f.stage)), [1, 1, 1, 2, 2, 3, 3, 3]);
      const people = t.db.prepare("SELECT name, named_by, role FROM npcs WHERE mystery_id = ? ORDER BY id").all(m.id) as Array<{ name: string; named_by: string; role: string }>;
      assert.deepEqual(people.map((p) => [p.name, p.named_by, p.role]), [['Tamsin Reed', 'dm', 'local'], ['Rowan Hale', 'dm', 'local']]);
      assert.ok(t.db.prepare("SELECT 1 FROM facts WHERE id = ? AND hidden = 0 AND source = 'engine'").get(m.seed.wardFactId), 'the ward is open engine canon');
      const att = t.db.prepare('SELECT attempt, ok, why FROM mystery_attempts').all() as Array<{ attempt: number; ok: number; why: string | null }>;
      assert.deepEqual(att.map((x) => [Number(x.attempt), Number(x.ok), x.why]), [[1, 1, null]]);
      const json = JSON.stringify(m.seed) + JSON.stringify(t.game.mysteries.adminView());
      for (const s of allText(t)) assert.ok(!json.includes(s), 'the normalised seed and the admin view carry no prose');
    } finally {
      await t.done();
    }
  });

  test('refused then valid: the retry carries the codes; refused twice: no mystery, two attempt rows, and the nightly run tries again once a real day', async () => {
    const t = setup();
    try {
      const bad = structuredClone(t.fixture) as Record<string, any>;
      bad.stages[0].routes = bad.stages[0].routes.slice(0, 1);
      t.fake.script.push({ text: JSON.stringify(bad) }, { text: JSON.stringify(t.fixture) });
      t.game.mysteries.seed(0, 0);
      await t.game.mysteries.idle();
      assert.ok(t.game.mysteries.active(0, 0));
      const retry = JSON.stringify(t.fake.requests[1].messages);
      assert.match(retry, /ladder@stage2/);
      assert.deepEqual((t.db.prepare('SELECT ok FROM mystery_attempts ORDER BY id').all() as Array<{ ok: number }>).map((r) => Number(r.ok)), [0, 1]);
    } finally {
      await t.done();
    }
    const u = setup();
    try {
      const bad = structuredClone(u.fixture) as Record<string, any>;
      bad.settlement_id = 'nowhere';
      u.fake.script.push({ text: JSON.stringify(bad) }, { text: JSON.stringify(bad) });
      u.game.mysteries.seed(0, 0);
      await u.game.mysteries.idle();
      assert.equal(u.game.mysteries.active(0, 0), null);
      assert.deepEqual((u.db.prepare('SELECT attempt, ok, why FROM mystery_attempts ORDER BY id').all() as Array<{ attempt: number; ok: number; why: string }>).map((r) => [Number(r.attempt), Number(r.ok), r.why]), [
        [1, 0, 'bad_settlement'],
        [2, 0, 'bad_settlement'],
      ]);
      const calls = u.fake.requests.length;
      u.game.mysteries.nightly([{ rx: 0, ry: 0 }]);
      await u.game.mysteries.idle();
      assert.equal(u.fake.requests.length, calls, 'not again the same real day');
      u.env.clock.advance(RETRY_MS + MIN);
      u.fake.script.push({ text: JSON.stringify(u.fixture) });
      u.game.mysteries.nightly([{ rx: 0, ry: 0 }]);
      await u.game.mysteries.idle();
      assert.ok(u.game.mysteries.active(0, 0), 'the nightly run seeds it a day later');
    } finally {
      await u.done();
    }
  });

  test('at the cap: no call and a skipped row; never two in flight; one active mystery per region; boot seeds the start region', async () => {
    const t = setup();
    try {
      record(t.db, t.env.clock(), { feature: 'test', playerId: null, adventurerId: null, model: 'claude-sonnet-5-5', tokens: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 }, costUsd: 1000, outcome: 'ok', fallback: false });
      assert.equal(t.game.ai.band(), 'capped');
      assert.deepEqual(t.game.mysteries.seed(0, 0), { ok: false, error: 'capped' });
      assert.equal(t.fake.requests.length, 0);
      assert.ok(t.db.prepare("SELECT 1 FROM ai_ledger WHERE feature = 'mystery_seed' AND outcome = 'skipped_budget'").get());
      assert.equal((t.db.prepare('SELECT why FROM mystery_attempts').get() as { why: string }).why, 'capped', 'an attempt row, so the nightly run tries again');
    } finally {
      await t.done();
    }
    const u = setup();
    try {
      u.fake.script.push({ text: JSON.stringify(u.fixture) });
      u.game.mysteries.boot();
      assert.deepEqual(u.game.mysteries.seed(0, 0), { ok: false, error: 'in_flight' });
      await u.game.mysteries.idle();
      assert.equal(u.fake.requests.length, 1, 'one call');
      assert.ok(u.game.mysteries.active(0, 0), 'boot seeded the start region');
      assert.deepEqual(u.game.mysteries.seed(0, 0), { ok: false, error: 'active' });
      u.game.mysteries.boot();
      await u.game.mysteries.idle();
      assert.equal(u.fake.requests.length, 1, 'boot does nothing once seeded');
    } finally {
      await u.done();
    }
  });
});

describe('the stage gate', () => {
  test('stage 1 never sees a stage 2 fact in its scene, a shared scene or its payload; a shared table shows only what every member holds; sceneFact refuses an ungated fact', async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      const kes = second(t, 'Kes');
      assert.equal(arriveTown(t, t.a), m.id, 'the first arrival is the hook');
      assert.equal(t.game.mysteries.stageOf(t.a.id, m.id), 1);
      teleport(t.game, kes, t.town.x + 1, t.town.y);
      const later2 = [factText(t, 'ringer'), factText(t, 'boots'), factText(t, 'held'), factText(t, 'faces'), factText(t, 'chapel')];
      const own = buildScene(t.game, t.a, { members: [t.a], npcId: null, pace: 'normal', hook: false });
      assert.ok(own.includes(factText(t, 'rope')), 'a stage 1 fact about the hamlet is in her scene');
      for (const s of later2) assert.ok(!own.includes(s), 'no later stage in her scene');
      // Kes has not met it: nothing of it in his scene, and the shared table shows only what both hold.
      const his = buildScene(t.game, kes, { members: [kes], npcId: null, pace: 'normal', hook: false });
      assert.ok(!his.includes(factText(t, 'rope')));
      const shared = buildPublicScene(t.game, t.a, [t.a, kes], 'normal', m.id);
      for (const s of [factText(t, 'rope'), (t.fixture.hook as { text: string }).text, ...later2]) assert.ok(!shared.includes(s), 'a shared table shows only what all hold');
      const alone = buildPublicScene(t.game, t.a, [t.a], 'normal', m.id);
      assert.ok(alone.includes((t.fixture.hook as { text: string }).text), 'the hook, to the one who reached it');
      // The payload: her own threads only, no stage, no route, no answer she has not learned, no unopened thread.
      const panel = JSON.stringify(t.game.knowledge.panel(t.a.id));
      for (const s of later2) assert.ok(!panel.includes(s));
      assert.ok(panel.includes('Who rings the bell in the tower?'));
      assert.ok(!panel.includes('Where is Rowan Hale?'), 'a thread of stage 2 is not open to her');
      assert.ok(!/stage|route|answerFact|opens/i.test(panel));
      assert.equal(t.game.knowledge.panel(kes.id).threads.length, 0);
      const st = t.game.dm.turnState(t.a);
      assert.equal(t.game.dm.sceneFact(st, factId(t, m, 'ringer')), false, 'an ungated fact is refused');
      assert.equal(t.game.dm.sceneFact(st, factId(t, m, 'rope')), false, 'not at a table where Kes has not reached it');
      teleport(t.game, kes, t.town.x + 40, t.town.y + 40);
      assert.equal(t.game.dm.sceneFact(t.game.dm.turnState(t.a), factId(t, m, 'rope')), true, 'alone, her stage 1 fact is hers to note');
      assert.equal(t.game.dm.exec('note_knowledge', { knowledge_id: null, status: 'known', fact_id: factId(t, m, 'ringer'), text: null, source: null, to: null, relation: null, contradicted_by: null, thread: null }, st).ok, false);
    } finally {
      await t.done();
    }
  });
});

describe('stages and checks', () => {
  test('the hook arrival is a big moment on the DM tier; a clue moves a stage, opens its threads, and the next turn reveals it as a big moment', async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      teleport(t.game, t.a, t.town.x, t.town.y);
      const from = t.fake.requests.length;
      t.fake.script.push({ text: 'Rain. The bell. Nobody in the tower.' });
      for (const fn of t.game.hooks.arrive) fn(t.a, t.town.id);
      await t.game.dm.idle();
      assert.ok(t.db.prepare("SELECT 1 FROM ai_ledger WHERE feature = 'scene_mystery_hook'").get(), 'the hook scene');
      const hookReq = t.fake.requests.slice(from).find((r) => JSON.stringify(r).includes((t.fixture.hook as { text: string }).text));
      assert.ok(hookReq, 'the hook reaches that call');
      assert.ok(JSON.stringify(hookReq).includes(BIG_MOMENT.slice(0, 40)), 'as a big moment');
      t.game.knowledge.learn(t.a.id, { status: 'known', factId: factId(t, m, 'rope'), sourceKind: 'seen', placeId: t.town.id, threadId: threadId(t, m, 0) });
      t.game.mysteries.evaluate(t.a);
      assert.equal(t.game.mysteries.stageOf(t.a.id, m.id), 2);
      assert.deepEqual(t.game.mysteries.openedThreads(t.a.id).map((x) => x.question), ['Who rings the bell in the tower?', 'Where is Rowan Hale?']);
      t.env.clock.advance(2000);
      const at = t.fake.requests.length;
      t.fake.script.push({ text: 'Something shifts.' });
      assert.deepEqual(t.game.dm.say(t.a.id, 'I look at the rope again', null), { ok: true });
      await t.game.dm.idle();
      const req: AiParams = t.fake.requests[at];
      const body = JSON.stringify(req);
      assert.match(body, /STAGE REVEALED/);
      assert.ok(body.includes(BIG_MOMENT.slice(0, 40)));
      assert.ok(body.includes(factText(t, 'ringer')), 'stage 2 now reaches her scene');
      assert.ok(!body.includes(factText(t, 'held')), 'stage 3 still does not');
    } finally {
      await t.done();
    }
  });

  test('the other route: a passed check at the hamlet; a failed one still moves (the note); a natural 20 gives a glimpse, suspected, no stage, big', async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      arriveTown(t, t.a);
      const kes = second(t, 'Kes');
      arriveTown(t, kes);
      const fail = t.game.mysteries.onCheck({ speaker: kes, placeId: t.town.id }, roll({ kept: 3, total: 5, passed: false }), null);
      assert.ok(fail.lines.includes(FAILED_CHECK_NOTE));
      assert.equal(t.game.mysteries.stageOf(kes.id, m.id), 1);
      const pass = t.game.mysteries.onCheck({ speaker: kes, placeId: t.town.id }, roll({}), null);
      assert.equal(pass.big, false);
      assert.equal(t.game.mysteries.stageOf(kes.id, m.id), 2, 'a passed matching check is the second route');
      const easy = t.game.mysteries.onCheck({ speaker: t.a, placeId: t.town.id }, roll({ difficulty: 'easy', dc: 8 }), null);
      assert.equal(easy.lines.length, 0);
      assert.equal(t.game.mysteries.stageOf(t.a.id, m.id), 1, 'an easier check than asked does not meet it');
      const nat = t.game.mysteries.onCheck({ speaker: t.a, placeId: t.town.id }, roll({ stat: 'might', skill: 'athletics', kept: 20, total: 22 }), null);
      assert.equal(nat.big, true);
      assert.match(nat.lines.join('\n'), /^GLIMPSE/m);
      assert.equal(t.game.mysteries.stageOf(t.a.id, m.id), 1, 'a glimpse is never a stage');
      // Nick's rule: the glimpse's own words, never the fact's, to the DM and in their row.
      const glimpsed = (t.fixture.facts as Array<{ stage: number; text: string; glimpse: string }>).filter((x) => x.stage === 2);
      const line = nat.lines.find((l) => l.startsWith('GLIMPSE')) as string;
      assert.ok(glimpsed.some((x) => line.endsWith(x.glimpse)), 'the DM gets the glimpse wording');
      for (const x of t.fixture.facts as Array<{ text: string }>) assert.ok(!line.includes(x.text), 'never a fact');
      const g = t.db.prepare("SELECT status, source_kind, via, thread_id, text, fact_id, rel_fact_id FROM knowledge WHERE adventurer_id = ? AND via = 'glimpse'").get(t.a.id) as { status: string; source_kind: string; via: string; thread_id: number | null; text: string; fact_id: number | null; rel_fact_id: number };
      assert.deepEqual([g.status, g.source_kind, g.via], ['suspected', 'hunch', 'glimpse']);
      assert.equal(g.fact_id, null, 'the row holds no fact');
      assert.ok(glimpsed.some((x) => x.glimpse === g.text), 'their row is the glimpse wording');
      for (const x of t.fixture.facts as Array<{ text: string }>) assert.ok(!g.text.includes(x.text));
      // A second natural 20 glimpses the other stage 2 fact, then nothing (each once); a fact with no wording never.
      const again = t.game.mysteries.onCheck({ speaker: t.a, placeId: t.town.id }, roll({ stat: 'might', skill: 'athletics', kept: 20, total: 22 }), null);
      assert.equal(again.big, true);
      const third = t.game.mysteries.onCheck({ speaker: t.a, placeId: t.town.id }, roll({ stat: 'might', skill: 'athletics', kept: 20, total: 22 }), null);
      assert.equal(third.big, false, 'nothing left to glimpse at this stage');
      const seeds = t.db.prepare('SELECT seed FROM mysteries').get() as { seed: string };
      for (const x of t.fixture.facts as Array<{ text: string }>) assert.ok(!seeds.seed.includes(x.text), 'the stored seed holds glimpse wording, never fact text');
      assert.ok(g.thread_id !== null, 'filed under a thread');
      const guesses = t.game.knowledge.panel(t.a.id).threads.flatMap((x) => x.guesses);
      assert.deepEqual(guesses.map((x) => x.source), ['A glimpse', 'A glimpse'], 'both, under Your guesses');
    } finally {
      await t.done();
    }
  });
});

describe('escalation and resolution (the proof scenario)', () => {
  test('nothing before first contact', async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      for (let i = 0; i < 4; i++) {
        later(t, GAME_DAY_REAL);
        tick(t);
      }
      assert.deepEqual(harms(t, m), []);
      assert.equal(t.game.mysteries.nextStep(m), null);
    } finally {
      await t.done();
    }
  });

  test('hook, two routes, a missing miller, one step per game day, paused, unless, found, resolved; the others keep their threads; a newcomer meets the changed world only', async () => {
    const t = setup();
    try {
      let m = await seeded(t);
      const rowan = npcByName(t, 'Rowan Hale');
      arriveTown(t, t.a);
      m = t.game.mysteries.get(m.id) as MysteryRow;
      assert.ok(m.firstContactAt, 'the escalation clock starts at first contact');
      const kes = second(t, 'Kes');
      arriveTown(t, kes);
      // Day 1, 08:00. The first midnight is 16 game hours away: 160 real minutes.
      later(t, 150 * MIN);
      tick(t);
      assert.deepEqual(harms(t, m), [], 'not yet');
      later(t, 11 * MIN);
      tick(t);
      assert.deepEqual(harms(t, m).map((h) => [h.step_idx, h.kind, h.applied_at !== null]), [[0, 'npc_missing', true]], 'the miller is taken after the first midnight');
      assert.ok(!t.game.npcs.publicAt(t.town.id).some((n) => n.id === rowan), 'gone from the payload');
      assert.match(buildScene(t.game, t.a, { members: [t.a], npcId: null, pace: 'normal', hook: false }), /Missing from here \(GONE[^\n]*Rowan Hale/);
      later(t, 2 * MIN);
      tick(t);
      assert.equal(harms(t, m).length, 1, 'the ward step is due too, but one step per game day');
      t.game.worldTick.pause();
      later(t, GAME_DAY_REAL);
      tick(t);
      assert.equal(harms(t, m).length, 1, 'a paused world holds');
      t.game.worldTick.resume();
      later(t, 2 * MIN);
      tick(t);
      assert.deepEqual(harms(t, m).map((h) => h.kind), ['npc_missing', 'ward_fails']);
      assert.ok(t.game.knowledge.supersededBy(m.seed.wardFactId as number), 'the ward fact is superseded');
      // Kes reaches stage 2 by the check route, Ada by the clue; then the place_shuts step (unless stage 2) is skipped.
      t.game.mysteries.onCheck({ speaker: kes, placeId: t.town.id }, roll({}), null);
      t.game.knowledge.learn(t.a.id, { status: 'known', factId: factId(t, m, 'rope'), sourceKind: 'seen', placeId: t.town.id });
      t.game.mysteries.evaluate(t.a);
      assert.equal(t.game.mysteries.stageOf(t.a.id, m.id), 2);
      later(t, 2 * GAME_DAY_REAL);
      tick(t);
      assert.deepEqual(harms(t, m).map((h) => [h.kind, h.skipped]), [['npc_missing', null], ['ward_fails', null], ['place_shuts', 'unless']]);
      // Ada learns the boots (stage 3), walks to the cave and finds him: the harm is undone and the mystery resolves.
      t.game.knowledge.learn(t.a.id, { status: 'known', factId: factId(t, m, 'boots'), sourceKind: 'seen', placeId: t.town.id });
      t.game.mysteries.evaluate(t.a);
      assert.equal(t.game.mysteries.stageOf(t.a.id, m.id), 3);
      teleport(t.game, t.a, t.held.x, t.held.y);
      t.game.mysteries.arrive(t.a, t.held.id);
      m = t.game.mysteries.get(m.id) as MysteryRow;
      assert.equal(m.status, 'resolved');
      assert.equal(m.resolvedBy, t.a.id);
      assert.ok(t.game.npcs.publicAt(t.town.id).some((n) => n.id === rowan), 'he is back');
      assert.ok(harms(t, m).filter((h) => h.applied_at).every((h) => h.undone_at), 'harms undone');
      assert.ok(t.db.prepare("SELECT 1 FROM facts WHERE text = 'The ward here holds again.' AND hidden = 0").get());
      assert.ok(t.db.prepare("SELECT 1 FROM facts WHERE text = 'The trouble here is over.' AND hidden = 0").get());
      assert.ok(t.db.prepare("SELECT 1 FROM world_events WHERE kind = 'mystery'").get());
      // After resolution: no more steps, however long.
      const n = harms(t, m).length;
      later(t, 5 * GAME_DAY_REAL);
      tick(t);
      assert.equal(harms(t, m).length, n);
      // Kes keeps his own threads and stage.
      assert.equal(t.game.mysteries.stageOf(kes.id, m.id), 2);
      assert.equal(t.game.knowledge.panel(kes.id).threads.length, 2);
      // A newcomer: the changed world, no first contact, none of Ada's explanation.
      const wil = second(t, 'Wil');
      assert.equal(arriveTown(t, wil), null);
      assert.equal(t.game.knowledge.panel(wil.id).threads.length, 0);
      const scene = buildScene(t.game, wil, { members: [wil], npcId: null, pace: 'normal', hook: false });
      assert.ok(scene.includes('The trouble here is over.'));
      for (const s of allText(t)) assert.ok(!scene.includes(s), 'none of the mystery prose');
    } finally {
      await t.done();
    }
  });

  test('guardrails at apply time: a person who has died since is skipped, never harmed', async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      arriveTown(t, t.a);
      t.game.npcs.kill(npcByName(t, 'Rowan Hale'), null);
      later(t, 161 * MIN);
      tick(t);
      assert.deepEqual(harms(t, m).map((h) => [h.kind, h.skipped]), [['npc_missing', 'protected']]);
    } finally {
      await t.done();
    }
  });

  test('the other resolving conditions: a check at the place, and a foe beaten there, only at the last stage', async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      arriveTown(t, t.a);
      const set = (res: unknown): void => {
        const seed = { ...m.seed, resolution: res };
        t.db.prepare('UPDATE mysteries SET seed = ? WHERE id = ?').run(JSON.stringify(seed), m.id);
      };
      set({ k: 'check_at', placeId: t.town.id, stat: 'wits', skill: null, dc: 'normal' });
      t.game.mysteries.onCheck({ speaker: t.a, placeId: t.town.id }, roll({ stat: 'wits', skill: 'lore' }), null);
      assert.equal(t.game.mysteries.get(m.id)?.status, 'active', 'not before the last stage');
      // Kes rolls it at a table with Ada, who has reached the last stage: the table resolves it, in her name.
      const kes = second(t, 'Kes');
      arriveTown(t, kes);
      t.db.prepare('UPDATE mystery_progress SET stage = 3 WHERE adventurer_id = ?').run(t.a.id);
      t.game.mysteries.onCheck({ speaker: kes, placeId: t.town.id, members: [kes] }, roll({ stat: 'wits', skill: 'lore' }), null);
      assert.equal(t.game.mysteries.get(m.id)?.status, 'active', 'alone, Kes is not at the last stage');
      t.game.mysteries.onCheck({ speaker: kes, placeId: t.town.id, members: [kes, t.a] }, roll({ stat: 'wits', skill: 'lore' }), null);
      assert.equal(t.game.mysteries.get(m.id)?.status, 'resolved');
      assert.equal(t.game.mysteries.get(m.id)?.resolvedBy, t.a.id);
    } finally {
      await t.done();
    }
    const u = setup();
    try {
      const m = await seeded(u);
      arriveTown(u, u.a);
      const seed = { ...m.seed, resolution: { k: 'defeat_at', placeId: u.held.id, species: 'wolves' } };
      u.db.prepare('UPDATE mysteries SET seed = ? WHERE id = ?').run(JSON.stringify(seed), m.id);
      u.db.prepare('UPDATE mystery_progress SET stage = 3 WHERE adventurer_id = ?').run(u.a.id);
      teleport(u.game, u.a, u.held.x, u.held.y);
      u.game.mysteries.arrive(u.a, u.held.id);
      assert.ok(u.a.fightId !== null, 'what waited there attacks');
      const end = (u.game.mysteries as unknown as { onFightEnd(s: unknown): void }).onFightEnd.bind(u.game.mysteries);
      end({ source: { kind: 'mystery', mysteryId: m.id, step: -1 }, status: 'won', combatants: [{ side: 'hero', advId: u.a.id }] });
      assert.equal(u.game.mysteries.get(m.id)?.status, 'resolved');
    } finally {
      await u.done();
    }
  });
});

describe('Open questions', () => {
  test("Nick's rules: a false lead stays under Found until they learn otherwise; the answer is their own row; empty guesses; answered stays", async () => {
    const t = setup();
    try {
      const m = await seeded(t);
      arriveTown(t, t.a);
      const bell = threadId(t, m, 0);
      const lead = t.game.knowledge.learn(t.a.id, { status: 'claim', text: 'The sexton rings it.', sourceKind: 'heard', threadId: bell });
      let th = t.game.knowledge.panel(t.a.id).threads[0];
      assert.deepEqual(th.found.map((x) => x.text), ['The sexton rings it.'], 'a false lead held is under Found: the engine never says it is false');
      assert.deepEqual(th.guesses, []);
      assert.equal(th.answered, null);
      t.game.knowledge.setStatus(lead, 'contradicted', 'he was at the inn all evening');
      th = t.game.knowledge.panel(t.a.id).threads[0];
      assert.deepEqual(th.found, []);
      assert.deepEqual(th.nowhere.map((x) => [x.text, x.by]), [['The sexton rings it.', 'he was at the inn all evening']]);
      // Answered: by learning the answer as known (stage 2 opens it to her).
      t.db.prepare('UPDATE mystery_progress SET stage = 2 WHERE adventurer_id = ?').run(t.a.id);
      t.game.knowledge.learn(t.a.id, { status: 'known', factId: factId(t, m, 'ringer'), sourceKind: 'seen', threadId: bell });
      t.game.mysteries.evaluate(t.a);
      th = t.game.knowledge.panel(t.a.id).threads.find((x) => x.id === bell) as typeof th;
      assert.ok(th.answered, 'answered stays in the group');
      assert.equal(th.answered.text, factText(t, 'ringer'));
      assert.ok(t.game.knowledge.panel(t.a.id).fresh > 0, 'thread changes count towards N new');
    } finally {
      await t.done();
    }
  });
});
