// Review fixes for play tickets: HEAD never redeems; NEURO's frame has its own
// cookie (quest_frame_session) with its own refresh, logout and lifetime; a
// junk ticket never takes the write lock; the default frame-ancestors list;
// the admin audit line.
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { FRAME_SESSION_MS, SESSION_MS, SESSION_TOUCH_MS, createSession, hashPassword, hashToken } from './auth.ts';
import { Game } from './game.ts';
import { PLAY_TICKET_MS, createPlayTicket } from './play-tickets.ts';
import { createAdminApp } from './routes-admin.ts';
import { createPublicApp } from './routes-public.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';
import type { Running } from './test-helpers.ts';

const env = makeEnv({ production: true, publicUrl: 'https://pi-apps.tailecb90f.ts.net/quest' });
const { ctx, clock } = env;
const AUTH = { 'x-quest-admin-token': ADMIN_TOKEN };

let pub: Running;
let adm: Running;
before(async () => {
  pub = await listen(createPublicApp(ctx));
  adm = await listen(createAdminApp(ctx));
});
after(async () => {
  await pub.close();
  await adm.close();
  env.cleanup();
});

function addPlayer(username: string): number {
  const r = ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run(username, 'x', clock().toISOString());
  return Number(r.lastInsertRowid);
}

async function ticketFor(playerId: number): Promise<string> {
  const r = await call(adm.url, 'POST', `/admin/players/${playerId}/play-ticket`, { headers: AUTH });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.ticket;
}

async function get(path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; headers: Headers; setCookie: string[]; body: string }> {
  const res = await fetch(pub.url + path, { method, headers, redirect: 'manual' });
  return { status: res.status, headers: res.headers, setCookie: res.headers.getSetCookie(), body: await res.text() };
}

/** The frame session a ticket opens, as its token. */
async function frameToken(playerId: number, headers: Record<string, string> = {}): Promise<string> {
  const r = await get(`/play?ticket=${await ticketFor(playerId)}`, headers);
  assert.equal(r.status, 303);
  const m = /^quest_frame_session=([^;]+)/.exec(r.setCookie.join('\n'));
  assert.ok(m, 'a quest_frame_session cookie was set');
  return m[1];
}

