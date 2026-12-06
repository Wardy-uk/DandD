// The world over HTTP and the WebSocket: auth, chunks, adventurers, presence.
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { GEN_RING, isWalkable } from '../world/tiles.ts';
import { createSession } from './auth.ts';
import { Game } from './game.ts';
import { removePlayer } from './invites.ts';
import { attachRealtime, upgradePath } from './realtime.ts';
import { createAdminApp } from './routes-admin.ts';
import { createPublicApp } from './routes-public.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';
import type { Running } from './test-helpers.ts';

const env = makeEnv();
const { ctx, clock } = env;
const game = new Game(ctx, { seed: 777 });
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

interface Sock {
  ws: WebSocket;
  messages: Array<Record<string, any>>;
  waitFor(pred: (m: Record<string, any>) => boolean, label: string): Promise<Record<string, any>>;
}

function connect(path: string, cookie?: string): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsBase + path, { headers: cookie ? { cookie: `quest_session=${cookie}` } : {} });
    const messages: Array<Record<string, any>> = [];
    const waiters: Array<{ pred: (m: Record<string, any>) => boolean; resolve: (m: Record<string, any>) => void }> = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      messages.push(m);
      for (const w of [...waiters]) {
        if (w.pred(m)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(m);
        }
      }
    });
    ws.on('open', () =>
      resolve({
        ws,
        messages,
        waitFor(pred, label) {
          const hit = messages.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error(`timed out waiting for ${label}`)), 3000);
            waiters.push({ pred, resolve: (m) => (clearTimeout(timer), res(m)) });
          });
        },
      }),
    );
    ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on('error', reject);
  });
}

function closed(ws: WebSocket): Promise<number> {
  return new Promise((r) => (ws.readyState === WebSocket.CLOSED ? r(-1) : ws.on('close', (code) => r(code))));
}

const wren = addPlayer('Wren');
const kes = addPlayer('Kestrel');

describe('world over HTTP', () => {
  test('world routes need a session: 401 without, 200 with', async () => {
    for (const path of ['/api/world', '/api/adventurers', '/api/world/chunk/0/0', '/api/world/trails']) {
      assert.equal((await call(base, 'GET', path)).status, 401, path);
      assert.equal((await call(base, 'GET', path, { cookie: 'junk' })).status, 401, path);
    }
    const ok = await call(base, 'GET', '/quest/api/world', { cookie: wren.cookie });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.you.username, 'Wren');
    assert.deepEqual(ok.body.chunks, []);
    // Unknown /api paths are still a plain 404 when signed out.
    assert.equal((await call(base, 'GET', '/api/nope')).status, 404);
  });

  test('creating adventurers: 201, junk names 400 (not clamped), the fourth 409', async () => {
    for (const name of ['', 'A', ' Ada', 'Ada ', 'Ada1', 'x'.repeat(25), 5, null]) {
      const r = await call(base, 'POST', '/api/adventurers', { cookie: wren.cookie, json: { name } });
      assert.equal(r.status, 400, JSON.stringify(name));
      assert.equal(r.body.error, 'invalid_name');
    }
    assert.equal((await call(base, 'POST', '/api/adventurers', { cookie: wren.cookie, json: { name: 'Ada', level: 9 } })).status, 400);
    assert.equal((await call(base, 'GET', '/api/adventurers', { cookie: wren.cookie })).body.adventurers.length, 0);
    for (const name of ['Ada', "Bryn O'Dell", 'Cole-Ash']) {
      const r = await call(base, 'POST', '/api/adventurers', { cookie: wren.cookie, json: { name } });
      assert.equal(r.status, 201, name);
      assert.equal(r.body.adventurer.name, name);
      assert.deepEqual([r.body.adventurer.x, r.body.adventurer.y], [0, 0]);
    }
    const fourth = await call(base, 'POST', '/api/adventurers', { cookie: wren.cookie, json: { name: 'Dara' } });
    assert.equal(fourth.status, 409);
    assert.equal(fourth.body.error, 'limit_reached');
    assert.equal((await call(base, 'POST', '/api/adventurers', { cookie: kes.cookie, json: { name: 'Kes' } })).status, 201);
  });

  test('chunks: generated ones are served; outside the ring is 404 and stays ungenerated; junk is 400', async () => {
    const ok = await call(base, 'GET', '/api/world/chunk/0/0', { cookie: wren.cookie });
    assert.equal(ok.status, 200);
    assert.equal(Buffer.from(ok.body.terrain, 'base64').length, 1024);
    assert.equal(Buffer.from(ok.body.explored, 'base64').length, 128);
    const far = await call(base, 'GET', `/api/world/chunk/${GEN_RING + 1}/0`, { cookie: wren.cookie });
    assert.equal(far.status, 404);
    assert.deepEqual(far.body, { error: 'not_generated' });
    assert.equal(game.isGenerated(GEN_RING + 1, 0), false);
    for (const bad of ['x/0', '1.5/0', '01/0', '99999999/0']) {
      assert.equal((await call(base, 'GET', `/api/world/chunk/${bad}`, { cookie: wren.cookie })).status, 400, bad);
    }
    const mine = game.adventurersOf(wren.id)[0];
    const seen = await call(base, 'GET', `/api/world/chunk/0/0?a=${mine.id}`, { cookie: wren.cookie });
    assert.equal(Buffer.from(seen.body.seen, 'base64').length, 128);
    const theirs = game.adventurersOf(kes.id)[0];
    assert.equal((await call(base, 'GET', `/api/world/chunk/0/0?a=${theirs.id}`, { cookie: wren.cookie })).status, 400);
  });
});

