import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  LoginLimiter,
  SESSION_MS,
  createSession,
  hashPassword,
  hashToken,
  isValidPassword,
  login,
  lookupSession,
  newToken,
  safeEqual,
  verifyPassword,
} from './auth.ts';
import { makeEnv, pinnedClock } from './test-helpers.ts';

describe('password hashing', () => {
  test('hash has the scrypt$N$r$p$salt$hash shape with the agreed parameters', async () => {
    const h = await hashPassword('correct horse battery');
    const parts = h.split('$');
    assert.equal(parts.length, 6);
    assert.deepEqual(parts.slice(0, 4), ['scrypt', '32768', '8', '1']);
    assert.equal(Buffer.from(parts[4], 'base64').length, 16);
    assert.equal(Buffer.from(parts[5], 'base64').length, 64);
  });

  test('verify accepts the right password and refuses a wrong one', async () => {
    const h = await hashPassword('correct horse battery');
    assert.equal(await verifyPassword('correct horse battery', h), true);
    assert.equal(await verifyPassword('correct horse batterY', h), false);
    assert.equal(await verifyPassword('', h), false);
  });

  test('the same password hashes differently each time (random salt), and both verify', async () => {
    const a = await hashPassword('same password here');
    const b = await hashPassword('same password here');
    assert.notEqual(a, b);
    assert.equal(await verifyPassword('same password here', a), true);
    assert.equal(await verifyPassword('same password here', b), true);
  });

  test('malformed stored values never verify (and do not throw)', async () => {
    const good = await hashPassword('a fine password');
    assert.equal(await verifyPassword('a fine password', good), true);
    for (const bad of ['', 'plaintext', 'bcrypt$1$2$3$4$5', 'scrypt$x$8$1$AAAA$AAAA', 'scrypt$32768$8$1$$', good.replace('scrypt', 'argon2id')]) {
      assert.equal(await verifyPassword('a fine password', bad), false, bad);
    }
  });

  test('password length rule is 10 to 200 characters, counted as characters', () => {
    assert.equal(isValidPassword('a'.repeat(9)), false);
    assert.equal(isValidPassword('a'.repeat(10)), true);
    assert.equal(isValidPassword('a'.repeat(200)), true);
    assert.equal(isValidPassword('a'.repeat(201)), false);
    // Ten emoji are ten characters even though each is two UTF-16 units.
    assert.equal(isValidPassword('\u{1F409}'.repeat(10)), true);
    assert.equal(isValidPassword('\u{1F409}'.repeat(9)), false);
  });
});

describe('tokens', () => {
  test('tokens are 32 bytes of base64url and unique', () => {
    const a = newToken();
    const b = newToken();
    assert.match(a, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(a, 'base64url').length, 32);
    assert.notEqual(a, b);
  });

  test('only a SHA-256 hex hash is derived for storage', () => {
    const t = newToken();
    assert.match(hashToken(t), /^[0-9a-f]{64}$/);
    assert.equal(hashToken(t), hashToken(t));
    assert.notEqual(hashToken(t), t);
  });

  test('safeEqual compares exactly, including different lengths', () => {
    assert.equal(safeEqual('abc', 'abc'), true);
    assert.equal(safeEqual('abc', 'abd'), false);
    assert.equal(safeEqual('abc', 'abcd'), false);
    assert.equal(safeEqual('', 'x'), false);
  });
});

