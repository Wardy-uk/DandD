// Phase 3 over HTTP: the admin AI contract (auth, validation, shape), the
// health fields NEURO's watchdog reads, typing to the DM (junk refused, rate
// limits), story paging and leads. No network: the AI is a fake.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakeTransport } from '../ai/fake.ts';
import { record } from '../ai/ledger.ts';
import { createSession } from './auth.ts';
import { Game } from './game.ts';
import { createAdminApp } from './routes-admin.ts';
import { createPublicApp } from './routes-public.ts';
import { hero } from './phase2-helpers.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';
import type { Running } from './test-helpers.ts';

const env = makeEnv();
const { ctx, clock } = env;
clock.set(new Date(2026, 11, 6, 12, 0)); // 6 Dec 2026, local noon (pinned for every call below)
const fake = fakeTransport();
const game = new Game(ctx, { seed: 4242, rngSeed: 5, aiTransport: fake, openingScenes: false });
let pub: Running;
let admin: Running;

function addPlayer(username: string): { id: number; cookie: string } {
  const r = ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run(username, 'x', clock().toISOString());
  const id = Number(r.lastInsertRowid);
  return { id, cookie: createSession(ctx, id) };
}

const wren = addPlayer('wren');
const kes = addPlayer('kes');
const ada = hero(game, wren.id, 'Ada');
const H = { 'x-quest-admin-token': ADMIN_TOKEN };

before(async () => {
  pub = await listen(createPublicApp(ctx, { game }));
  admin = await listen(createAdminApp(ctx, game));
});
after(async () => {
  await pub.close();
  await admin.close();
  env.cleanup();
});

describe('admin AI: auth and Funnel refusal', () => {
  test('no token, a wrong token, or a Funnel request: refused', async () => {
    assert.equal((await call(admin.url, 'GET', '/admin/ai')).status, 401);
    assert.equal((await call(admin.url, 'GET', '/admin/ai', { headers: { 'x-quest-admin-token': 'nope' } })).status, 401);
    assert.equal((await call(admin.url, 'GET', '/admin/ai', { headers: { ...H, 'tailscale-funnel-request': '?1' } })).status, 404);
    assert.equal((await call(admin.url, 'PUT', '/admin/ai/settings', { json: { capGbp: 10 } })).status, 401);
  });
});

