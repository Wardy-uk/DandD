// Phase 2 over HTTP and the WebSocket: creation, the sheet, the shop, junk
// input refused, and the admin world's new fields.
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { createSession } from './auth.ts';
import { Game } from './game.ts';
import { attachRealtime } from './realtime.ts';
import { createAdminApp } from './routes-admin.ts';
import { createPublicApp } from './routes-public.ts';
import { hero } from './phase2-helpers.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';

const env = makeEnv();
const { ctx, clock } = env;
const game = new Game(ctx, { seed: 4242, rngSeed: 5 });
let server: Server;
let base: string;
let wsBase: string;
let realtime: { close(): void };

function addPlayer(username: string): { id: number; cookie: string } {
  const r = ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run(username, 'x', clock().toISOString());
  const id = Number(r.lastInsertRowid);
  return { id, cookie: createSession(ctx, id) };
}

before(async () => {
  await new Promise<void>((resolve) => {
    server = createPublicApp(ctx, { game }).listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}`;
  realtime = attachRealtime(server, ctx, game);
});
after(async () => {
  realtime.close();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  env.cleanup();
});

const wren = addPlayer('Wren');
const kes = addPlayer('Kestrel');
const good = { calling: 'mystic', stats: { might: 1, agility: 1, wits: 1, spirit: 3 }, skills: ['craft', 'lore'], talent: 'mystic.healer', deathMode: 'normal' };

describe('creation and the sheet over HTTP', () => {
  test('a bad point buy and other junk are 400; someone else’s adventurer is 404; good is 200 once, then 409', async () => {
    const made = await call(base, 'POST', '/api/adventurers', { cookie: wren.cookie, json: { name: 'Ada' } });
    assert.equal(made.status, 201);
    assert.equal(made.body.adventurer.created, false, 'a name only, at first');
    const id = made.body.adventurer.id;
    for (const body of [
      { ...good, stats: { might: 3, agility: 3, wits: 3, spirit: 3 } },
      { ...good, stats: { might: 1, agility: 1, wits: 1, spirit: 2 } },
      { ...good, skills: ['craft'] },
      { ...good, talent: 'warrior.iron_hide' },
      { ...good, deathMode: 'maybe' },
      { ...good, extra: true },
      [1, 2, 3],
    ]) {
      const r = await call(base, 'POST', `/api/adventurers/${id}/create`, { cookie: wren.cookie, json: body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await call(base, 'POST', `/api/adventurers/${id}/create`, { cookie: kes.cookie, json: good })).status, 404);
    assert.equal((await call(base, 'POST', '/api/adventurers/0x1/create', { cookie: wren.cookie, json: good })).status, 404);
    const ok = await call(base, 'POST', `/api/adventurers/${id}/create`, { cookie: wren.cookie, json: good });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await call(base, 'POST', `/api/adventurers/${id}/create`, { cookie: wren.cookie, json: good })).status, 409);
    const sheet = await call(base, 'GET', `/api/adventurers/${id}/sheet`, { cookie: wren.cookie });
    assert.equal(sheet.status, 200);
    assert.equal(sheet.body.sheet.calling, 'mystic');
    assert.equal(sheet.body.sheet.deathMode, 'normal');
    assert.ok(sheet.body.sheet.derived.maxHp > 0);
    assert.equal((await call(base, 'GET', `/api/adventurers/${id}/sheet`, { cookie: kes.cookie })).status, 404);
  });

  test('the rules list all six callings with their level 1 talents', async () => {
    const r = await call(base, 'GET', '/api/rules', { cookie: wren.cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.callings.map((c: { id: string }) => c.id), ['warrior', 'ranger', 'rogue', 'mystic', 'arcanist', 'paladin']);
    assert.ok(r.body.callings.every((c: { talents: unknown[] }) => c.talents.length === 2));
  });

  test('shop and gear routes refuse junk and unknown fields', async () => {
    const id = game.adventurersOf(wren.id)[0].id;
    assert.equal((await call(base, 'POST', `/api/adventurers/${id}/buy`, { cookie: wren.cookie, json: { base: 'dragon' } })).status, 400);
    assert.equal((await call(base, 'POST', `/api/adventurers/${id}/buy`, { cookie: wren.cookie, json: { base: 'potion', qty: 99 } })).status, 400);
    assert.equal((await call(base, 'POST', `/api/adventurers/${id}/equip`, { cookie: wren.cookie, json: { item: '1' } })).status, 400);
    assert.equal((await call(base, 'POST', `/api/adventurers/${id}/courier`, { cookie: wren.cookie, json: { to: id, items: [], gold: -5 } })).status, 400);
    const shop = await call(base, 'GET', `/api/adventurers/${id}/shop`, { cookie: wren.cookie });
    assert.equal(shop.status, 200, 'in the start settlement');
    assert.ok(shop.body.shop.stock.some((s: { base: string }) => s.base === 'potion'));
    const poor = await call(base, 'POST', `/api/adventurers/${id}/buy`, { cookie: wren.cookie, json: { base: 'longbow' } });
    assert.equal(poor.status, 409, 'not enough gold');
    const buy = await call(base, 'POST', `/api/adventurers/${id}/buy`, { cookie: wren.cookie, json: { base: 'sling' } });
    assert.equal(buy.status, 200, JSON.stringify(buy.body));
  });
});

function connect(cookie: string): Promise<{ ws: WebSocket; next: (pred: (m: Record<string, any>) => boolean) => Promise<Record<string, any>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws`, { headers: { cookie: `quest_session=${cookie}` } });
    const seen: Array<Record<string, any>> = [];
    const waiters: Array<[(m: Record<string, any>) => boolean, (m: Record<string, any>) => void]> = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      const w = waiters.find((x) => x[0](m));
      if (w) {
        waiters.splice(waiters.indexOf(w), 1);
        w[1](m);
      } else seen.push(m);
    });
    ws.on('open', () =>
      resolve({
        ws,
        next: (pred) => {
          const i = seen.findIndex(pred);
          if (i >= 0) return Promise.resolve(seen.splice(i, 1)[0]);
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error('timed out')), 3000);
            waiters.push([pred, (m) => (clearTimeout(t), res(m))]);
          });
        },
      }),
    );
    ws.on('error', reject);
  });
}

