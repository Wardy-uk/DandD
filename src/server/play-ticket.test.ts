// Play tickets (NEURO opens Quest in a frame, signed in), the frame-ancestors
// CSP, the Origin guard that the SameSite=None ticket cookie needs, and schema 8.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { createSession, hashPassword } from './auth.ts';
import { ConfigError, DEFAULT_FRAME_ANCESTORS, loadConfig } from './config.ts';
import { MIGRATIONS, migrate, openDb, schemaVersion } from './db.ts';
import { Game } from './game.ts';
import { removePlayer } from './invites.ts';
import { PLAY_TICKET_MS, createPlayTicket, redeemPlayTicket } from './play-tickets.ts';
import { attachRealtime } from './realtime.ts';
import { createAdminApp } from './routes-admin.ts';
import { createPublicApp } from './routes-public.ts';
import { ADMIN_TOKEN, T0, call, listen, makeEnv, pinnedClock } from './test-helpers.ts';
import type { Running } from './test-helpers.ts';

const DEFAULT_CSP = "frame-ancestors 'self' https://neuro.nickward.co.uk https://pi5.tailecb90f.ts.net";

// Production config: the ticket cookie must come out exactly as it will on pi-apps.
const env = makeEnv({ production: true, publicUrl: 'https://pi-apps.tailecb90f.ts.net/quest' });
const { ctx, clock } = env;
const AUTH = { 'x-quest-admin-token': ADMIN_TOKEN };
const clientDir = join(env.dir, 'client');
mkdirSync(clientDir, { recursive: true });
writeFileSync(join(clientDir, 'index.html'), '<!doctype html><title>Quest test shell</title>');

// Every log line written while this file runs: a ticket must never appear in one.
const logged: string[] = [];
const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info };
for (const k of Object.keys(originals) as Array<keyof typeof originals>) {
  console[k] = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
    originals[k](...args);
  };
}

let pub: Running;
let adm: Running;
before(async () => {
  pub = await listen(createPublicApp(ctx, { clientDir }));
  adm = await listen(createAdminApp(ctx));
});
after(async () => {
  await pub.close();
  await adm.close();
  Object.assign(console, originals);
  env.cleanup();
});

function addPlayer(username: string): number {
  const r = ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run(username, 'x', clock().toISOString());
  return Number(r.lastInsertRowid);
}

const admin = (method: string, path: string, opts: Parameters<typeof call>[3] = {}) =>
  call(adm.url, method, path, { ...opts, headers: { ...AUTH, ...opts.headers } });

async function ticketFor(playerId: number): Promise<string> {
  const r = await admin('POST', `/admin/players/${playerId}/play-ticket`);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.ticket;
}

/** GET /play without following the redirect. */
async function play(path: string): Promise<{ status: number; headers: Headers; body: string; setCookie: string[] }> {
  const res = await fetch(pub.url + path, { redirect: 'manual' });
  return { status: res.status, headers: res.headers, body: await res.text(), setCookie: res.headers.getSetCookie() };
}

/** The quest_frame_session value a /play response set, as a Cookie header. */
function sessionFrom(setCookie: string[]): string {
  const m = /^quest_frame_session=([^;]+)/.exec(setCookie.join('\n'));
  assert.ok(m, 'a quest_frame_session cookie was set');
  return `quest_frame_session=${m[1]}`;
}