describe('the WebSocket', () => {
  test('upgrade paths: /ws and /quest/ws, nothing else', () => {
    assert.equal(upgradePath('/ws'), '/ws');
    assert.equal(upgradePath('/quest/ws'), '/ws');
    assert.equal(upgradePath('/quest/ws?x=1'), '/ws');
    assert.equal(upgradePath('/questws'), '/questws');
  });

  test('no cookie or a bad cookie is refused (401); a good one connects at /ws and /quest/ws', async () => {
    await assert.rejects(connect('/ws'), /HTTP 401/);
    await assert.rejects(connect('/quest/ws', 'not-a-session'), /HTTP 401/);
    await assert.rejects(connect('/other', wren.cookie), /HTTP 404/);
    for (const path of ['/ws', '/quest/ws']) {
      const s = await connect(path, wren.cookie);
      const hello = await s.waitFor((m) => m.t === 'hello', 'hello');
      assert.equal(hello.player.username, 'Wren');
      s.ws.close();
    }
  });

  test('you can only play your own adventurers', async () => {
    const s = await connect('/ws', wren.cookie);
    const theirs = game.adventurersOf(kes.id)[0];
    s.ws.send(JSON.stringify({ t: 'play', id: theirs.id }));
    assert.equal((await s.waitFor((m) => m.t === 'error', 'error')).error, 'not_yours');
    s.ws.send(JSON.stringify({ t: 'move', x: 1, y: 1 }));
    assert.equal((await s.waitFor((m) => m.t === 'error' && m.error === 'not_playing', 'not_playing')).error, 'not_playing');
    const mine = game.adventurersOf(wren.id)[0];
    s.ws.send(JSON.stringify({ t: 'play', id: mine.id }));
    assert.equal((await s.waitFor((m) => m.t === 'playing', 'playing')).id, mine.id);
    s.ws.close();
    await closed(s.ws);
  });

  test('presence: one player moves, the other sees it live; leaving shows them offline', async () => {
    const a = await connect('/ws', wren.cookie);
    const b = await connect('/quest/ws', kes.cookie);
    const ada = game.adventurersOf(wren.id)[0];
    const kesAdv = game.adventurersOf(kes.id)[0];
    a.ws.send(JSON.stringify({ t: 'play', id: ada.id }));
    b.ws.send(JSON.stringify({ t: 'play', id: kesAdv.id }));
    await a.waitFor((m) => m.t === 'playing', 'a playing');
    await b.waitFor((m) => m.t === 'adventurer' && m.adventurer.id === ada.id && m.adventurer.online, 'b sees a online');
    let target: [number, number] | null = null;
    for (let x = 6; x < 20 && !target; x++) if (isWalkable(game.terrainAt(x, 9))) target = [x, 9];
    assert.ok(target);
    a.ws.send(JSON.stringify({ t: 'move', x: target[0], y: target[1] }));
    const path = await a.waitFor((m) => m.t === 'path', 'own path');
    assert.ok(path.path.length > 0);
    assert.ok(!b.messages.some((m) => m.t === 'path'), 'paths are private');
    clock.advance(1000);
    game.tick();
    const seen = await b.waitFor((m) => m.t === 'pos' && m.id === ada.id, 'b sees a move');
    assert.ok(seen.x !== 0 || seen.y !== 0);
    // Junk messages get an error, not a crash.
    a.ws.send('{nope');
    assert.equal((await a.waitFor((m) => m.t === 'error' && m.error === 'invalid_json', 'invalid_json')).error, 'invalid_json');
    a.ws.send(JSON.stringify({ t: 'move', x: 'east', y: 0 }));
    await a.waitFor((m) => m.t === 'error' && m.error === 'invalid_target', 'invalid_target');
    a.ws.close();
    await closed(a.ws);
    const off = await b.waitFor((m) => m.t === 'adventurer' && m.adventurer.id === ada.id && !m.adventurer.online, 'b sees a offline');
    assert.equal(off.adventurer.moving, false);
    b.ws.close();
  });

  test('reconnecting resumes: hello again, play again, same position', async () => {
    const ada = game.adventurersOf(wren.id)[0];
    const s = await connect('/ws', wren.cookie);
    await s.waitFor((m) => m.t === 'hello', 'hello');
    s.ws.send(JSON.stringify({ t: 'play', id: ada.id }));
    await s.waitFor((m) => m.t === 'playing', 'playing');
    assert.equal(game.adventurer(ada.id)?.online, true);
    assert.deepEqual([game.adventurer(ada.id)?.x, game.adventurer(ada.id)?.y], [ada.x, ada.y]);
    s.ws.close();
    await closed(s.ws);
  });

  test('a removed player is disconnected and cannot reconnect; others can', async () => {
    const gone = addPlayer('Leaver');
    const s = await connect('/ws', gone.cookie);
    await s.waitFor((m) => m.t === 'hello', 'hello');
    const admin: Running = await listen(createAdminApp(ctx, game));
    try {
      const r = await call(admin.url, 'DELETE', `/admin/players/${gone.id}`, { headers: { 'x-quest-admin-token': ADMIN_TOKEN } });
      assert.equal(r.status, 200);
    } finally {
      await admin.close();
    }
    assert.equal(await closed(s.ws), 4001);
    await assert.rejects(connect('/ws', gone.cookie), /HTTP 401/);
    const still = await connect('/ws', kes.cookie);
    await still.waitFor((m) => m.t === 'hello', 'hello');
    still.ws.close();
    assert.equal(removePlayer(ctx, gone.id), 'already_removed');
  });
});