describe('admin AI: the contract', () => {
  test('GET /admin/ai has every field, numbers rounded to 4 dp, sorted breakdowns, every day so far', async () => {
    const tok = { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 };
    record(ctx.db, new Date(2026, 11, 2, 10), { feature: 'name_region', playerId: null, adventurerId: null, model: 'claude-haiku-5-5', tokens: tok, costUsd: 0.123456, outcome: 'ok', fallback: false });
    record(ctx.db, new Date(2026, 11, 6, 9), { feature: 'dm_turn', playerId: wren.id, adventurerId: ada.id, model: 'claude-sonnet-5-5', tokens: tok, costUsd: 1, outcome: 'ok', fallback: false });
    record(ctx.db, new Date(2026, 11, 6, 9), { feature: 'dm_turn', playerId: wren.id, adventurerId: ada.id, model: null, tokens: tok, costUsd: 0, outcome: 'skipped_budget', fallback: false });
    record(ctx.db, new Date(2026, 10, 30, 9), { feature: 'dm_turn', playerId: wren.id, adventurerId: ada.id, model: 'claude-sonnet-5-5', tokens: tok, costUsd: 50, outcome: 'ok', fallback: false }); // last month
    const r = await call(admin.url, 'GET', '/admin/ai', { headers: H });
    assert.equal(r.status, 200);
    const b = r.body;
    assert.deepEqual(Object.keys(b).sort(), ['allowedEfforts', 'allowedModels', 'band', 'byFeature', 'byPlayer', 'capGbp', 'capPct', 'daily', 'month', 'outcomes', 'queue', 'settings', 'spentGbp', 'spentTodayGbp', 'spentUsd', 'todayAllowanceGbp'].sort());
    assert.equal(b.month, '2026-12');
    assert.equal(b.capGbp, 30);
    assert.equal(b.spentUsd, 1.1235);
    assert.equal(b.spentGbp, Math.round(1.123456 * 0.79 * 1e4) / 1e4);
    assert.equal(b.spentTodayGbp, 0.79);
    assert.equal(typeof b.capPct, 'number');
    assert.equal(typeof b.todayAllowanceGbp, 'number');
    assert.equal(b.band, 'full');
    assert.deepEqual(b.byPlayer.map((p: { username: string | null }) => p.username), ['wren', null], 'by spend, most first; unattributed calls under null');
    assert.deepEqual(b.byPlayer[0], { playerId: wren.id, username: 'wren', spentGbp: 0.79, calls: 2 });
    assert.deepEqual(b.byPlayer[1], { playerId: null, username: null, spentGbp: 0.0975, calls: 1 });
    assert.deepEqual(b.byFeature.map((f: { feature: string }) => f.feature), ['dm_turn', 'name_region']);
    assert.equal(b.daily.length, 6);
    assert.deepEqual(b.daily[0], { day: '2026-12-01', spentGbp: 0, calls: 0 });
    assert.equal(b.daily[5].day, '2026-12-06');
    assert.deepEqual(b.outcomes, { ok: 2, refusal: 0, error: 0, skipped_budget: 1 });
    assert.deepEqual(b.settings, { dmModel: 'claude-sonnet-5-5', fastModel: 'claude-haiku-5-5', dmEffort: 'low', fastEffort: 'low', plannerModel: 'claude-opus-5-5', plannerEffort: 'low', usdToGbp: 0.79, usdToGbpIsAssumption: true });
    assert.deepEqual(b.allowedModels, ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']);
    assert.deepEqual(b.allowedEfforts, ['low', 'medium', 'high']);
    assert.deepEqual(b.queue, { pending: 0 });
    for (const v of [b.capGbp, b.spentGbp, b.spentUsd, b.capPct, b.todayAllowanceGbp, b.spentTodayGbp]) assert.equal(typeof v, 'number');
  });

  test('PUT /admin/ai/settings: junk refused with field names; valid subsets take effect at once', async () => {
    const bad = async (json: unknown, fields: string[]) => {
      const r = await call(admin.url, 'PUT', '/admin/ai/settings', { headers: H, json });
      assert.equal(r.status, 400, JSON.stringify(json));
      assert.deepEqual(r.body, { error: 'invalid_body', fields });
    };
    await bad({}, []);
    await bad({ capGbp: 0 }, ['capGbp']);
    await bad({ capGbp: 1000.01 }, ['capGbp']);
    await bad({ capGbp: '20' }, ['capGbp']);
    await bad({ dmModel: 'claude-sonnet-4-5' }, ['dmModel']);
    await bad({ fastEffort: 'max' }, ['fastEffort']);
    // Phase 4a: the planner tier, with the same allowed lists.
    await bad({ plannerModel: 'claude-opus-4-8' }, ['plannerModel']);
    await bad({ plannerModel: null }, ['plannerModel']);
    await bad({ plannerEffort: 'max' }, ['plannerEffort']);
    await bad({ plannerEffort: 3 }, ['plannerEffort']);
    await bad({ usdToGbp: 5.5 }, ['usdToGbp']);
    await bad({ usdToGbp: null }, ['usdToGbp']);
    await bad({ capGbp: 10, extra: true }, ['extra']);
    const empty = await call(admin.url, 'PUT', '/admin/ai/settings', { headers: H });
    assert.deepEqual([empty.status, empty.body], [400, { error: 'invalid_body', fields: [] }]);
    const ok = await call(admin.url, 'PUT', '/admin/ai/settings', { headers: H, json: { capGbp: 1, dmModel: 'claude-opus-5-5', usdToGbp: 0.8 } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.capGbp, 1);
    assert.equal(ok.body.settings.dmModel, 'claude-opus-5-5');
    assert.equal(ok.body.settings.usdToGbpIsAssumption, false);
    assert.equal(ok.body.settings.fastModel, 'claude-haiku-5-5', 'omitted fields keep their values');
    assert.equal(ok.body.band, 'lean', 'over today’s allowance at a 1 GBP cap');
    const log = ctx.db.prepare('SELECT changes FROM ai_settings_log').all() as Array<{ changes: string }>;
    assert.equal(log.length, 1, 'recorded');
    // NEURO's watchdog fields.
    const h = await call(admin.url, 'GET', '/admin/health', { headers: H });
    assert.equal(h.status, 200);
    assert.equal(typeof h.body.aiCapPct, 'number');
    assert.equal(h.body.aiBand, 'lean');
    assert.ok(h.body.aiCapPct > 80);
    const planner = await call(admin.url, 'PUT', '/admin/ai/settings', { headers: H, json: { plannerModel: 'claude-sonnet-5-5', plannerEffort: 'medium' } });
    assert.equal(planner.status, 200);
    assert.equal(planner.body.settings.plannerModel, 'claude-sonnet-5-5');
    assert.equal(planner.body.settings.plannerEffort, 'medium');
    assert.equal(planner.body.settings.dmModel, 'claude-opus-5-5', 'omitted fields keep their values');
    assert.equal((await call(admin.url, 'GET', '/admin/ai', { headers: H })).body.settings.plannerModel, 'claude-sonnet-5-5', 'stored, and read back');
    // Put things back for the tests below.
    await call(admin.url, 'PUT', '/admin/ai/settings', { headers: H, json: { capGbp: 30, dmModel: 'claude-sonnet-5-5', plannerModel: 'claude-opus-5-5', plannerEffort: 'low' } });
  });
});

describe('typing to the DM over HTTP', () => {
  test('junk is refused (400), never trimmed to fit; other players’ adventurers are not yours', async () => {
    const say = (json: unknown, cookie = wren.cookie, id = ada.id) => call(pub.url, 'POST', `/api/adventurers/${id}/say`, { cookie, json });
    for (const json of [{}, { text: '' }, { text: '   ' }, { text: 'x'.repeat(501) }, { text: 42 }, { text: null }, { text: 'hi\u0007' }, { text: 'two\nlines' }, { text: 'tab\there' }, { text: 'hi', npc: 'smith' }, { text: 'hi', npc: 0 }, { text: 'hi', other: 1 }]) {
      const r = await say(json);
      assert.equal(r.status, 400, JSON.stringify(json));
    }
    assert.equal((await say({ text: 'hello' }, kes.cookie)).status, 404);
    assert.equal((await call(pub.url, 'POST', `/api/adventurers/${ada.id}/say`, { json: { text: 'hi' } })).status, 401);
  });

  test('202 and the reply arrives as story lines; a second message straight away is 429', async () => {
    fake.script.push({ text: 'Mud to the ankles.' });
    const r = await call(pub.url, 'POST', `/api/adventurers/${ada.id}/say`, { cookie: wren.cookie, json: { text: 'x'.repeat(500) } });
    assert.equal(r.status, 202, '500 characters is allowed');
    const again = await call(pub.url, 'POST', `/api/adventurers/${ada.id}/say`, { cookie: wren.cookie, json: { text: 'and again' } });
    assert.equal(again.status, 429);
    await game.dm.idle();
    const h = await call(pub.url, 'GET', `/api/adventurers/${ada.id}/story`, { cookie: wren.cookie });
    assert.equal(h.status, 200);
    assert.deepEqual(h.body.lines.map((l: { kind: string }) => l.kind), ['player', 'dm']);
    assert.equal(h.body.lines[1].text, 'Mud to the ankles.');
    assert.equal(h.body.more, false);
  });

  test('story paging and its junk', async () => {
    for (let i = 0; i < 5; i++) game.dm.addLine([ada], 'system', null, `line ${i}`, null);
    const page = await call(pub.url, 'GET', `/api/adventurers/${ada.id}/story?limit=3`, { cookie: wren.cookie });
    assert.deepEqual(page.body.lines.map((l: { text: string }) => l.text), ['line 2', 'line 3', 'line 4']);
    assert.equal(page.body.more, true);
    const older = await call(pub.url, 'GET', `/api/adventurers/${ada.id}/story?limit=3&before=${page.body.lines[0].id}`, { cookie: wren.cookie });
    assert.deepEqual(older.body.lines.map((l: { text: string }) => l.text).slice(-2), ['line 0', 'line 1']);
    for (const q of ['limit=0', 'limit=101', 'limit=abc', 'before=-1', 'before=1.5', 'foo=1']) {
      assert.equal((await call(pub.url, 'GET', `/api/adventurers/${ada.id}/story?${q}`, { cookie: wren.cookie })).status, 400, q);
    }
    assert.equal((await call(pub.url, 'GET', `/api/adventurers/${ada.id}/story`, { cookie: kes.cookie })).status, 404);
  });

  test('leads and the world’s NPCs', async () => {
    const l = await call(pub.url, 'GET', `/api/adventurers/${ada.id}/leads`, { cookie: wren.cookie });
    assert.deepEqual(l.body, { leads: [] });
    const start = game.discoveredPlaces().find((p) => p.start);
    assert.ok(start);
    game.npcs.ensure(start.id);
    const w = await call(pub.url, 'GET', '/api/world', { cookie: wren.cookie });
    assert.ok(w.body.npcs.length >= 8);
    assert.ok(w.body.npcs.every((n: Record<string, unknown>) => Object.keys(n).sort().join() === 'id,name,placeId,role,title,x,y'), 'only what anyone can see (title added in 3b)');
    const bounty = await call(pub.url, 'POST', `/api/adventurers/${ada.id}/bounty`, { cookie: wren.cookie, json: { wanted: 5 } });
    assert.equal(bounty.status, 400);
  });
});