describe('admin: POST /admin/players/:id/play-ticket', () => {
  test('201 with ticket, url and expiresAt (60 s from the pinned clock); only the hash is stored', async () => {
    const id = addPlayer('Nick');
    const r = await admin('POST', `/admin/players/${id}/play-ticket`);
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.body).sort(), ['expiresAt', 'ticket', 'url']);
    assert.match(r.body.ticket, /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url');
    assert.equal(r.body.url, `https://pi-apps.tailecb90f.ts.net/quest/play?ticket=${r.body.ticket}`);
    assert.equal(r.body.expiresAt, new Date(clock().getTime() + PLAY_TICKET_MS).toISOString());
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const rows = ctx.db.prepare('SELECT * FROM play_tickets WHERE player_id = ?').all(id) as Array<Record<string, unknown>>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].token_hash, createHash('sha256').update(r.body.ticket, 'utf8').digest('hex'));
    assert.ok(!JSON.stringify(rows).includes(r.body.ticket), 'the ticket itself is not stored');
    const again = await admin('POST', `/admin/players/${id}/play-ticket`);
    assert.notEqual(again.body.ticket, r.body.ticket, 'every ticket is new');
  });

  test('404 for an unknown player, 400 for a junk id, 409 player_removed for a removed one', async () => {
    const unknown = await admin('POST', '/admin/players/99999/play-ticket');
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.body, { error: 'not_found' });
    assert.equal((await admin('POST', '/admin/players/abc/play-ticket')).status, 400);
    const id = addPlayer('Gone1');
    assert.equal(removePlayer(ctx, id), 'ok');
    const removed = await admin('POST', `/admin/players/${id}/play-ticket`);
    assert.equal(removed.status, 409);
    assert.deepEqual(removed.body, { error: 'player_removed' });
  });

  test('any body, even {}, is 400 invalid_body and makes no ticket', async () => {
    const id = addPlayer('Bodied');
    // (A bare JSON string never gets this far: the strict parser answers invalid_json.)
    for (const json of [{}, { x: 1 }, []]) {
      const r = await admin('POST', `/admin/players/${id}/play-ticket`, { json });
      assert.equal(r.status, 400, JSON.stringify(json));
      assert.equal(r.body.error, 'invalid_body');
    }
    assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM play_tickets WHERE player_id = ?').get(id) as { n: number }).n, 0);
    assert.equal((await admin('POST', `/admin/players/${id}/play-ticket`)).status, 201, 'positive control: no body works');
  });

  test('the admin token guards it, Funnel traffic is refused, and the public app does not have it', async () => {
    const id = addPlayer('Guarded');
    const guards: Array<Record<string, string>> = [{}, { 'x-quest-admin-token': 'wrong' }, { 'x-quest-admin-token': ADMIN_TOKEN.slice(0, -1) }];
    for (const headers of guards) {
      const r = await call(adm.url, 'POST', `/admin/players/${id}/play-ticket`, { headers });
      assert.equal(r.status, 401);
      assert.equal(r.body.ticket, undefined);
    }
    const funnel = await admin('POST', `/admin/players/${id}/play-ticket`, { headers: { 'tailscale-funnel-request': '?1' } });
    assert.equal(funnel.status, 404);
    for (const path of [`/admin/players/${id}/play-ticket`, `/quest/admin/players/${id}/play-ticket`]) {
      const r = await call(pub.url, 'POST', path, { headers: AUTH });
      assert.equal(r.status, 404, path);
      assert.equal(r.body.ticket, undefined, path);
    }
    assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM play_tickets WHERE player_id = ?').get(id) as { n: number }).n, 0);
  });
});