describe('LoginLimiter', () => {
  test('blocks after 10 failures in 15 minutes, per IP and lowercased username', () => {
    const clock = pinnedClock();
    const limiter = new LoginLimiter(clock);
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) limiter.recordFailure('1.1.1.1', 'Wren');
    assert.equal(limiter.isBlocked('1.1.1.1', 'wren'), false);
    limiter.recordFailure('1.1.1.1', 'WREN');
    assert.equal(limiter.isBlocked('1.1.1.1', 'wren'), true);
    // Another IP, or another username, is not blocked.
    assert.equal(limiter.isBlocked('2.2.2.2', 'wren'), false);
    assert.equal(limiter.isBlocked('1.1.1.1', 'kestrel'), false);
  });

  test('failures age out of the window on the pinned clock', () => {
    const clock = pinnedClock();
    const limiter = new LoginLimiter(clock);
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) limiter.recordFailure('ip', 'u');
    assert.equal(limiter.isBlocked('ip', 'u'), true);
    clock.advance(LOGIN_WINDOW_MS - 1);
    assert.equal(limiter.isBlocked('ip', 'u'), true);
    clock.advance(1);
    assert.equal(limiter.isBlocked('ip', 'u'), false);
  });

  test('clear() resets the count', () => {
    const limiter = new LoginLimiter(pinnedClock());
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) limiter.recordFailure('ip', 'u');
    assert.equal(limiter.isBlocked('ip', 'u'), true);
    limiter.clear('ip', 'U');
    assert.equal(limiter.isBlocked('ip', 'u'), false);
  });
});

describe('sessions and login (module level)', () => {
  const env = makeEnv();
  after(() => env.cleanup());
  const { ctx, clock } = env;

  async function addPlayer(username: string, password: string): Promise<number> {
    const hash = await hashPassword(password);
    const r = ctx.db
      .prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)')
      .run(username, hash, clock().toISOString());
    return Number(r.lastInsertRowid);
  }

  test('login succeeds with the right password, case-insensitive username, and fails otherwise', async () => {
    await addPlayer('Tamsin', 'tamsin-password-1');
    const limiter = new LoginLimiter(clock);
    const ok = await login(ctx, limiter, 'ip', 'tamsin', 'tamsin-password-1');
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.player.username, 'Tamsin');
    const bad = await login(ctx, limiter, 'ip', 'tamsin', 'wrong-password-1');
    assert.deepEqual(bad, { ok: false, error: 'bad_login' });
    const unknown = await login(ctx, limiter, 'ip', 'nobody', 'tamsin-password-1');
    assert.deepEqual(unknown, { ok: false, error: 'bad_login' });
  });

  test('the session lives 30 days, slides at most once a minute, and stores only a hash', async () => {
    const id = await addPlayer('Slider', 'slider-password');
    const token = createSession(ctx, id);
    const stored = ctx.db.prepare('SELECT token_hash, expires_at FROM sessions WHERE player_id = ?').get(id) as {
      token_hash: string;
      expires_at: string;
    };
    assert.equal(stored.token_hash, hashToken(token));
    assert.notEqual(stored.token_hash, token);
    assert.equal(stored.expires_at, new Date(clock().getTime() + SESSION_MS).toISOString());

    const first = lookupSession(ctx, token);
    assert.equal(first?.player.username, 'Slider');
    assert.equal(first?.refreshed, false);

    clock.advance(59_000);
    assert.equal(lookupSession(ctx, token)?.refreshed, false);
    clock.advance(1_000);
    const slid = lookupSession(ctx, token);
    assert.equal(slid?.refreshed, true);
    const after60 = ctx.db.prepare('SELECT expires_at, last_seen_at FROM sessions WHERE player_id = ?').get(id) as {
      expires_at: string;
      last_seen_at: string;
    };
    assert.equal(after60.last_seen_at, clock().toISOString());
    assert.equal(after60.expires_at, new Date(clock().getTime() + SESSION_MS).toISOString());
    const player = ctx.db.prepare('SELECT last_seen_at FROM players WHERE id = ?').get(id) as { last_seen_at: string };
    assert.equal(player.last_seen_at, clock().toISOString());
  });

  test('an expired session is refused and deleted; a live one in the same DB still works', async () => {
    const id = await addPlayer('Expiring', 'expiring-password');
    const old = createSession(ctx, id);
    clock.advance(SESSION_MS - 1000);
    const fresh = createSession(ctx, id);
    clock.advance(1000);
    assert.equal(lookupSession(ctx, old), null);
    assert.equal(ctx.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(hashToken(old)), undefined);
    assert.equal(lookupSession(ctx, fresh)?.player.username, 'Expiring');
  });

  test('an unknown token is refused', () => {
    assert.equal(lookupSession(ctx, newToken()), null);
  });
});
