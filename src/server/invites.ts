import { createSession, getPlayer, hashPassword, hashToken, newToken, publicPlayer } from './auth.ts';
import type { PlayerRow, PublicPlayer } from './auth.ts';
import { tx } from './db.ts';
import type { Ctx } from './db.ts';

export const INVITE_DAYS = 7;
export const INVITE_MS = INVITE_DAYS * 24 * 60 * 60 * 1000;

export type InviteKind = 'invite' | 'reset';
export type InviteStatus = 'open' | 'used' | 'expired' | 'revoked';

interface InviteRow {
  id: number;
  kind: InviteKind;
  token_hash: string;
  note: string | null;
  player_id: number | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  username: string | null;
}

export interface AdminInvite {
  id: number;
  kind: InviteKind;
  note: string | null;
  playerId: number | null;
  username: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  status: InviteStatus;
}

export interface AdminPlayer {
  id: number;
  username: string;
  createdAt: string;
  lastSeenAt: string | null;
  removedAt: string | null;
}

const INVITE_SELECT = `
  SELECT i.*, p.username AS username
  FROM invites i LEFT JOIN players p ON p.id = i.player_id`;

export function inviteStatus(row: Pick<InviteRow, 'used_at' | 'revoked_at' | 'expires_at'>, nowIso: string): InviteStatus {
  if (row.used_at !== null) return 'used';
  if (row.revoked_at !== null) return 'revoked';
  if (row.expires_at <= nowIso) return 'expired';
  return 'open';
}

function toAdminInvite(row: InviteRow, nowIso: string): AdminInvite {
  return {
    id: row.id,
    kind: row.kind,
    note: row.note,
    playerId: row.player_id,
    username: row.username,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    revokedAt: row.revoked_at,
    status: inviteStatus(row, nowIso),
  };
}

function inviteById(ctx: Ctx, id: number): InviteRow | null {
  return (ctx.db.prepare(`${INVITE_SELECT} WHERE i.id = ?`).get(id) as InviteRow | undefined) ?? null;
}

function inviteByToken(ctx: Ctx, token: string): InviteRow | null {
  return (ctx.db.prepare(`${INVITE_SELECT} WHERE i.token_hash = ?`).get(hashToken(token)) as InviteRow | undefined) ?? null;
}

export function listInvites(ctx: Ctx): AdminInvite[] {
  const nowIso = ctx.clock().toISOString();
  const rows = ctx.db.prepare(`${INVITE_SELECT} ORDER BY i.created_at DESC, i.id DESC`).all() as unknown as InviteRow[];
  return rows.map((r) => toAdminInvite(r, nowIso));
}