describe('public: GET /play?ticket=', () => {
  test('a good ticket sets a Secure, HttpOnly, SameSite=None, Partitioned session cookie and 303s to the game root', async () => {
    const id = addPlayer('Framed');
    for (const prefix of ['', '/quest']) {
      const ticket = await ticketFor(id);
      const r = await play(`${prefix}/play?ticket=${ticket}`);
      assert.equal(r.status, 303, prefix);
      assert.equal(r.headers.get('location'), '/quest/', 'the ticket leaves the address bar');
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('content-security-policy'), DEFAULT_CSP);
      assert.equal(r.setCookie.length, 1);
      const c = r.setCookie[0];
      assert.match(c, /^quest_frame_session=[A-Za-z0-9_-]{43};/);
      for (const attr of [/; HttpOnly/, /; Secure/, /; SameSite=None/, /; Partitioned/, /; Path=\//, /; Max-Age=604800/]) assert.match(c, attr);
      assert.ok(!c.includes(ticket), 'the cookie is a new session, not the ticket');
      const me = await call(pub.url, 'GET', '/api/me', { headers: { cookie: sessionFrom(r.setCookie) } });
      assert.equal(me.status, 200);
      assert.deepEqual(me.body, { player: { id, username: 'Framed' } });
    }
  });

  test('a used ticket, an unknown one, junk and none all get the same 410 page', async () => {
    const id = addPlayer('Twice');
    const ticket = await ticketFor(id);
    assert.equal((await play(`/play?ticket=${ticket}`)).status, 303, 'positive control: first use');
    const bodies = new Set<string>();
    for (const path of [`/play?ticket=${ticket}`, `/play?ticket=${'A'.repeat(43)}`, '/play?ticket=short', '/play', `/play?ticket=${ticket}&ticket=${ticket}`]) {
      const r = await play(path);
      assert.equal(r.status, 410, path);
      assert.match(r.headers.get('content-type') ?? '', /^text\/html/);
      assert.match(r.body, /Reopen Quest from NEURO/);
      assert.deepEqual(r.setCookie, [], `${path}: no cookie`);
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('content-security-policy'), DEFAULT_CSP);
      bodies.add(r.body);
    }
    assert.equal(bodies.size, 1, 'the page never says which');
  });

  test('expiry follows the pinned clock: good at 59.999 s, gone at 60 s', async () => {
    const id = addPlayer('Slow');
    const start = clock();
    try {
      const early = await ticketFor(id);
      clock.advance(PLAY_TICKET_MS - 1);
      assert.equal((await play(`/play?ticket=${early}`)).status, 303);
      clock.set(start);
      const late = await ticketFor(id);
      clock.advance(PLAY_TICKET_MS);
      const r = await play(`/play?ticket=${late}`);
      assert.equal(r.status, 410);
      assert.deepEqual(r.setCookie, []);
    } finally {
      clock.set(start);
    }
  });

  test('a ticket for a player removed after it was made gets the 410 page', async () => {
    const id = addPlayer('Removed2');
    const ticket = await ticketFor(id);
    assert.equal(removePlayer(ctx, id), 'ok');
    const r = await play(`/quest/play?ticket=${ticket}`);
    assert.equal(r.status, 410);
    assert.deepEqual(r.setCookie, []);
  });

  test('two concurrent uses of one ticket: exactly one succeeds', async () => {
    const id = addPlayer('Racer');
    for (let round = 0; round < 5; round += 1) {
      const ticket = await ticketFor(id);
      const results = await Promise.all(Array.from({ length: 4 }, () => play(`/play?ticket=${ticket}`)));
      assert.deepEqual(results.map((r) => r.status).sort(), [303, 410, 410, 410]);
    }
    const ticket = (createPlayTicket(ctx, id) as { ticket: string }).ticket;
    assert.ok(redeemPlayTicket(ctx, ticket));
    assert.equal(redeemPlayTicket(ctx, ticket), null);
  });

  test('a real race: four threads, each with its own DB connection, redeem one ticket at once; exactly one wins', async () => {
    // The HTTP race above cannot interleave (each handler runs to the end on
    // one thread); this one can, so it tests the claim inside SQLite itself.
    const id = addPlayer('Threads');
    const t = createPlayTicket(ctx, id);
    assert.ok(t.ok);
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const code = `
      const { workerData, parentPort } = require('node:worker_threads');
      (async () => {
        const { openDb } = await import(workerData.dbUrl);
        const { redeemPlayTicket } = await import(workerData.ticketsUrl);
        const db = openDb(workerData.path);
        const ctx = { db, clock: () => new Date(workerData.now), config: {} };
        Atomics.wait(workerData.gate, 0, 0);
        let won = false;
        try { won = redeemPlayTicket(ctx, workerData.ticket) !== null; } finally { db.close(); }
        parentPort.postMessage(won);
      })();`;
    const { Worker } = await import('node:worker_threads');
    const data = {
      dbUrl: new URL('./db.ts', import.meta.url).href,
      ticketsUrl: new URL('./play-tickets.ts', import.meta.url).href,
      path: ctx.config.dbPath,
      now: clock().toISOString(),
      ticket: t.ticket,
      gate,
    };
    const workers = Array.from({ length: 4 }, () => new Worker(code, { eval: true, workerData: data }));
    const results = workers.map((w) => new Promise<boolean>((res, rej) => (w.once('message', res), w.once('error', rej))));
    await new Promise((r) => setTimeout(r, 300)); // let every thread reach the gate
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    const won = await Promise.all(results);
    assert.deepEqual(won.filter(Boolean).length, 1, JSON.stringify(won));
    assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE player_id = ?').get(id) as { n: number }).n, 1, 'one session made');
  });

  test('a ticket session is an ordinary session: removing the player ends it', async () => {
    const id = addPlayer('Ordinary');
    const cookie = sessionFrom((await play(`/play?ticket=${await ticketFor(id)}`)).setCookie);
    assert.equal((await call(pub.url, 'GET', '/api/me', { headers: { cookie } })).status, 200);
    const del = await admin('DELETE', `/admin/players/${id}`);
    assert.equal(del.status, 200);
    assert.equal((await call(pub.url, 'GET', '/api/me', { headers: { cookie } })).status, 401);
  });

  test('used and expired tickets are pruned', async () => {
    const id = addPlayer('Pruned');
    const start = clock();
    try {
      const used = await ticketFor(id);
      await ticketFor(id); // never used
      assert.equal((await play(`/play?ticket=${used}`)).status, 303);
      assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM play_tickets WHERE player_id = ?').get(id) as { n: number }).n, 1, 'the used one is gone at once');
      clock.advance(PLAY_TICKET_MS);
      await ticketFor(id);
      assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM play_tickets WHERE player_id = ?').get(id) as { n: number }).n, 1, 'the expired one went when the next was made');
      assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM play_tickets WHERE expires_at <= ?').get(clock().toISOString()) as { n: number }).n, 0);
    } finally {
      clock.set(start);
    }
  });

  test('normal sign-in is untouched: the first-party cookie is still SameSite=Lax and not Partitioned', async () => {
    const prodEnv = makeEnv({ production: true });
    const s = await listen(createPublicApp(prodEnv.ctx));
    try {
      prodEnv.ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run('Lax', await hashPassword('lax-password-1'), prodEnv.clock().toISOString());
      const r = await call(s.url, 'POST', '/api/login', { json: { username: 'Lax', password: 'lax-password-1' } });
      assert.equal(r.status, 200);
      const c = r.headers.getSetCookie().join('\n');
      assert.match(c, /SameSite=Lax/);
      assert.match(c, /; Secure/);
      assert.doesNotMatch(c, /Partitioned|SameSite=None/);
    } finally {
      await s.close();
      prodEnv.cleanup();
    }
  });

  test('no ticket ever reached a log line', () => {
    const tickets = (ctx.db.prepare('SELECT token_hash FROM play_tickets').all() as Array<{ token_hash: string }>).map((r) => r.token_hash);
    assert.ok(logged.every((line) => !/[A-Za-z0-9_-]{43}/.test(line) && !tickets.some((h) => line.includes(h))), logged.join('\n'));
  });
});