describe('the WebSocket refuses junk', () => {
  test('phase 2 messages need an adventurer; extra fields, bad values and oversized messages are refused', async () => {
    const s = await connect(wren.cookie);
    s.ws.send(JSON.stringify({ t: 'rest', mode: 'plain' }));
    assert.equal((await s.next((m) => m.t === 'error')).error, 'not_playing');
    const id = game.adventurersOf(wren.id)[0].id;
    s.ws.send(JSON.stringify({ t: 'play', id }));
    await s.next((m) => m.t === 'playing');
    s.ws.send(JSON.stringify({ t: 'rest', mode: 'nap' }));
    assert.equal((await s.next((m) => m.t === 'error' && m.for === 'rest')).error, 'invalid_mode');
    s.ws.send(JSON.stringify({ t: 'rest', mode: 'plain', speed: 10 }));
    assert.equal((await s.next((m) => m.t === 'error' && m.for === 'rest')).error, 'invalid_message');
    s.ws.send(JSON.stringify({ t: 'fight', a: 'attack', target: 'm1' }));
    assert.equal((await s.next((m) => m.t === 'error' && m.for === 'fight')).error, 'not_in_fight');
    s.ws.send(JSON.stringify({ t: 'trade', a: 'offer', items: [1], gold: 0 }));
    assert.equal((await s.next((m) => m.t === 'error' && m.for === 'trade')).error, 'not_trading');
    s.ws.send(JSON.stringify({ t: 'loot', kind: 'grave', id: -1 }));
    assert.equal((await s.next((m) => m.t === 'error' && m.for === 'loot')).error, 'invalid_loot');
    s.ws.send(JSON.stringify({ t: 'teleport' }));
    assert.equal((await s.next((m) => m.t === 'error')).error, 'unknown_message');
    // A positive control: a legal message is accepted.
    s.ws.send(JSON.stringify({ t: 'stopRest' }));
    assert.equal((await s.next((m) => m.t === 'error' && m.for === 'stopRest')).error, 'not_resting');
    // The size limit still holds.
    const closed = new Promise<number>((r) => s.ws.on('close', (code) => r(code)));
    s.ws.send(JSON.stringify({ t: 'trade', a: 'offer', items: Array.from({ length: 2000 }, (_, i) => i + 1), gold: 0 }));
    assert.equal(await closed, 1009);
  });
});

describe('admin world, phase 2 fields', () => {
  test('level, calling, alive and death mode; unknown is null, never zero', async () => {
    const pid = addPlayer('Admin Test');
    const named = game.createAdventurer(pid.id, 'Admin Test', 'Nameonly');
    assert.ok(named.ok);
    const fallen = hero(game, pid.id, 'Fallen', { deathMode: 'hardcore' });
    ctx.db.prepare('UPDATE adventurers SET died_at = ? WHERE id = ?').run(clock().toISOString(), fallen.id);
    const admin = await listen(createAdminApp(ctx, game));
    try {
      assert.equal((await call(admin.url, 'GET', '/admin/world')).status, 401);
      const r = await call(admin.url, 'GET', '/admin/world', { headers: { 'x-quest-admin-token': ADMIN_TOKEN } });
      assert.equal(r.status, 200);
      const by = (name: string) => r.body.adventurers.find((a: { name: string }) => a.name === name);
      assert.deepEqual([by('Nameonly').created, by('Nameonly').level, by('Nameonly').calling, by('Nameonly').deathMode, by('Nameonly').alive], [false, null, null, null, true]);
      assert.deepEqual([by('Ada').created, by('Ada').level, by('Ada').calling, by('Ada').deathMode, by('Ada').alive], [true, 1, 'mystic', 'normal', true]);
      assert.deepEqual([by('Fallen').alive, by('Fallen').deathMode], [false, 'hardcore']);
    } finally {
      await admin.close();
    }
  });
});
