// Phase 4b admin API (NEURO's World tab): the chart, the living world's state
// and pause, ticks (run, list, detail) and per-region rollback. Token guard,
// Funnel refusal, 400s for junk, 409s, and a rollback refused with its
// conflicts named. Every test pins the clock it uses.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AiTransport } from '../ai/client.ts';
import { fakeMessage } from '../ai/fake.ts';
import { dayOf } from '../rules/jobs.ts';
import { bandFormsAt, bandFormsOn } from '../rules/living.ts';
import { Game } from './game.ts';
import { addPlayer, hero } from './phase2-helpers.ts';
import { createAdminApp } from './routes-admin.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';

const SEED = 424242;
const AUTH = { 'x-quest-admin-token': ADMIN_TOKEN };

async function setup(opts: { world?: boolean; ai?: AiTransport } = {}) {
  const env = makeEnv();
  const game = new Game(env.ctx, { seed: SEED, rngSeed: 7, aiTransport: opts.ai ?? null, openingScenes: false });
  if (opts.world !== false) {
    const pid = addPlayer(env, 'Wren');
    const a = hero(game, pid, 'Ada');
    game.playerConnection(pid, 1);
    game.attach(a.id, 1);
    game.factions.ensure(0, 0);
  }
  const server = await listen(createAdminApp(env.ctx, game));
  const admin = (method: string, path: string, opts2: Parameters<typeof call>[3] = {}) => call(server.url, method, path, { ...opts2, headers: { ...AUTH, ...opts2.headers } });
  const done = async (): Promise<void> => {
    await server.close();
    await game.worldTick.idle();
    env.cleanup();
  };
  return { env, game, server, admin, done };
}

const ROUTES: Array<[string, string]> = [
  ['GET', '/admin/world/chart'],
  ['GET', '/admin/world/living'],
  ['PUT', '/admin/world/living'],
  ['POST', '/admin/world/ticks'],
  ['GET', '/admin/world/ticks'],
  ['GET', '/admin/world/ticks/1'],
  ['POST', '/admin/world/ticks/1/regions/0/0/rollback'],
];