describe('framing: Content-Security-Policy frame-ancestors', () => {
  test('on the HTML shell, an API response, a 404 and the API 404', async () => {
    for (const path of ['/', '/quest/', '/quest/invite/abc', '/api/health', '/quest/api/health', '/api/nope', '/quest/api/me']) {
      const res = await fetch(pub.url + path);
      await res.text();
      assert.equal(res.headers.get('content-security-policy'), DEFAULT_CSP, path);
    }
    const html = await fetch(`${pub.url}/quest/`);
    assert.match(await html.text(), /Quest test shell/, 'positive control: that was the HTML');
  });

  test('the list comes from config', async () => {
    const other = makeEnv({ frameAncestors: ["'self'", 'https://only.example'] });
    const s = await listen(createPublicApp(other.ctx));
    try {
      const res = await fetch(`${s.url}/api/health`);
      assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'self' https://only.example");
    } finally {
      await s.close();
      other.cleanup();
    }
  });
});

describe('config: QUEST_FRAME_ANCESTORS', () => {
  const GOOD_PROD = { NODE_ENV: 'production', QUEST_PUBLIC_URL: 'https://pi-apps.tailecb90f.ts.net/quest', QUEST_ADMIN_TOKEN: 'k'.repeat(32) };

  test('defaults to self, NEURO and pi5 when unset or blank', () => {
    assert.deepEqual(DEFAULT_FRAME_ANCESTORS, ["'self'", 'https://neuro.nickward.co.uk', 'https://pi5.tailecb90f.ts.net']);
    assert.deepEqual(loadConfig(GOOD_PROD).frameAncestors, DEFAULT_FRAME_ANCESTORS);
    assert.deepEqual(loadConfig({ ...GOOD_PROD, QUEST_FRAME_ANCESTORS: '  ' }).frameAncestors, DEFAULT_FRAME_ANCESTORS);
    assert.deepEqual(loadConfig({}).frameAncestors, DEFAULT_FRAME_ANCESTORS);
  });

  test('a valid list is taken as given', () => {
    const c = loadConfig({ ...GOOD_PROD, QUEST_FRAME_ANCESTORS: " 'self'   https://a.example.com\thttps://b.example:8443 " });
    assert.deepEqual(c.frameAncestors, ["'self'", 'https://a.example.com', 'https://b.example:8443']);
  });

  test('anything else stops start-up, naming the variable and not echoing the value', () => {
    const bad = [
      'http://neuro.nickward.co.uk',
      'https://neuro.nickward.co.uk/',
      'https://neuro.nickward.co.uk/path',
      'https://neuro.nickward.co.uk?x=1',
      'https://*.nickward.co.uk',
      '*',
      "'none'",
      'self',
      'https://Neuro.nickward.co.uk',
      "https://a.example;script-src https://evil.example",
      'https://a.example,https://b.example',
      'https://user@a.example',
      "'self' https://ok.example data:",
    ];
    const messages = new Set<string>();
    for (const v of bad) {
      assert.throws(() => loadConfig({ ...GOOD_PROD, QUEST_FRAME_ANCESTORS: v }), (err: unknown) => {
        assert.ok(err instanceof ConfigError, v);
        assert.match(err.message, /QUEST_FRAME_ANCESTORS/);
        messages.add(err.message);
        return true;
      });
    }
    // One message whatever the value, so no value is ever echoed.
    assert.equal(messages.size, 1);
    assert.ok(![...messages][0].includes('evil.example'));
  });
});