describe('admin world', () => {
  test('GET /admin/world needs the token and lists regions and adventurers', async () => {
    const admin = await listen(createAdminApp(ctx, game));
    try {
      assert.equal((await call(admin.url, 'GET', '/admin/world')).status, 401);
      assert.equal((await call(admin.url, 'GET', '/admin/world', { headers: { 'x-quest-admin-token': 'wrong' } })).status, 401);
      const funnel = await call(admin.url, 'GET', '/admin/world', { headers: { 'x-quest-admin-token': ADMIN_TOKEN, 'tailscale-funnel-request': '?1' } });
      assert.equal(funnel.status, 404);
      const r = await call(admin.url, 'GET', '/admin/world', { headers: { 'x-quest-admin-token': ADMIN_TOKEN } });
      assert.equal(r.status, 200);
      assert.equal(r.body.seed, 777);
      assert.ok(r.body.chunksGenerated >= 25);
      assert.ok(r.body.regions.some((g: any) => g.rx === 0 && g.ry === 0 && g.theme === 'meadow' && g.danger === 1));
      const names = r.body.adventurers.map((a: any) => a.name);
      assert.ok(names.includes('Ada') && names.includes('Kes'));
      // Phase 2 added level, calling, alive and death mode (and created, plane).
      assert.deepEqual(Object.keys(r.body.adventurers[0]).sort(), ['alive', 'calling', 'created', 'deathMode', 'id', 'lastSeenAt', 'level', 'name', 'online', 'plane', 'player', 'x', 'y']);
    } finally {
      await admin.close();
    }
  });
});
