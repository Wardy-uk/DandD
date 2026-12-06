import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { LoginLimiter, createSession, hashToken, login, lookupSession, verifyPassword } from './auth.ts';
import {
  INVITE_MS,
  acceptInvite,
  countActivePlayers,
  createInvite,
  createReset,
  listInvites,
  listPlayers,
  peekInvite,
  removePlayer,
  revokeInvite,
} from './invites.ts';
import { makeEnv } from './test-helpers.ts';

describe('invites (module level)', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const { ctx, clock } = env;

  async function newPlayer(username: string, password = 'a-good-password'): Promise<number> {
    const { token } = createInvite(ctx, null);
    const r = await acceptInvite(ctx, token, { username, password });
    assert.equal(r.ok, true);
    if (!r.ok) throw new Error('setup failed');
    return r.player.id;
  }

  test('a new invite is open, stores only the token hash, and expires in 7 days', () => {
    const { invite, token } = createInvite(ctx, 'for Wren');
    assert.equal(invite.status, 'open');
    assert.equal(invite.kind, 'invite');
    assert.equal(invite.note, 'for Wren');
    assert.equal(invite.expiresAt, new Date(clock().getTime() + INVITE_MS).toISOString());
    const row = ctx.db.prepare('SELECT token_hash FROM invites WHERE id = ?').get(invite.id) as { token_hash: string };
    assert.equal(row.token_hash, hashToken(token));
    assert.notEqual(row.token_hash, token);
    assert.deepEqual(peekInvite(ctx, token), { status: 'open', kind: 'invite' });
  });

  test('an invite can be used once: the second accept gets "used"', async () => {
    const { token } = createInvite(ctx, null);
    const first = await acceptInvite(ctx, token, { username: 'Wren', password: 'wren-password' });
    assert.equal(first.ok, true);
    const second = await acceptInvite(ctx, token, { username: 'Wren2', password: 'wren-password' });
    assert.deepEqual(second, { ok: false, error: 'used' });
    assert.deepEqual(peekInvite(ctx, token), { status: 'used' });
    // Only the first player exists.
    const names = listPlayers(ctx).map((p) => p.username);
    assert.ok(names.includes('Wren'));
    assert.ok(!names.includes('Wren2'));
  });

  test('two concurrent accepts of one invite: exactly one wins', async () => {
    const { token } = createInvite(ctx, null);
    const results = await Promise.all([
      acceptInvite(ctx, token, { username: 'RaceA', password: 'race-password' }),
      acceptInvite(ctx, token, { username: 'RaceB', password: 'race-password' }),
    ]);
    const wins = results.filter((r) => r.ok);
    const losses = results.filter((r) => !r.ok);
    assert.equal(wins.length, 1);
    assert.equal(losses.length, 1);
    assert.deepEqual(losses[0], { ok: false, error: 'used' });
    const names = listPlayers(ctx).map((p) => p.username);
    assert.equal(names.filter((n) => n === 'RaceA' || n === 'RaceB').length, 1);
  });

  test('expiry follows the pinned clock: open 1 ms before, expired at the moment', async () => {
    const { invite, token } = createInvite(ctx, null);
    const start = clock();
    clock.set(new Date(Date.parse(invite.expiresAt) - 1));
    assert.deepEqual(peekInvite(ctx, token), { status: 'open', kind: 'invite' });
    clock.set(new Date(invite.expiresAt));
    assert.deepEqual(peekInvite(ctx, token), { status: 'expired' });
    assert.deepEqual(await acceptInvite(ctx, token, { username: 'Late', password: 'late-password' }), {
      ok: false,
      error: 'expired',
    });
    assert.equal(listInvites(ctx).find((i) => i.id === invite.id)?.status, 'expired');
    clock.set(start);
  });

  test('a taken username (any case) is refused and does NOT consume the invite', async () => {
    await newPlayer('Kestrel');
    const { token } = createInvite(ctx, null);
    assert.deepEqual(await acceptInvite(ctx, token, { username: 'kESTREL', password: 'kestrel-pass' }), {
      ok: false,
      error: 'username_taken',
    });
    assert.deepEqual(peekInvite(ctx, token), { status: 'open', kind: 'invite' });
    const retry = await acceptInvite(ctx, token, { username: 'Kestrel2', password: 'kestrel-pass' });
    assert.equal(retry.ok, true);
  });

  test('revoke: open -> revoked; then not_open; unknown -> not_found', async () => {
    const { invite, token } = createInvite(ctx, null);
    assert.equal(revokeInvite(ctx, invite.id), 'ok');
    assert.deepEqual(peekInvite(ctx, token), { status: 'revoked' });
    assert.deepEqual(await acceptInvite(ctx, token, { username: 'Nope', password: 'nope-password' }), {
      ok: false,
      error: 'revoked',
    });
    assert.equal(revokeInvite(ctx, invite.id), 'not_open');
    assert.equal(revokeInvite(ctx, 999_999), 'not_found');
  });

  test('a used invite cannot be revoked, and records who joined', async () => {
    const { invite, token } = createInvite(ctx, null);
    const r = await acceptInvite(ctx, token, { username: 'Joiner', password: 'joiner-password' });
    assert.equal(r.ok, true);
    assert.equal(revokeInvite(ctx, invite.id), 'not_open');
    const listed = listInvites(ctx).find((i) => i.id === invite.id);
    assert.equal(listed?.status, 'used');
    assert.equal(listed?.username, 'Joiner');
  });

  test('reset: new password works, old one does not, and every other session ends', async () => {
    const id = await newPlayer('Resetter', 'old-password-1');
    const s1 = createSession(ctx, id);
    const s2 = createSession(ctx, id);
    assert.ok(lookupSession(ctx, s1));
    const created = createReset(ctx, id);
    assert.ok(created);
    assert.deepEqual(peekInvite(ctx, created.token), { status: 'open', kind: 'reset', username: 'Resetter' });
    const r = await acceptInvite(ctx, created.token, { password: 'new-password-1' });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(lookupSession(ctx, s1), null);
    assert.equal(lookupSession(ctx, s2), null);
    assert.equal(lookupSession(ctx, r.sessionToken)?.player.username, 'Resetter');
    const limiter = new LoginLimiter(clock);
    assert.equal((await login(ctx, limiter, 'ip', 'Resetter', 'old-password-1')).ok, false);
    assert.equal((await login(ctx, limiter, 'ip', 'Resetter', 'new-password-1')).ok, true);
  });

  test('a reset refuses a username field and an invite requires one (wrong_kind)', async () => {
    const id = await newPlayer('KindCheck');
    const reset = createReset(ctx, id);
    assert.ok(reset);
    assert.deepEqual(await acceptInvite(ctx, reset.token, { username: 'x', password: 'whatever-pass' }), {
      ok: false,
      error: 'wrong_kind',
    });
    assert.deepEqual(peekInvite(ctx, reset.token), { status: 'open', kind: 'reset', username: 'KindCheck' });
    const { token } = createInvite(ctx, null);
    assert.deepEqual(await acceptInvite(ctx, token, { password: 'whatever-pass' }), { ok: false, error: 'wrong_kind' });
  });

  test('a second reset revokes the first open one', () => {
    const playerId = listPlayers(ctx).find((p) => p.username === 'Wren')?.id;
    assert.ok(playerId);
    const a = createReset(ctx, playerId);
    const b = createReset(ctx, playerId);
    assert.ok(a && b);
    assert.deepEqual(peekInvite(ctx, a.token), { status: 'revoked' });
    assert.deepEqual(peekInvite(ctx, b.token), { status: 'open', kind: 'reset', username: 'Wren' });
  });

  test('removing a player: sessions end, resets revoked, login refused, username stays reserved', async () => {
    const id = await newPlayer('Leaver', 'leaver-password');
    const session = createSession(ctx, id);
    const reset = createReset(ctx, id);
    assert.ok(reset);
    const before = countActivePlayers(ctx);
    assert.equal(removePlayer(ctx, id), 'ok');
    assert.equal(countActivePlayers(ctx), before - 1);
    assert.equal(lookupSession(ctx, session), null);
    assert.deepEqual(peekInvite(ctx, reset.token), { status: 'revoked' });
    assert.equal(createReset(ctx, id), null);
    const limiter = new LoginLimiter(clock);
    assert.deepEqual(await login(ctx, limiter, 'ip', 'Leaver', 'leaver-password'), { ok: false, error: 'bad_login' });
    // The hash is intact (the refusal is the removal, not a broken password).
    const row = ctx.db.prepare('SELECT password_hash FROM players WHERE id = ?').get(id) as { password_hash: string };
    assert.equal(await verifyPassword('leaver-password', row.password_hash), true);
    const { token } = createInvite(ctx, null);
    assert.deepEqual(await acceptInvite(ctx, token, { username: 'leaver', password: 'another-pass' }), {
      ok: false,
      error: 'username_taken',
    });
    assert.equal(removePlayer(ctx, id), 'already_removed');
    assert.equal(removePlayer(ctx, 999_999), 'not_found');
  });

  test('a session created before removal never authenticates, even if the row survived', async () => {
    const id = await newPlayer('Ghost', 'ghost-password');
    const token = createSession(ctx, id);
    assert.ok(lookupSession(ctx, token));
    // Simulate a removal that left a session row behind.
    ctx.db.prepare('UPDATE players SET removed_at = ? WHERE id = ?').run(clock().toISOString(), id);
    assert.equal(lookupSession(ctx, token), null);
  });

  test('listings are newest first', () => {
    clock.advance(1000);
    const { invite } = createInvite(ctx, 'newest');
    assert.equal(listInvites(ctx)[0].id, invite.id);
    const players = listPlayers(ctx);
    for (let i = 1; i < players.length; i++) {
      assert.ok(players[i - 1].createdAt >= players[i].createdAt);
    }
    assert.ok(players.length > 1);
  });
});
