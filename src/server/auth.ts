import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';
import type { Clock, Ctx } from './db.ts';

// ---------------------------------------------------------------------------
// Passwords: scrypt from node:crypto (built in, no native module).
// Stored as scrypt$N$r$p$saltB64$hashB64.

const SCRYPT_N = 2 ** 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 64;

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function scryptOptions(N: number, r: number, p: number): ScryptOptions {
  // scrypt needs about 128 * N * r bytes; leave headroom over Node's 32 MB default.
  return { N, r, p, maxmem: 256 * N * r + 1024 * 1024 };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scryptAsync(password, salt, KEY_BYTES, scryptOptions(SCRYPT_N, SCRYPT_R, SCRYPT_P));
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** False for a wrong password AND for any stored value that is not a well-formed scrypt hash. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nRaw, rRaw, pRaw, saltB64, hashB64] = parts;
  const N = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  if (![N, r, p].every((v) => Number.isSafeInteger(v) && v > 0)) return false;
  if (N > 2 ** 20 || r > 32 || p > 16) return false;
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(hashB64, 'base64');
  if (salt.length === 0 || expected.length === 0) return false;
  let actual: Buffer;
  try {
    actual = await scryptAsync(password, salt, expected.length, scryptOptions(N, r, p));
  } catch {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

// A real hash of a random password: verifying against it costs the same as a
// real check, so an unknown username takes as long as a wrong password.
let dummyHash: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  return dummyHash;
}

// ---------------------------------------------------------------------------
// Tokens: 32 random bytes, base64url. Only the SHA-256 hash is ever stored.

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

// ---------------------------------------------------------------------------
// Validation rules shared by invites and login.

export const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;

export function passwordLength(password: string): number {
  return [...password].length;
}

export function isValidPassword(password: string): boolean {
  const n = passwordLength(password);
  return n >= PASSWORD_MIN && n <= PASSWORD_MAX;
}

// ---------------------------------------------------------------------------
// Players.

export interface PlayerRow {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
  last_seen_at: string | null;
  removed_at: string | null;
}

export interface PublicPlayer {
  id: number;
  username: string;
}

export function publicPlayer(row: PlayerRow): PublicPlayer {
  return { id: row.id, username: row.username };
}

export function getPlayer(ctx: Ctx, id: number): PlayerRow | null {
  return (ctx.db.prepare('SELECT * FROM players WHERE id = ?').get(id) as PlayerRow | undefined) ?? null;
}