const sessionCount = (playerId: number): number => Number((ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE player_id = ?').get(playerId) as { n: number }).n);
const expiresAt = (token: string): string => (ctx.db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hashToken(token)) as { expires_at: string }).expires_at;

describe('finding 1: HEAD /play', () => {
  test('405 with Allow: GET, no cookie, and the ticket still works for the GET after it', async () => {
    const id = addPlayer('Header');
    for (const prefix of ['', '/quest']) {
      const t = await ticketFor(id);
      const h = await get(`${prefix}/play?ticket=${t}`, {}, 'HEAD');
      assert.equal(h.status, 405, prefix);
      assert.equal(h.headers.get('allow'), 'GET');
      assert.deepEqual(h.setCookie, []);
      assert.equal(h.headers.get('cache-control'), 'no-store');
      assert.equal(h.headers.get('referrer-policy'), 'no-referrer');
      const g = await get(`${prefix}/play?ticket=${t}`);
      assert.equal(g.status, 303, `${prefix}: HEAD did not use the ticket`);
    }
  });
});

describe('finding 2: the frame has its own cookie', () => {
  test('login still sets exactly the first-party cookie it always did', async () => {
    const id = addPlayer('Lax1');
    ctx.db.prepare('UPDATE players SET password_hash = ? WHERE id = ?').run(await hashPassword('lax-password-1'), id);
    const r = await call(pub.url, 'POST', '/api/login', { json: { username: 'Lax1', password: 'lax-password-1' } });
    assert.equal(r.status, 200);
    const c = r.headers.getSetCookie();
    assert.equal(c.length, 1);
    assert.match(c[0], /^quest_session=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Lax$/);
  });

  test('the frame cookie: quest_frame_session, HttpOnly, Secure, Partitioned, SameSite=None, 7 days; the session row says 7 days too', async () => {
    const id = addPlayer('Framer');
    const r = await get(`/quest/play?ticket=${await ticketFor(id)}`);
    assert.equal(r.status, 303);
    assert.equal(r.setCookie.length, 1);
    assert.match(r.setCookie[0], /^quest_frame_session=[A-Za-z0-9_-]{43}; Max-Age=604800; Path=\/; Expires=[^;]+; HttpOnly; Secure; Partitioned; SameSite=None$/);
    const token = /^quest_frame_session=([^;]+)/.exec(r.setCookie[0])![1];
    assert.equal(expiresAt(token), new Date(clock().getTime() + FRAME_SESSION_MS).toISOString());
  });

  test('/api/me refresh re-sets whichever cookie carried the session, with its own attributes', async () => {
    const id = addPlayer('Refresher');
    const frame = await frameToken(id);
    const login = createSession(ctx, id);
    const start = clock();
    try {
      clock.advance(SESSION_TOUCH_MS);
      const f = await get('/api/me', { cookie: `quest_frame_session=${frame}` });
      assert.equal(f.status, 200);
      assert.equal(f.setCookie.length, 1);
      assert.match(f.setCookie[0], /^quest_frame_session=[^;]+; Max-Age=604800; .*HttpOnly; Secure; Partitioned; SameSite=None$/);
      assert.equal(expiresAt(frame), new Date(clock().getTime() + FRAME_SESSION_MS).toISOString(), 'slides by 7 days, not 30');
      const l = await get('/api/me', { cookie: `quest_session=${login}` });
      assert.equal(l.status, 200);
      assert.equal(l.setCookie.length, 1);
      assert.match(l.setCookie[0], /^quest_session=[^;]+; Max-Age=2592000; .*HttpOnly; Secure; SameSite=Lax$/);
      assert.equal(expiresAt(login), new Date(clock().getTime() + SESSION_MS).toISOString());
    } finally {
      clock.set(start);
    }
  });

  test('quest_session is preferred; a dead one falls back to quest_frame_session', async () => {
    const a = addPlayer('Primary');
    const b = addPlayer('Fallback');
    const login = createSession(ctx, a);
    const frame = await frameToken(b);
    const both = await call(pub.url, 'GET', '/api/me', { headers: { cookie: `quest_frame_session=${frame}; quest_session=${login}` } });
    assert.equal(both.body.player.username, 'Primary');
    const dead = await call(pub.url, 'GET', '/api/me', { headers: { cookie: `quest_session=not-a-session; quest_frame_session=${frame}` } });
    assert.equal(dead.status, 200);
    assert.equal(dead.body.player.username, 'Fallback');
  });

  test('a frame session ends after 7 days idle (and use within them slides it)', async () => {
    const id = addPlayer('Idle');
    const frame = await frameToken(id);
    const start = clock();
    try {
      clock.advance(FRAME_SESSION_MS - 60_000);
      assert.equal((await get('/api/me', { cookie: `quest_frame_session=${frame}` })).status, 200);
      clock.advance(FRAME_SESSION_MS - 60_000);
      assert.equal((await get('/api/me', { cookie: `quest_frame_session=${frame}` })).status, 200);
      clock.advance(FRAME_SESSION_MS);
      const gone = await get('/api/me', { cookie: `quest_frame_session=${frame}` });
      assert.equal(gone.status, 401);
      assert.match(gone.setCookie.join('\n'), /^quest_frame_session=; .*Partitioned; SameSite=None$/m, 'the dead frame cookie is cleared as itself');
    } finally {
      clock.set(start);
    }
  });

  test('logout ends both sessions and clears both cookies, each with its own attributes', async () => {
    const id = addPlayer('Leaver2');
    const frame = await frameToken(id);
    const login = createSession(ctx, id);
    assert.equal(sessionCount(id), 2);
    const out = await call(pub.url, 'POST', '/api/logout', { headers: { cookie: `quest_session=${login}; quest_frame_session=${frame}` } });
    assert.equal(out.status, 200);
    const c = out.headers.getSetCookie();
    assert.equal(c.length, 2);
    const first = c.find((x) => x.startsWith('quest_session=;'));
    const framed = c.find((x) => x.startsWith('quest_frame_session=;'));
    assert.ok(first && framed, c.join('\n'));
    assert.match(first, /SameSite=Lax$/);
    assert.doesNotMatch(first, /Partitioned/);
    assert.match(framed, /; HttpOnly; Secure; Partitioned; SameSite=None$/);
    assert.equal(sessionCount(id), 0);
    // With no cookies at all, both are still cleared.
    const bare = await call(pub.url, 'POST', '/api/logout');
    assert.equal(bare.headers.getSetCookie().length, 2);
  });

  test('a new ticket in the same frame replaces the old frame session instead of piling up', async () => {
    const id = addPlayer('Reopener');
    const first = await frameToken(id);
    const second = await frameToken(id, { cookie: `quest_frame_session=${first}` });
    assert.notEqual(first, second);
    assert.equal(sessionCount(id), 1);
    assert.equal((await get('/api/me', { cookie: `quest_frame_session=${first}` })).status, 401);
    assert.equal((await get('/api/me', { cookie: `quest_frame_session=${second}` })).status, 200);
    // A first-party session alongside it is left alone.
    const login = createSession(ctx, id);
    await frameToken(id, { cookie: `quest_session=${login}; quest_frame_session=${second}` });
    assert.equal((await get('/api/me', { cookie: `quest_session=${login}` })).status, 200);
    assert.equal(sessionCount(id), 2);
  });

  test('the game routes take the frame cookie too', async () => {
    const gEnv = makeEnv({ publicUrl: 'https://pi-apps.tailecb90f.ts.net/quest' });
    const game = new Game(gEnv.ctx, { seed: 99 });
    const server: Server = await new Promise((resolve) => {
      const s = createPublicApp(gEnv.ctx, { game }).listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const id = Number(gEnv.ctx.db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('Gamer', 'x', ?)").run(gEnv.clock().toISOString()).lastInsertRowid);
      const frame = createSession(gEnv.ctx, id, FRAME_SESSION_MS);
      assert.equal((await call(base, 'GET', '/api/world')).status, 401, 'positive control: needs a session');
      const r = await call(base, 'GET', '/quest/api/world', { headers: { cookie: `quest_frame_session=${frame}` } });
      assert.equal(r.status, 200);
      assert.equal(r.body.you.username, 'Gamer');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      gEnv.cleanup();
    }
  });
});

describe('finding 3: a junk or spent ticket never takes the write lock', () => {
  test('while another connection holds the write lock, unknown and expired tickets still answer 410 at once', async () => {
    const id = addPlayer('Locked');
    const start = clock();
    const expired = createPlayTicket(ctx, id);
    assert.ok(expired.ok);
    clock.advance(PLAY_TICKET_MS);
    const other = new DatabaseSync(ctx.config.dbPath);
    other.exec('BEGIN IMMEDIATE');
    try {
      const t0 = performance.now();
      assert.equal((await get(`/play?ticket=${'Z'.repeat(43)}`)).status, 410);
      assert.equal((await get(`/play?ticket=${expired.ticket}`)).status, 410);
      assert.ok(performance.now() - t0 < 1000, 'no wait on the lock (busy_timeout is 5 s)');
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
    // Redeeming never prunes: the expired row stays until the next ticket is made.
    assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM play_tickets WHERE token_hash = ?').get(hashToken(expired.ticket)) as { n: number }).n, 1);
    await ticketFor(id);
    assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM play_tickets WHERE token_hash = ?').get(hashToken(expired.ticket)) as { n: number }).n, 0);
    clock.set(start);
  });
});

describe('finding 4: default frame ancestors', () => {
  test("'self', NEURO and pi5 only: no nuero.nickward.co.uk", async () => {
    const r = await get('/api/health');
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'self' https://neuro.nickward.co.uk https://pi5.tailecb90f.ts.net");
    assert.doesNotMatch(r.headers.get('content-security-policy') ?? '', /nuero/);
  });
});

describe('finding 5: audit line', () => {
  test('issuing a ticket logs one line with the player id and username, never the ticket or url', async () => {
    const id = addPlayer('Audited');
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    let body: { ticket: string; url: string };
    try {
      const r = await call(adm.url, 'POST', `/admin/players/${id}/play-ticket`, { headers: AUTH });
      assert.equal(r.status, 201);
      body = r.body;
    } finally {
      console.log = original;
    }
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0], new RegExp(`player ${id} \\(Audited\\)`));
    assert.ok(!lines[0].includes(body.ticket) && !lines[0].includes(body.url) && !lines[0].includes('ticket='), lines[0]);
    // Refusals make no audit line.
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    try {
      assert.equal((await call(adm.url, 'POST', '/admin/players/99999/play-ticket', { headers: AUTH })).status, 404);
    } finally {
      console.log = original;
    }
    assert.equal(lines.length, 1);
  });
});