describe('Origin guard (the ticket cookie is SameSite=None)', () => {
  test('a POST from another origin is 403; from Quest itself, its own host or a non-browser it goes through', async () => {
    const login = { username: 'nobody', password: 'not-a-password' };
    const evil = await call(pub.url, 'POST', '/api/login', { json: login, headers: { origin: 'https://evil.example' } });
    assert.equal(evil.status, 403);
    assert.deepEqual(evil.body, { error: 'cross_origin' });
    for (const origin of ['null', 'https://neuro.nickward.co.uk', 'https://pi-apps.tailecb90f.ts.net.evil.example']) {
      assert.equal((await call(pub.url, 'POST', '/quest/api/logout', { headers: { origin } })).status, 403, origin);
    }
    const allowed: Array<Record<string, string>> = [{}, { origin: 'https://pi-apps.tailecb90f.ts.net' }, { origin: pub.url }];
    for (const headers of allowed) {
      const r = await call(pub.url, 'POST', '/api/login', { json: login, headers });
      assert.equal(r.status, 401, JSON.stringify(headers));
    }
    const get = await call(pub.url, 'GET', '/api/health', { headers: { origin: 'https://evil.example' } });
    assert.equal(get.status, 200, 'reads are not refused (CORS keeps their answers from the other page)');
  });
});

