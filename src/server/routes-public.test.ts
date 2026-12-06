import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { SESSION_MS } from './auth.ts';
import { INVITE_MS, createInvite, createReset, removePlayer } from './invites.ts';
import { createPublicApp } from './routes-public.ts';
import { call, listen, makeEnv } from './test-helpers.ts';
import type { Running } from './test-helpers.ts';

const env = makeEnv();
const { ctx, clock } = env;
const clientDir = join(env.dir, 'client');
mkdirSync(join(clientDir, 'assets'), { recursive: true });
writeFileSync(join(clientDir, 'index.html'), '<!doctype html><title>Quest test shell</title>');
writeFileSync(join(clientDir, 'assets', 'app.js'), 'console.log("quest")');

let server: Running;
let base: string;
before(async () => {
  server = await listen(createPublicApp(ctx, { clientDir }));
  base = server.url;
});
after(async () => {
  await server.close();
  env.cleanup();
});

/** Creates a player through the real invite route; returns its session cookie and id. */
async function join_(username: string, password: string): Promise<{ cookie: string; id: number }> {
  const { token } = createInvite(ctx, null);
  const r = await call(base, 'POST', `/api/invite/${token}`, { json: { username, password } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.cookie);
  return { cookie: r.cookie, id: r.body.player.id };
}

describe('prefix strip and static serving', () => {
  test('/api/health and /quest/api/health both answer', async () => {
    for (const path of ['/api/health', '/quest/api/health']) {
      const r = await call(base, 'GET', path);
      assert.equal(r.status, 200, path);
      assert.deepEqual(r.body, { ok: true, version: '2.0.0-test' });
    }
  });

  test('a path that merely starts with "quest" is not stripped', async () => {
    const r = await call(base, 'GET', '/questing/api/health');
    assert.notDeepEqual(r.body, { ok: true, version: '2.0.0-test' });
    const ok = await call(base, 'GET', '/quest/api/health?x=1');
    assert.equal(ok.status, 200);
  });

  test('the client shell is served at /, /quest, /quest/ and deep links; assets resolve with or without the prefix', async () => {
    for (const path of ['/', '/quest', '/quest/', '/quest/invite/abc', '/invite/abc']) {
      const r = await call(base, 'GET', path);
      assert.equal(r.status, 200, path);
      assert.match(String(r.body), /Quest test shell/, path);
    }
    for (const path of ['/assets/app.js', '/quest/assets/app.js']) {
      const r = await call(base, 'GET', path);
      assert.equal(r.status, 200, path);
      assert.match(String(r.body), /console\.log/);
    }
  });

  test('unknown /api routes are JSON 404s, not the client shell', async () => {
    for (const path of ['/api/nope', '/quest/api/nope']) {
      const r = await call(base, 'GET', path);
      assert.equal(r.status, 404);
      assert.deepEqual(r.body, { error: 'not_found' });
    }
  });

  test('the admin API is not mounted on the public port (a GET just gets the client shell)', async () => {
    const headers = { 'x-quest-admin-token': ctx.config.adminToken };
    const r = await call(base, 'GET', '/admin/health', { headers });
    assert.match(String(r.body), /Quest test shell/);
    assert.ok(!JSON.stringify(r.body).includes('"players"'));
    const post = await call(base, 'POST', '/admin/invites', { headers, json: {} });
    assert.equal(post.status, 404);
    assert.deepEqual(post.body, { error: 'not_found' });
  });
});

describe('invite routes', () => {
  test('GET an open invite says kind invite; unknown and malformed tokens are 404', async () => {
    const { token } = createInvite(ctx, null);
    const ok = await call(base, 'GET', `/api/invite/${token}`);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { kind: 'invite' });
    const unknown = await call(base, 'GET', `/api/invite/${'A'.repeat(43)}`);
    assert.equal(unknown.status, 404);
    const malformed = await call(base, 'GET', '/api/invite/short');
    assert.equal(malformed.status, 404);
  });

  test('accepting creates the player, sets a cookie and signs them in', async () => {
    const { token } = createInvite(ctx, null);
    const r = await call(base, 'POST', `/quest/api/invite/${token}`, { json: { username: 'Wren', password: 'wren-password' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.player.username, 'Wren');
    assert.equal(typeof r.body.player.id, 'number');
    const setCookie = r.headers.getSetCookie().join('\n');
    assert.match(setCookie, /quest_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Path=\//);
    assert.doesNotMatch(setCookie, /Secure/); // development config
    const me = await call(base, 'GET', '/api/me', { cookie: r.cookie });
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, { player: r.body.player });
  });

  test('used, revoked and expired invites answer 410 with the reason, for GET and POST', async () => {
    const used = createInvite(ctx, null);
    assert.equal((await call(base, 'POST', `/api/invite/${used.token}`, { json: { username: 'Used1', password: 'used-password' } })).status, 200);
    const revoked = createInvite(ctx, null);
    ctx.db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ?').run(clock().toISOString(), revoked.invite.id);
    const expired = createInvite(ctx, null);
    ctx.db.prepare('UPDATE invites SET expires_at = ? WHERE id = ?').run(clock().toISOString(), expired.invite.id);

    for (const [token, reason] of [
      [used.token, 'used'],
      [revoked.token, 'revoked'],
      [expired.token, 'expired'],
    ] as const) {
      const g = await call(base, 'GET', `/api/invite/${token}`);
      assert.equal(g.status, 410);
      assert.deepEqual(g.body, { error: reason });
      const p = await call(base, 'POST', `/api/invite/${token}`, { json: { username: 'Another1', password: 'another-pass' } });
      assert.equal(p.status, 410);
      assert.deepEqual(p.body, { error: reason });
    }
  });

  test('expiry on the pinned clock over HTTP: open just before 7 days, 410 at 7 days', async () => {
    const { token } = createInvite(ctx, null);
    const start = clock();
    clock.advance(INVITE_MS - 1);
    assert.equal((await call(base, 'GET', `/api/invite/${token}`)).status, 200);
    clock.advance(1);
    const r = await call(base, 'GET', `/api/invite/${token}`);
    assert.equal(r.status, 410);
    assert.deepEqual(r.body, { error: 'expired' });
    clock.set(start);
  });

  test('two concurrent HTTP accepts of one invite: one 200, one 410 used', async () => {
    const { token } = createInvite(ctx, null);
    const [a, b] = await Promise.all([
      call(base, 'POST', `/api/invite/${token}`, { json: { username: 'Twin1', password: 'twin-password' } }),
      call(base, 'POST', `/api/invite/${token}`, { json: { username: 'Twin2', password: 'twin-password' } }),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 410]);
    const loser = a.status === 410 ? a : b;
    assert.deepEqual(loser.body, { error: 'used' });
    assert.equal(loser.cookie, null);
  });

  test('username rules: 3 to 20 of [A-Za-z0-9_-], unique ignoring case (409)', async () => {
    const good = ['abc', 'A_b-9', 'x'.repeat(20)];
    const bad: unknown[] = ['ab', 'x'.repeat(21), 'has space', 'émile', 'semi;colon', '', 42, null, ['abc'], { a: 1 }];
    for (const username of bad) {
      const { token } = createInvite(ctx, null);
      const r = await call(base, 'POST', `/api/invite/${token}`, { json: { username, password: 'fine-password' } });
      assert.equal(r.status, 400, JSON.stringify(username));
      assert.equal(r.body.error, 'invalid_username');
      assert.equal(r.body.field, 'username');
    }
    for (const username of good) {
      const { token } = createInvite(ctx, null);
      const r = await call(base, 'POST', `/api/invite/${token}`, { json: { username, password: 'fine-password' } });
      assert.equal(r.status, 200, username);
      assert.equal(r.body.player.username, username);
    }
    const { token } = createInvite(ctx, null);
    const taken = await call(base, 'POST', `/api/invite/${token}`, { json: { username: 'WREN', password: 'fine-password' } });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error, 'username_taken');
    // The invite survives a 409 and still works with another name.
    const retry = await call(base, 'POST', `/api/invite/${token}`, { json: { username: 'Wren-two', password: 'fine-password' } });
    assert.equal(retry.status, 200);
  });

  test('password rules: 10 to 200 characters, never trimmed or clamped', async () => {
    for (const password of ['a'.repeat(9), 'a'.repeat(201), '', 1234567890, null]) {
      const { token } = createInvite(ctx, null);
      const r = await call(base, 'POST', `/api/invite/${token}`, { json: { username: 'PwCheck', password } });
      assert.equal(r.status, 400, String(password));
      assert.equal(r.body.error, 'invalid_password');
    }
    const ten = createInvite(ctx, null);
    assert.equal((await call(base, 'POST', `/api/invite/${ten.token}`, { json: { username: 'PwTen', password: 'a'.repeat(10) } })).status, 200);
    const max = createInvite(ctx, null);
    assert.equal((await call(base, 'POST', `/api/invite/${max.token}`, { json: { username: 'PwMax', password: 'b'.repeat(200) } })).status, 200);
    // Spaces are part of the password: "  padded  " logs in only as typed.
    const sp = createInvite(ctx, null);
    assert.equal((await call(base, 'POST', `/api/invite/${sp.token}`, { json: { username: 'Spacey', password: '  padded pass  ' } })).status, 200);
    assert.equal((await call(base, 'POST', '/api/login', { json: { username: 'Spacey', password: 'padded pass' } })).status, 401);
    assert.equal((await call(base, 'POST', '/api/login', { json: { username: 'Spacey', password: '  padded pass  ' } })).status, 200);
  });

  test('junk bodies are 400 and do not consume the invite', async () => {
    const { token } = createInvite(ctx, null);
    const cases: Array<{ name: string; opts: Parameters<typeof call>[3]; error: string }> = [
      { name: 'extra field', opts: { json: { username: 'Junk1', password: 'junk-password', admin: true } }, error: 'unknown_field' },
      { name: 'array body', opts: { json: ['Junk1', 'junk-password'] }, error: 'invalid_body' },
      { name: 'string body', opts: { json: 'hello' }, error: 'invalid_json' },
      { name: 'null body', opts: { rawBody: 'null' }, error: 'invalid_json' },
      { name: 'broken JSON', opts: { rawBody: '{"username":' }, error: 'invalid_json' },
      { name: 'text/plain', opts: { rawBody: 'username=x', headers: { 'content-type': 'text/plain' } }, error: 'json_only' },
      { name: 'no body', opts: {}, error: 'invalid_body' },
    ];
    for (const c of cases) {
      const r = await call(base, 'POST', `/api/invite/${token}`, c.opts);
      assert.equal(r.status, 400, c.name);
      assert.equal(r.body.error, c.error, c.name);
    }
    assert.equal((await call(base, 'GET', `/api/invite/${token}`)).status, 200);
    const ok = await call(base, 'POST', `/api/invite/${token}`, { json: { username: 'Junk1', password: 'junk-password' } });
    assert.equal(ok.status, 200);
  });
});

describe('login, sessions and logout', () => {
  test('login: right password 200 with cookie; wrong, unknown and removed all 401 bad_login', async () => {
    const { id } = await join_('Kestrel', 'kestrel-password');
    const ok = await call(base, 'POST', '/api/login', { json: { username: 'kestrel', password: 'kestrel-password' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.player.username, 'Kestrel');
    assert.ok(ok.cookie);

    const wrong = await call(base, 'POST', '/api/login', { json: { username: 'Kestrel', password: 'not-the-password' } });
    const unknown = await call(base, 'POST', '/api/login', { json: { username: 'Nobody', password: 'kestrel-password' } });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(wrong.body, unknown.body);
    assert.equal(wrong.body.error, 'bad_login');
    assert.equal(wrong.cookie, null);

    assert.equal(removePlayer(ctx, id), 'ok');
    const removed = await call(base, 'POST', '/api/login', { json: { username: 'Kestrel', password: 'kestrel-password' } });
    assert.equal(removed.status, 401);
    assert.deepEqual(removed.body, wrong.body);
    // Removal also ended the session issued above.
    assert.equal((await call(base, 'GET', '/api/me', { cookie: ok.cookie })).status, 401);
  });

  test('login junk is 400 (missing, non-string, extra fields)', async () => {
    for (const json of [{}, { username: 'a' }, { password: 'abcdefghijk' }, { username: 1, password: 'x' }, { username: 'a', password: 'b', remember: true }]) {
      const r = await call(base, 'POST', '/api/login', { json });
      assert.equal(r.status, 400, JSON.stringify(json));
    }
  });

  test('rate limit: 10 failures per (IP, username) in 15 minutes, then 429 even for the right password', async () => {
    await join_('Limited', 'limited-password');
    const ip = { 'x-forwarded-for': '203.0.113.7' };
    for (let i = 0; i < 10; i++) {
      const r = await call(base, 'POST', '/api/login', { json: { username: 'Limited', password: `wrong-pass-${i}` }, headers: ip });
      assert.equal(r.status, 401, `attempt ${i + 1}`);
    }
    const blocked = await call(base, 'POST', '/api/login', { json: { username: 'LIMITED', password: 'limited-password' }, headers: ip });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, 'rate_limited');
    // Another IP is unaffected.
    const other = await call(base, 'POST', '/api/login', {
      json: { username: 'Limited', password: 'limited-password' },
      headers: { 'x-forwarded-for': '198.51.100.9' },
    });
    assert.equal(other.status, 200);
    // After the window, the first IP can log in again.
    const start = clock();
    clock.advance(15 * 60 * 1000);
    const later = await call(base, 'POST', '/api/login', { json: { username: 'Limited', password: 'limited-password' }, headers: ip });
    assert.equal(later.status, 200);
    clock.set(start);
  });

  test('/api/me: 401 without a cookie or with a junk one; logout ends the session and clears the cookie', async () => {
    const { cookie } = await join_('Leaver', 'leaver-password');
    assert.equal((await call(base, 'GET', '/api/me')).status, 401);
    assert.equal((await call(base, 'GET', '/api/me', { cookie: 'not-a-real-token' })).status, 401);
    assert.equal((await call(base, 'GET', '/api/me', { cookie })).status, 200);
    const out = await call(base, 'POST', '/quest/api/logout', { cookie });
    assert.equal(out.status, 200);
    assert.match(out.headers.getSetCookie().join('\n'), /quest_session=;/);
    assert.equal((await call(base, 'GET', '/api/me', { cookie })).status, 401);
  });

  test('a session expires after 30 days idle, but use within the window slides it', async () => {
    const { cookie } = await join_('Sleeper', 'sleeper-password');
    const start = clock();
    clock.advance(SESSION_MS - 60_000);
    const slid = await call(base, 'GET', '/api/me', { cookie });
    assert.equal(slid.status, 200);
    assert.equal(slid.cookie, cookie); // re-sent with a fresh Max-Age
    clock.advance(SESSION_MS - 60_000);
    assert.equal((await call(base, 'GET', '/api/me', { cookie })).status, 200);
    clock.advance(SESSION_MS);
    assert.equal((await call(base, 'GET', '/api/me', { cookie })).status, 401);
    clock.set(start);
  });

  test('reset over HTTP: GET names the player, POST sets the password and ends old sessions', async () => {
    const { cookie: oldCookie, id } = await join_('Forgetful', 'forgot-password');
    const created = createReset(ctx, id);
    assert.ok(created);
    const g = await call(base, 'GET', `/api/invite/${created.token}`);
    assert.equal(g.status, 200);
    assert.deepEqual(g.body, { kind: 'reset', username: 'Forgetful' });
    const withName = await call(base, 'POST', `/api/invite/${created.token}`, { json: { username: 'Forgetful', password: 'brand-new-pass' } });
    assert.equal(withName.status, 400);
    assert.equal(withName.body.error, 'unknown_field');
    const p = await call(base, 'POST', `/api/invite/${created.token}`, { json: { password: 'brand-new-pass' } });
    assert.equal(p.status, 200);
    assert.equal(p.body.player.username, 'Forgetful');
    assert.equal((await call(base, 'GET', '/api/me', { cookie: oldCookie })).status, 401);
    assert.equal((await call(base, 'GET', '/api/me', { cookie: p.cookie })).status, 200);
    assert.equal((await call(base, 'POST', '/api/login', { json: { username: 'Forgetful', password: 'forgot-password' } })).status, 401);
    assert.equal((await call(base, 'POST', '/api/login', { json: { username: 'Forgetful', password: 'brand-new-pass' } })).status, 200);
    assert.equal((await call(base, 'GET', `/api/invite/${created.token}`)).status, 410);
  });
});

describe('production cookie', () => {
  test('the session cookie is Secure in production', async () => {
    const prodEnv = makeEnv({ production: true });
    const s = await listen(createPublicApp(prodEnv.ctx));
    try {
      const { token } = createInvite(prodEnv.ctx, null);
      const r = await call(s.url, 'POST', `/api/invite/${token}`, { json: { username: 'Secure1', password: 'secure-password' } });
      assert.equal(r.status, 200);
      assert.match(r.headers.getSetCookie().join('\n'), /; Secure/);
    } finally {
      await s.close();
      prodEnv.cleanup();
    }
  });
});