function insertInvite(ctx: Ctx, kind: InviteKind, note: string | null, playerId: number | null): { invite: AdminInvite; token: string } {
  const token = newToken();
  const now = ctx.clock();
  const result = ctx.db
    .prepare('INSERT INTO invites (kind, token_hash, note, player_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(kind, hashToken(token), note, playerId, now.toISOString(), new Date(now.getTime() + INVITE_MS).toISOString());
  const row = inviteById(ctx, Number(result.lastInsertRowid));
  if (!row) throw new Error('invite vanished after insert');
  return { invite: toAdminInvite(row, now.toISOString()), token };
}

/** A new-player invite. The token is returned here and never again. */
export function createInvite(ctx: Ctx, note: string | null): { invite: AdminInvite; token: string } {
  return insertInvite(ctx, 'invite', note, null);
}

function revokeOpenResets(ctx: Ctx, playerId: number, nowIso: string): void {
  ctx.db
    .prepare(
      `UPDATE invites SET revoked_at = ?
       WHERE kind = 'reset' AND player_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    )
    .run(nowIso, playerId, nowIso);
}

/** A password-reset link for an active player; earlier open resets are revoked. Null if unknown or removed. */
export function createReset(ctx: Ctx, playerId: number): { invite: AdminInvite; token: string } | null {
  return tx(ctx.db, () => {
    const player = getPlayer(ctx, playerId);
    if (!player || player.removed_at !== null) return null;
    revokeOpenResets(ctx, playerId, ctx.clock().toISOString());
    return insertInvite(ctx, 'reset', null, playerId);
  });
}

export function revokeInvite(ctx: Ctx, id: number): 'ok' | 'not_found' | 'not_open' {
  return tx(ctx.db, () => {
    const row = inviteById(ctx, id);
    if (!row) return 'not_found';
    const nowIso = ctx.clock().toISOString();
    if (inviteStatus(row, nowIso) !== 'open') return 'not_open';
    ctx.db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ?').run(nowIso, id);
    return 'ok';
  });
}

export type InvitePeek =
  | { status: 'not_found' }
  | { status: 'used' | 'expired' | 'revoked' }
  | { status: 'open'; kind: 'invite' }
  | { status: 'open'; kind: 'reset'; username: string };

function peekRow(row: InviteRow | null, player: PlayerRow | null, nowIso: string): InvitePeek {
  if (!row) return { status: 'not_found' };
  const status = inviteStatus(row, nowIso);
  if (status !== 'open') return { status };
  if (row.kind === 'invite') return { status: 'open', kind: 'invite' };
  // A reset for a player who has since gone cannot be used.
  if (!player || player.removed_at !== null) return { status: 'revoked' };
  return { status: 'open', kind: 'reset', username: player.username };
}

export function peekInvite(ctx: Ctx, token: string): InvitePeek {
  const row = inviteByToken(ctx, token);
  const player = row?.kind === 'reset' && row.player_id !== null ? getPlayer(ctx, row.player_id) : null;
  return peekRow(row, player, ctx.clock().toISOString());
}

export type AcceptResult =
  | { ok: true; player: PublicPlayer; sessionToken: string }
  | { ok: false; error: 'not_found' | 'used' | 'expired' | 'revoked' | 'username_taken' | 'wrong_kind' };

/**
 * Uses an invite or reset exactly once. The password is hashed first (slow,
 * async); everything after that is one synchronous IMMEDIATE transaction that
 * re-checks the invite, so two concurrent accepts cannot both succeed.
 * For kind 'invite' a username is required; for 'reset' it must be absent.
 */
export async function acceptInvite(
  ctx: Ctx,
  token: string,
  input: { username?: string; password: string },
): Promise<AcceptResult> {
  const passwordHash = await hashPassword(input.password);
  return tx(ctx.db, (): AcceptResult => {
    const row = inviteByToken(ctx, token);
    const player = row?.kind === 'reset' && row.player_id !== null ? getPlayer(ctx, row.player_id) : null;
    const nowIso = ctx.clock().toISOString();
    const peek = peekRow(row, player, nowIso);
    if (peek.status !== 'open') return { ok: false, error: peek.status };
    if (!row) return { ok: false, error: 'not_found' };
    if ((row.kind === 'invite') !== (input.username !== undefined)) return { ok: false, error: 'wrong_kind' };

    const claim = (playerId: number): boolean =>
      Number(
        ctx.db
          .prepare(
            `UPDATE invites SET used_at = ?, player_id = ?
             WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
          )
          .run(nowIso, playerId, row.id, nowIso).changes,
      ) === 1;

    if (row.kind === 'invite') {
      const username = input.username as string;
      const taken = ctx.db.prepare('SELECT 1 FROM players WHERE username = ?').get(username);
      if (taken) return { ok: false, error: 'username_taken' };
      const inserted = ctx.db
        .prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)')
        .run(username, passwordHash, nowIso);
      const playerId = Number(inserted.lastInsertRowid);
      if (!claim(playerId)) throw new Error('invite claim lost inside a transaction');
      const sessionToken = createSession(ctx, playerId);
      return { ok: true, player: { id: playerId, username }, sessionToken };
    }

    const target = player as PlayerRow;
    ctx.db.prepare('UPDATE players SET password_hash = ? WHERE id = ?').run(passwordHash, target.id);
    ctx.db.prepare('DELETE FROM sessions WHERE player_id = ?').run(target.id);
    if (!claim(target.id)) throw new Error('reset claim lost inside a transaction');
    const sessionToken = createSession(ctx, target.id);
    return { ok: true, player: publicPlayer(target), sessionToken };
  });
}

// ---------------------------------------------------------------------------
// Player administration.

export function listPlayers(ctx: Ctx): AdminPlayer[] {
  const rows = ctx.db.prepare('SELECT * FROM players ORDER BY created_at DESC, id DESC').all() as unknown as PlayerRow[];
  return rows.map((r) => ({
    id: r.id,
    username: r.username,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    removedAt: r.removed_at,
  }));
}

export function countActivePlayers(ctx: Ctx): number {
  const row = ctx.db.prepare('SELECT COUNT(*) AS n FROM players WHERE removed_at IS NULL').get() as { n: number };
  return Number(row.n);
}

/** Sets removed_at, ends every session and revokes open resets. The username stays reserved. */
export function removePlayer(ctx: Ctx, id: number): 'ok' | 'not_found' | 'already_removed' {
  return tx(ctx.db, () => {
    const player = getPlayer(ctx, id);
    if (!player) return 'not_found';
    if (player.removed_at !== null) return 'already_removed';
    const nowIso = ctx.clock().toISOString();
    ctx.db.prepare('UPDATE players SET removed_at = ? WHERE id = ?').run(nowIso, id);
    ctx.db.prepare('DELETE FROM sessions WHERE player_id = ?').run(id);
    revokeOpenResets(ctx, id, nowIso);
    return 'ok';
  });
}