describe('the WebSocket with a ticket session', () => {
  const wsEnv = makeEnv({ publicUrl: 'https://pi-apps.tailecb90f.ts.net/quest' });
  const game = new Game(wsEnv.ctx, { seed: 4242 });
  let server: Server;
  let realtime: { close(): void };
  let port = 0;
  before(async () => {
    await new Promise<void>((resolve) => {
      server = createPublicApp(wsEnv.ctx, { game }).listen(0, '127.0.0.1', () => resolve());
    });
    port = (server.address() as AddressInfo).port;
    realtime = attachRealtime(server, wsEnv.ctx, game);
  });
  after(async () => {
    realtime.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    wsEnv.cleanup();
  });

  /** `cookie` is a whole Cookie header. */
  function open(cookie: string, origin?: string): Promise<{ ws: WebSocket; hello: Record<string, any> } | number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/quest/ws`, { headers: { cookie }, ...(origin ? { origin } : {}) });
      ws.once('message', (d) => resolve({ ws, hello: JSON.parse(d.toString()) }));
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('error', reject);
    });
  }

  test('accepts it like any session, from Quest\'s own origin; refuses another origin; removal kicks it', async () => {
    const r = wsEnv.ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run('Sock', 'x', wsEnv.clock().toISOString());
    const id = Number(r.lastInsertRowid);
    const t = createPlayTicket(wsEnv.ctx, id);
    assert.ok(t.ok);
    const redeemed = redeemPlayTicket(wsEnv.ctx, t.ticket);
    assert.ok(redeemed);
    const frame = `quest_frame_session=${redeemed.sessionToken}`;
    assert.equal(await open(frame, 'https://evil.example'), 403);
    const ok = await open(frame, 'https://pi-apps.tailecb90f.ts.net');
    assert.ok(typeof ok !== 'number');
    assert.equal(ok.hello.t, 'hello');
    assert.deepEqual(ok.hello.player, { id, username: 'Sock' });
    const closed = new Promise<number>((res) => ok.ws.on('close', (code) => res(code)));
    assert.equal(removePlayer(wsEnv.ctx, id), 'ok');
    game.removePlayer(id);
    assert.equal(await closed, 4001);
    assert.equal(await open(frame, 'https://pi-apps.tailecb90f.ts.net'), 401);
  });

  test('an ordinary session still connects with no Origin (non-browser) and with its own host', async () => {
    const r = wsEnv.ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run('Plain', 'x', wsEnv.clock().toISOString());
    const cookie = createSession(wsEnv.ctx, Number(r.lastInsertRowid));
    for (const origin of [undefined, `http://127.0.0.1:${port}`]) {
      const s = await open(`quest_session=${cookie}`, origin);
      assert.ok(typeof s !== 'number', String(origin));
      s.ws.close();
    }
  });
});

test('schema 8 migrates a schema 7 database additively: every table keeps its rows; play_tickets is new and empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quest-from7-'));
  const db = openDb(join(dir, 'from7.db'));
  try {
    const c = pinnedClock(T0);
    assert.equal(migrate(db, c, MIGRATIONS.filter((m) => m.version <= 7)), 7);
    const now = c().toISOString();
    db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('wren', 'x', ?)").run(now);
    db.prepare("INSERT INTO sessions (token_hash, player_id, created_at, expires_at, last_seen_at) VALUES ('h', 1, ?, ?, ?)").run(now, now, now);
    db.prepare("INSERT INTO invites (kind, token_hash, created_at, expires_at) VALUES ('invite', 'i', ?, ?)").run(now, now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Ada', 0, 0, ?, ?)").run(now, now);
    db.prepare("INSERT INTO regions (rx, ry, name, theme, danger, named_by, created_at) VALUES (0, 0, 'Ashford', 'meadow', 1, 'template', ?)").run(now);
    db.prepare("INSERT INTO world_ticks (trigger, status, started_at) VALUES ('admin', 'done', ?)").run(now);
    db.prepare("INSERT INTO recaps (adventurer_id, since, created_at, lines, source) VALUES (1, ?, ?, '[]', 'template')").run(now, now);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    const count = (t: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    const before = Object.fromEntries(tables.map((t) => [t, count(t)]));
    assert.ok(before.players === 1 && before.sessions === 1 && before.recaps === 1, 'the fixture has rows to keep');
    assert.ok(!tables.includes('play_tickets'));
    assert.equal(migrate(db, c, MIGRATIONS.filter((m) => m.version <= 8)), 8);
    assert.equal(schemaVersion(db), 8);
    for (const t of tables) assert.equal(count(t), before[t] + (t === 'schema_version' ? 1 : 0), `${t} kept`);
    assert.equal(count('play_tickets'), 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.prepare("INSERT INTO play_tickets (token_hash, player_id, created_at, expires_at) VALUES ('t', 1, ?, ?)").run(now, now);
    assert.throws(() => db.prepare("INSERT INTO play_tickets (token_hash, player_id, created_at, expires_at) VALUES ('t', 1, ?, ?)").run(now, now), /UNIQUE/);
    assert.throws(() => db.prepare("INSERT INTO play_tickets (token_hash, player_id, created_at, expires_at) VALUES ('u', 99, ?, ?)").run(now, now), /FOREIGN KEY/);
    assert.equal(migrate(db, c, MIGRATIONS.filter((m) => m.version <= 8)), 8, 'idempotent');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
