import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createSession, lookupSession } from './auth.ts';
import { acceptInvite, peekInvite } from './invites.ts';
import { createAdminApp } from './routes-admin.ts';
import { createPublicApp } from './routes-public.ts';
import { ADMIN_TOKEN, call, listen, makeEnv, tokenFromLink } from './test-helpers.ts';
import type { Running } from './test-helpers.ts';

const env = makeEnv();
const { ctx, clock } = env;
const AUTH = { 'x-quest-admin-token': ADMIN_TOKEN };

let server: Running;
let base: string;
before(async () => {
  server = await listen(createAdminApp(ctx));
  base = server.url;
});
after(async () => {
  await server.close();
  env.cleanup();
});

const admin = (method: string, path: string, opts: Parameters<typeof call>[3] = {}) =>
  call(base, method, path, { ...opts, headers: { ...AUTH, ...opts.headers } });

async function addPlayer(username: string): Promise<number> {
  const r = await admin('POST', '/admin/invites');
  const accepted = await acceptInvite(ctx, tokenFromLink(r.body.link), { username, password: 'player-password' });
  assert.ok(accepted.ok);
  return accepted.player.id;
}

describe('admin authentication', () => {
  test('the right token is accepted (positive control)', async () => {
    const r = await admin('GET', '/admin/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });

  test('a missing, wrong, prefixed or truncated token is 401 on every route', async () => {
    const tokens: Array<string | undefined> = [undefined, '', 'wrong', ADMIN_TOKEN.slice(0, -1), `${ADMIN_TOKEN}x`, ADMIN_TOKEN.toUpperCase()];
    const routes: Array<[string, string]> = [
      ['GET', '/admin/health'],
      ['GET', '/admin/players'],
      ['GET', '/admin/invites'],
      ['POST', '/admin/invites'],
      ['DELETE', '/admin/invites/1'],
      ['POST', '/admin/players/1/reset'],
      ['DELETE', '/admin/players/1'],
      ['GET', '/admin/nope'],
    ];
    for (const t of tokens) {
      for (const [method, path] of routes) {
        const headers: Record<string, string> = t === undefined ? {} : { 'x-quest-admin-token': t };
        const r = await call(base, method, path, { headers });
        assert.equal(r.status, 401, `${method} ${path} with ${JSON.stringify(t)}`);
        assert.deepEqual(r.body, { error: 'unauthorised' });
      }
    }
    // Nothing was created by the refused POSTs.
    assert.deepEqual((await admin('GET', '/admin/invites')).body, { invites: [] });
  });

  test('a request through Funnel is 404 even with the right token', async () => {
    const r = await admin('GET', '/admin/health', { headers: { 'tailscale-funnel-request': '?1' } });
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, { error: 'not_found' });
    const empty = await admin('GET', '/admin/health', { headers: { 'tailscale-funnel-request': '' } });
    assert.equal(empty.status, 404);
    const without = await admin('GET', '/admin/health');
    assert.equal(without.status, 200);
  });

  test('with no admin token configured, the admin API refuses everything (even an empty header)', async () => {
    const off = makeEnv({ adminToken: '' });
    const s = await listen(createAdminApp(off.ctx));
    try {
      assert.equal((await call(s.url, 'GET', '/admin/health', { headers: { 'x-quest-admin-token': '' } })).status, 401);
      assert.equal((await call(s.url, 'GET', '/admin/health')).status, 401);
    } finally {
      await s.close();
      off.cleanup();
    }
  });

  test('the public app does not expose admin routes, even with the token', async () => {
    const pub = await listen(createPublicApp(ctx));
    try {
      for (const path of ['/admin/health', '/quest/admin/health', '/api/admin/health']) {
        const r = await call(pub.url, 'GET', path, { headers: AUTH });
        assert.equal(r.status, 404, path);
      }
      assert.equal((await call(pub.url, 'GET', '/api/health')).status, 200);
    } finally {
      await pub.close();
    }
  });
});

describe('admin invites', () => {
  test('POST /admin/invites: 201 with the invite and a link; the token is never shown again', async () => {
    const r = await admin('POST', '/admin/invites', { json: { note: 'for Wren' } });
    assert.equal(r.status, 201);
    assert.equal(r.body.invite.kind, 'invite');
    assert.equal(r.body.invite.note, 'for Wren');
    assert.equal(r.body.invite.status, 'open');
    assert.equal(r.body.invite.playerId, null);
    assert.equal(r.body.invite.username, null);
    assert.equal(r.body.invite.usedAt, null);
    assert.equal(r.body.invite.revokedAt, null);
    assert.match(r.body.link, /^https:\/\/quest\.example\.test\/quest\/invite\/[A-Za-z0-9_-]{43}$/);
    const token = tokenFromLink(r.body.link);
    assert.deepEqual(peekInvite(ctx, token), { status: 'open', kind: 'invite' });

    const list = await admin('GET', '/admin/invites');
    assert.equal(list.status, 200);
    assert.equal(list.body.invites[0].id, r.body.invite.id);
    const listed = JSON.stringify(list.body);
    assert.ok(!listed.includes(token));
    assert.ok(!listed.includes('link'));
    assert.ok(!listed.includes('token'));
    assert.deepEqual(Object.keys(list.body.invites[0]).sort(), [
      'createdAt',
      'expiresAt',
      'id',
      'kind',
      'note',
      'playerId',
      'revokedAt',
      'status',
      'usedAt',
      'username',
    ]);
  });

  test('note is optional; when given it must be a 1 to 80 character string', async () => {
    assert.equal((await admin('POST', '/admin/invites')).status, 201);
    assert.equal((await admin('POST', '/admin/invites', { json: {} })).status, 201);
    assert.equal((await admin('POST', '/admin/invites', { json: { note: 'n'.repeat(80) } })).status, 201);
    for (const note of ['', 'n'.repeat(81), 5, null, ['x'], { a: 1 }]) {
      const r = await admin('POST', '/admin/invites', { json: { note } });
      assert.equal(r.status, 400, JSON.stringify(note));
      assert.equal(r.body.error, 'invalid_note');
    }
  });

  test('junk bodies are 400', async () => {
    const before = (await admin('GET', '/admin/invites')).body.invites.length;
    assert.equal((await admin('POST', '/admin/invites', { json: { note: 'x', kind: 'reset' } })).body.error, 'unknown_field');
    assert.equal((await admin('POST', '/admin/invites', { json: ['x'] })).status, 400);
    assert.equal((await admin('POST', '/admin/invites', { json: 'x' })).status, 400);
    assert.equal((await admin('POST', '/admin/invites', { rawBody: '{nope' })).body.error, 'invalid_json');
    assert.equal(
      (await admin('POST', '/admin/invites', { rawBody: 'note=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).body.error,
      'json_only',
    );
    assert.equal((await admin('GET', '/admin/invites')).body.invites.length, before);
  });

  test('statuses in the list: open, used (with who), expired, revoked', async () => {
    const used = await admin('POST', '/admin/invites', { json: { note: 'used one' } });
    await acceptInvite(ctx, tokenFromLink(used.body.link), { username: 'UsedBy', password: 'player-password' });
    const expired = await admin('POST', '/admin/invites', { json: { note: 'expired one' } });
    ctx.db.prepare('UPDATE invites SET expires_at = ? WHERE id = ?').run(clock().toISOString(), expired.body.invite.id);
    const revoked = await admin('POST', '/admin/invites', { json: { note: 'revoked one' } });
    assert.equal((await admin('DELETE', `/admin/invites/${revoked.body.invite.id}`)).status, 200);
    const open = await admin('POST', '/admin/invites', { json: { note: 'open one' } });

    const byId = new Map<number, any>((await admin('GET', '/admin/invites')).body.invites.map((i: any) => [i.id, i]));
    assert.equal(byId.get(used.body.invite.id).status, 'used');
    assert.equal(byId.get(used.body.invite.id).username, 'UsedBy');
    assert.equal(typeof byId.get(used.body.invite.id).usedAt, 'string');
    assert.equal(byId.get(expired.body.invite.id).status, 'expired');
    assert.equal(byId.get(revoked.body.invite.id).status, 'revoked');
    assert.equal(typeof byId.get(revoked.body.invite.id).revokedAt, 'string');
    assert.equal(byId.get(open.body.invite.id).status, 'open');
  });

  test('DELETE /admin/invites/:id: 200 revokes, 409 not_open after, 404 unknown, 400 bad id', async () => {
    const r = await admin('POST', '/admin/invites');
    const id = r.body.invite.id;
    const del = await admin('DELETE', `/admin/invites/${id}`);
    assert.equal(del.status, 200);
    assert.deepEqual(del.body, { ok: true });
    assert.deepEqual(peekInvite(ctx, tokenFromLink(r.body.link)), { status: 'revoked' });
    const again = await admin('DELETE', `/admin/invites/${id}`);
    assert.equal(again.status, 409);
    assert.deepEqual(again.body, { error: 'not_open' });
    assert.equal((await admin('DELETE', '/admin/invites/999999')).status, 404);
    for (const bad of ['abc', '1.5', '-1', '0', '01', '99999999999999999999']) {
      const b = await admin('DELETE', `/admin/invites/${bad}`);
      assert.equal(b.status, 400, bad);
      assert.deepEqual(b.body, { error: 'invalid_id' });
    }
    // A junk body on a bodiless route is 400 and changes nothing.
    const other = await admin('POST', '/admin/invites');
    assert.equal((await admin('DELETE', `/admin/invites/${other.body.invite.id}`, { json: { force: true } })).status, 400);
    assert.deepEqual(peekInvite(ctx, tokenFromLink(other.body.link)), { status: 'open', kind: 'invite' });
  });
});

describe('admin players', () => {
  test('GET /admin/players lists newest first with the agreed fields; health counts active players', async () => {
    const a = await addPlayer('Older');
    clock.advance(1000);
    const b = await addPlayer('Newer');
    const r = await admin('GET', '/admin/players');
    assert.equal(r.status, 200);
    const ids = r.body.players.map((p: any) => p.id);
    assert.ok(ids.indexOf(b) < ids.indexOf(a));
    assert.deepEqual(Object.keys(r.body.players[0]).sort(), ['createdAt', 'id', 'lastSeenAt', 'removedAt', 'username']);
    assert.ok(!JSON.stringify(r.body).includes('scrypt'));
    const health = await admin('GET', '/admin/health');
    assert.equal(health.body.players, r.body.players.filter((p: any) => p.removedAt === null).length);
    assert.equal(health.body.version, '2.0.0-test');
  });

  test('POST /admin/players/:id/reset: 201 reset link; a second one revokes the first', async () => {
    const id = await addPlayer('NeedsReset');
    const first = await admin('POST', `/admin/players/${id}/reset`);
    assert.equal(first.status, 201);
    assert.equal(first.body.invite.kind, 'reset');
    assert.equal(first.body.invite.playerId, id);
    assert.equal(first.body.invite.username, 'NeedsReset');
    assert.match(first.body.link, /^https:\/\/quest\.example\.test\/quest\/invite\/[A-Za-z0-9_-]{43}$/);
    const second = await admin('POST', `/admin/players/${id}/reset`);
    assert.equal(second.status, 201);
    assert.deepEqual(peekInvite(ctx, tokenFromLink(first.body.link)), { status: 'revoked' });
    assert.deepEqual(peekInvite(ctx, tokenFromLink(second.body.link)), { status: 'open', kind: 'reset', username: 'NeedsReset' });
    assert.equal((await admin('POST', '/admin/players/999999/reset')).status, 404);
    assert.equal((await admin('POST', '/admin/players/x/reset')).status, 400);
    assert.equal((await admin('POST', `/admin/players/${id}/reset`, { json: { password: 'set-it-for-me' } })).status, 400);
  });

  test('DELETE /admin/players/:id: removes, ends sessions, revokes resets; 409 twice; 404 unknown; reset 404 after', async () => {
    const id = await addPlayer('Departing');
    const session = createSession(ctx, id);
    assert.ok(lookupSession(ctx, session));
    const reset = await admin('POST', `/admin/players/${id}/reset`);
    const del = await admin('DELETE', `/admin/players/${id}`);
    assert.equal(del.status, 200);
    assert.deepEqual(del.body, { ok: true });
    assert.equal(lookupSession(ctx, session), null);
    assert.deepEqual(peekInvite(ctx, tokenFromLink(reset.body.link)), { status: 'revoked' });
    const listed = (await admin('GET', '/admin/players')).body.players.find((p: any) => p.id === id);
    assert.equal(typeof listed.removedAt, 'string');
    const again = await admin('DELETE', `/admin/players/${id}`);
    assert.equal(again.status, 409);
    assert.deepEqual(again.body, { error: 'already_removed' });
    assert.equal((await admin('POST', `/admin/players/${id}/reset`)).status, 404);
    assert.equal((await admin('DELETE', '/admin/players/999999')).status, 404);
    assert.equal((await admin('DELETE', '/admin/players/1e3')).status, 400);
  });

  test('unknown admin routes are JSON 404s once authenticated', async () => {
    const r = await admin('GET', '/admin/adventurers');
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, { error: 'not_found' });
  });
});