describe('phase 4b admin routes', () => {
  test('every route needs the token and refuses Funnel traffic', async () => {
    const t = await setup();
    try {
      for (const [method, path] of ROUTES) {
        assert.equal((await call(t.server.url, method, path)).status, 401, `${method} ${path} without a token`);
        assert.equal((await call(t.server.url, method, path, { headers: { 'x-quest-admin-token': 'wrong' } })).status, 401);
        assert.equal((await t.admin(method, path, { headers: { 'tailscale-funnel-request': '?1' } })).status, 404, `${method} ${path} via Funnel`);
      }
      assert.equal((await t.admin('GET', '/admin/world/living')).status, 200, 'positive control');
    } finally {
      await t.done();
    }
  });

  test('GET /admin/world/chart: an SVG of the whole world in tile coordinates, with the region grid, active regions and adventurers', async () => {
    const t = await setup();
    try {
      const r = await t.admin('GET', '/admin/world/chart');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type') ?? '', /^image\/svg\+xml/);
      const svg = String(r.body);
      assert.match(svg, /<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="-?\d+ -?\d+ \d+ \d+"/);
      assert.match(svg, /<rect class="q-cell q-active" x="-128" y="-128" width="256" height="256" data-rx="0" data-ry="0"\/>/);
      assert.match(svg, /\(0, 0\) active/);
      assert.match(svg, /Ada \(online\)/);
      assert.match(svg, /<style>/, 'styles travel with it');
      assert.ok(!svg.includes('—'));
      const empty = await setup({ world: false });
      try {
        assert.equal((await empty.admin('GET', '/admin/world/chart')).status, 404, 'no world yet');
      } finally {
        await empty.done();
      }
    } finally {
      await t.done();
    }
  });

  test('GET and PUT /admin/world/living: state, pause and resume, 409s, 400s for junk', async () => {
    const t = await setup();
    try {
      const g = await t.admin('GET', '/admin/world/living');
      assert.equal(g.status, 200);
      assert.deepEqual(Object.keys(g.body).sort(), ['activeRegions', 'lastTick', 'nextTickAt', 'paused', 'pausedAt', 'running', 'storyMoves'].sort());
      assert.equal(g.body.paused, false);
      assert.equal(g.body.pausedAt, null);
      assert.equal(g.body.nextTickAt, '2026-12-07T04:00:00.000Z');
      assert.equal(g.body.running, null);
      assert.equal(g.body.storyMoves, 'no_ai');
      assert.deepEqual(g.body.activeRegions[0], { rx: 0, ry: 0, name: g.body.activeRegions[0].name });
      assert.equal(typeof g.body.activeRegions[0].name, 'string');
      assert.equal(g.body.lastTick, null, 'never ticked: null, not an empty tick');
      for (const [json, fields] of [
        [{}, ['paused']],
        [{ paused: null }, ['paused']],
        [{ paused: 'yes' }, ['paused']],
        [{ paused: true, extra: 1 }, ['extra']],
        [[true], []],
      ] as const) {
        const r = await t.admin('PUT', '/admin/world/living', { json });
        assert.equal(r.status, 400, JSON.stringify(json));
        assert.deepEqual(r.body, { error: 'invalid_body', fields });
      }
      assert.equal((await t.admin('PUT', '/admin/world/living', { rawBody: 'paused' })).status, 400);
      const p = await t.admin('PUT', '/admin/world/living', { json: { paused: true } });
      assert.equal(p.status, 200);
      assert.equal(p.body.paused, true);
      assert.equal(p.body.pausedAt, t.env.clock().toISOString());
      assert.equal(p.body.nextTickAt, null);
      assert.deepEqual((await t.admin('PUT', '/admin/world/living', { json: { paused: true } })).body, { error: 'already_paused' });
      assert.equal((await t.admin('PUT', '/admin/world/living', { json: { paused: true } })).status, 409);
      const run = await t.admin('POST', '/admin/world/ticks');
      assert.equal(run.status, 409);
      assert.deepEqual(run.body, { error: 'paused' });
      const res = await t.admin('PUT', '/admin/world/living', { json: { paused: false } });
      assert.equal(res.status, 200);
      assert.equal(res.body.paused, false);
      const again = await t.admin('PUT', '/admin/world/living', { json: { paused: false } });
      assert.equal(again.status, 409);
      assert.deepEqual(again.body, { error: 'already_running' });
    } finally {
      await t.done();
    }
  });

  test('POST /admin/world/ticks (202, then 409 while running), GET the list (limit) and one tick', async () => {
    // The planner answers only when the test lets it, so the tick is still running in between.
    let release = (): void => {};
    const gate = new Promise<void>((r) => (release = r));
    const ai: AiTransport = {
      async create(p) {
        await gate;
        return fakeMessage(p, { text: '{"moves": [{"id": "m99", "text": "x"}]}' });
      },
    };
    const t = await setup({ ai });
    try {
      assert.deepEqual((await t.admin('GET', '/admin/world/ticks')).body, { ticks: [] });
      assert.equal((await t.admin('POST', '/admin/world/ticks', { json: { now: true } })).status, 400, 'no body');
      const r = await t.admin('POST', '/admin/world/ticks');
      assert.equal(r.status, 202);
      assert.deepEqual(Object.keys(r.body).sort(), ['costGbp', 'error', 'finishedAt', 'id', 'regions', 'startedAt', 'status', 'trigger']);
      assert.equal(r.body.status, 'running');
      assert.equal(r.body.trigger, 'admin');
      assert.equal(r.body.startedAt, t.env.clock().toISOString());
      assert.deepEqual(Object.keys(r.body.regions[0]).sort(), ['name', 'rolledBackAt', 'rulesChanges', 'rx', 'ry', 'storyMoves']);
      const busy = await t.admin('POST', '/admin/world/ticks');
      assert.equal(busy.status, 409);
      assert.deepEqual(busy.body, { error: 'tick_running', tickId: r.body.id });
      assert.deepEqual((await t.admin('GET', '/admin/world/living')).body.running, { tickId: r.body.id });
      release();
      await t.game.worldTick.idle();
      const one = await t.admin('GET', `/admin/world/ticks/${r.body.id}`);
      assert.equal(one.status, 200);
      assert.equal(one.body.status, 'done');
      assert.ok(Array.isArray(one.body.changes));
      assert.ok(one.body.costGbp > 0, 'two refused planner calls still cost');
      for (const c of one.body.changes) assert.deepEqual(Object.keys(c).sort(), ['kind', 'line', 'rx', 'ry']);
      t.env.clock.advance(1000);
      assert.equal((await t.admin('POST', '/admin/world/ticks')).status, 202);
      await t.game.worldTick.idle();
      const list = await t.admin('GET', '/admin/world/ticks?limit=1');
      assert.equal(list.status, 200);
      assert.equal(list.body.ticks.length, 1);
      assert.equal(list.body.ticks[0].id, r.body.id + 1, 'newest first');
      assert.equal((await t.admin('GET', '/admin/world/ticks?limit=100')).body.ticks.length, 2);
      assert.equal((await t.admin('GET', '/admin/world/living')).body.lastTick.id, r.body.id + 1);
      for (const q of ['0', '101', '-1', '1.5', 'abc', '', '020']) {
        const bad = await t.admin('GET', `/admin/world/ticks?limit=${q}`);
        assert.equal(bad.status, 400, `limit=${q}`);
        assert.deepEqual(bad.body, { error: 'invalid_query', fields: ['limit'] });
      }
      assert.deepEqual((await t.admin('GET', '/admin/world/ticks?page=2')).body, { error: 'invalid_query', fields: ['page'] });
      for (const id of ['999', '0', 'abc', '-1']) assert.equal((await t.admin('GET', `/admin/world/ticks/${id}`)).status, 404, id);
    } finally {
      await t.done();
    }
  });

  test('POST rollback: 200 with the tick and how many rows; 409 once rolled back; 409 naming conflicts; 404s', async () => {
    const t = await setup();
    try {
      // A band raids the lord's hamlet overnight; the tick resolves it.
      t.game.living.formBands(0, 0, t.env.clock().getTime());
      let day = dayOf(t.env.clock().getTime()) + 1;
      while (!bandFormsOn(t.game.seed, 0, 0, day)) day++;
      t.env.clock.set(new Date(bandFormsAt(t.game.seed, 0, 0, day) + 60_000));
      t.game.living.formBands(0, 0, t.env.clock().getTime());
      const b = t.game.living.activeBands()[0];
      t.env.clock.set(new Date(b.arriveAt + 3_600_000));
      const r1 = await t.admin('POST', '/admin/world/ticks');
      await t.game.worldTick.idle();
      const id = r1.body.id as number;
      // Play changes the hamlet's holder since: refused, conflicts named.
      t.env.clock.advance(60_000);
      const taken = t.game.factions.ownerOf('0_0_s0')?.id;
      assert.equal(taken, '0_0_f1');
      t.game.factions.setHolding('0_0_s0', '0_0_f0', 'retaken by adventurers');
      const c = await t.admin('POST', `/admin/world/ticks/${id}/regions/0/0/rollback`);
      assert.equal(c.status, 409);
      assert.equal(c.body.error, 'conflicts');
      const hold = c.body.conflicts.find((x: { table: string }) => x.table === 'faction_holdings');
      assert.deepEqual(Object.keys(hold).sort(), ['at', 'by', 'row', 'table', 'what']);
      assert.equal(hold.by, 'play');
      assert.equal(hold.at, t.env.clock().toISOString());
      // Put it back as the tick left it, then the rollback goes through.
      t.game.factions.setHolding('0_0_s0', '0_0_f1', 'test');
      t.env.ctx.db.prepare("UPDATE faction_holdings SET since = (SELECT json_extract(after, '$.since') FROM tick_rows WHERE tick_id = ? AND tbl = 'faction_holdings') WHERE place_id = '0_0_s0'").run(id);
      const ok = await t.admin('POST', `/admin/world/ticks/${id}/regions/0/0/rollback`);
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.ok(ok.body.reverted > 0);
      assert.equal(ok.body.tick.id, id);
      assert.ok(ok.body.tick.regions.find((r: { rx: number; ry: number }) => r.rx === 0 && r.ry === 0).rolledBackAt);
      assert.equal(t.game.factions.ownerOf('0_0_s0')?.id, '0_0_f0');
      const twice = await t.admin('POST', `/admin/world/ticks/${id}/regions/0/0/rollback`);
      assert.equal(twice.status, 409);
      assert.deepEqual(twice.body, { error: 'already_rolled_back' });
      assert.equal((await t.admin('POST', `/admin/world/ticks/${id}/regions/-3/7/rollback`)).status, 404, 'negative coordinates parse; no such region in the tick');
      for (const p of [`/admin/world/ticks/999/regions/0/0/rollback`, `/admin/world/ticks/abc/regions/0/0/rollback`, `/admin/world/ticks/${id}/regions/x/0/rollback`, `/admin/world/ticks/${id}/regions/0/1.5/rollback`]) {
        assert.equal((await t.admin('POST', p)).status, 404, p);
      }
      assert.equal((await t.admin('POST', `/admin/world/ticks/${id}/regions/0/0/rollback`, { json: { force: true } })).status, 400, 'no body');
    } finally {
      await t.done();
    }
  });
});