export function findPlayerByUsername(ctx: Ctx, username: string): PlayerRow | null {
  return (ctx.db.prepare('SELECT * FROM players WHERE username = ?').get(username) as PlayerRow | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Sessions: opaque random token in an httpOnly cookie; SHA-256 hash in the DB.

export const SESSION_COOKIE = 'quest_session';
export const SESSION_DAYS = 30;
export const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_MS = 60 * 1000;

/**
 * NEURO's frame (play tickets) gets its own cookie: Partitioned and
 * SameSite=None, so it cannot be confused with the first-party one, and a
 * shorter life. It is an ordinary session otherwise.
 */
export const FRAME_SESSION_COOKIE = 'quest_frame_session';
export const FRAME_SESSION_DAYS = 7;
export const FRAME_SESSION_MS = FRAME_SESSION_DAYS * 24 * 60 * 60 * 1000;

/** The session cookies in the order they are read: the first-party one wins. */
export const SESSION_COOKIES = [
  { name: SESSION_COOKIE, ttlMs: SESSION_MS },
  { name: FRAME_SESSION_COOKIE, ttlMs: FRAME_SESSION_MS },
] as const;
export type SessionCookieName = (typeof SESSION_COOKIES)[number]['name'];

interface SessionRow {
  id: number;
  player_id: number;
  expires_at: string;
  last_seen_at: string;
}

export function createSession(ctx: Ctx, playerId: number, ttlMs: number = SESSION_MS): string {
  const token = newToken();
  const now = ctx.clock();
  const nowIso = now.toISOString();
  ctx.db
    .prepare('INSERT INTO sessions (token_hash, player_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(hashToken(token), playerId, nowIso, new Date(now.getTime() + ttlMs).toISOString(), nowIso);
  ctx.db.prepare('UPDATE players SET last_seen_at = ? WHERE id = ?').run(nowIso, playerId);
  return token;
}

export interface SessionLookup {
  player: PublicPlayer;
  /** True when the expiry slid forward, so the cookie should be re-sent. */
  refreshed: boolean;
}

/**
 * Resolves a session token to its player. Expired sessions are deleted.
 * A removed player's sessions never authenticate. The sliding expiry and
 * last_seen are written at most once a minute.
 */
export function lookupSession(ctx: Ctx, token: string, ttlMs: number = SESSION_MS): SessionLookup | null {
  const row = ctx.db
    .prepare('SELECT id, player_id, expires_at, last_seen_at FROM sessions WHERE token_hash = ?')
    .get(hashToken(token)) as SessionRow | undefined;
  if (!row) return null;
  const now = ctx.clock();
  const nowIso = now.toISOString();
  if (row.expires_at <= nowIso) {
    ctx.db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return null;
  }
  const player = getPlayer(ctx, row.player_id);
  if (!player || player.removed_at !== null) return null;

  let refreshed = false;
  if (now.getTime() - Date.parse(row.last_seen_at) >= SESSION_TOUCH_MS) {
    ctx.db
      .prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .run(nowIso, new Date(now.getTime() + ttlMs).toISOString(), row.id);
    ctx.db.prepare('UPDATE players SET last_seen_at = ? WHERE id = ?').run(nowIso, player.id);
    refreshed = true;
  }
  return { player: publicPlayer(player), refreshed };
}

export interface CookieSession extends SessionLookup {
  token: string;
  /** Which cookie carried it: a refresh re-sets that one, with its own attributes. */
  cookie: SessionCookieName;
  ttlMs: number;
}

/**
 * The session behind a request's cookies: quest_session first, then
 * quest_frame_session. Each slides by its own cookie's lifetime.
 */
export function sessionFromCookies(ctx: Ctx, read: (name: string) => string | null): CookieSession | null {
  for (const c of SESSION_COOKIES) {
    const token = read(c.name);
    const session = token ? lookupSession(ctx, token, c.ttlMs) : null;
    if (session && token) return { ...session, token, cookie: c.name, ttlMs: c.ttlMs };
  }
  return null;
}

export function deleteSession(ctx: Ctx, token: string): void {
  ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

// ---------------------------------------------------------------------------
// Login, with an in-memory failure limit per (IP, lowercased username).

export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export class LoginLimiter {
  private failures = new Map<string, number[]>();
  private clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  private key(ip: string, username: string): string {
    return `${ip}\u0000${username.toLowerCase()}`;
  }

  private recent(key: string, nowMs: number): number[] {
    const list = (this.failures.get(key) ?? []).filter((t) => nowMs - t < LOGIN_WINDOW_MS);
    if (list.length === 0) this.failures.delete(key);
    else this.failures.set(key, list);
    return list;
  }

  isBlocked(ip: string, username: string): boolean {
    return this.recent(this.key(ip, username), this.clock().getTime()).length >= LOGIN_MAX_FAILURES;
  }

  recordFailure(ip: string, username: string): void {
    const nowMs = this.clock().getTime();
    const key = this.key(ip, username);
    const list = this.recent(key, nowMs);
    list.push(nowMs);
    this.failures.set(key, list);
    if (this.failures.size > 5000) {
      for (const k of [...this.failures.keys()]) this.recent(k, nowMs);
    }
  }

  clear(ip: string, username: string): void {
    this.failures.delete(this.key(ip, username));
  }
}

export type LoginResult =
  | { ok: true; player: PublicPlayer; token: string }
  | { ok: false; error: 'bad_login' | 'rate_limited' };

export async function login(
  ctx: Ctx,
  limiter: LoginLimiter,
  ip: string,
  username: string,
  password: string,
): Promise<LoginResult> {
  if (limiter.isBlocked(ip, username)) return { ok: false, error: 'rate_limited' };
  const player = findPlayerByUsername(ctx, username);
  const valid = player
    ? await verifyPassword(password, player.password_hash)
    : (await verifyPassword(password, await getDummyHash()), false);
  // Re-read after the await: the player may have been removed, or the
  // password reset, while the hash was being checked.
  const current = player ? getPlayer(ctx, player.id) : null;
  if (!valid || !current || current.removed_at !== null || current.password_hash !== player?.password_hash) {
    limiter.recordFailure(ip, username);
    return { ok: false, error: 'bad_login' };
  }
  limiter.clear(ip, username);
  return { ok: true, player: publicPlayer(current), token: createSession(ctx, current.id) };
}
