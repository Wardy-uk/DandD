// Play tickets: how NEURO opens Quest inside a frame with the player already
// signed in. NEURO asks the admin API for a ticket, then points its iframe at
// QUEST_PUBLIC_URL/play?ticket=...; the public route swaps the ticket for an
// ordinary session (in its own cookie, quest_frame_session, for 7 days).
// Same rules as invite tokens: 32 random bytes, only the SHA-256 hash is
// stored, single use. A ticket lives 60 seconds.
import { FRAME_SESSION_MS, createSession, getPlayer, hashToken, newToken, publicPlayer } from './auth.ts';
import type { PublicPlayer } from './auth.ts';
import { tx } from './db.ts';
import type { Ctx } from './db.ts';

export const PLAY_TICKET_MS = 60 * 1000;

export type CreateTicketResult =
  | { ok: true; ticket: string; expiresAt: string; player: PublicPlayer }
  | { ok: false; error: 'not_found' | 'player_removed' };

/** A ticket for an active player. The ticket is returned here and never again. */
export function createPlayTicket(ctx: Ctx, playerId: number): CreateTicketResult {
  return tx(ctx.db, (): CreateTicketResult => {
    const player = getPlayer(ctx, playerId);
    if (!player) return { ok: false, error: 'not_found' };
    if (player.removed_at !== null) return { ok: false, error: 'player_removed' };
    const now = ctx.clock();
    const nowIso = now.toISOString();
    // Used tickets are deleted when they are used; this clears the expired ones.
    ctx.db.prepare('DELETE FROM play_tickets WHERE expires_at <= ?').run(nowIso);
    const ticket = newToken();
    const expiresAt = new Date(now.getTime() + PLAY_TICKET_MS).toISOString();
    ctx.db
      .prepare('INSERT INTO play_tickets (token_hash, player_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(hashToken(ticket), playerId, nowIso, expiresAt);
    return { ok: true, ticket, expiresAt, player: publicPlayer(player) };
  });
}

/**
 * Uses a ticket exactly once and opens a frame session for its player.
 * Null for an unknown, used or expired ticket, and for a removed player: the
 * caller cannot tell which. A plain read comes first, so a junk or spent
 * ticket never takes the write lock; on a hit, the DELETE ... RETURNING inside
 * one IMMEDIATE transaction is the claim, so two uses cannot both succeed.
 */
export function redeemPlayTicket(ctx: Ctx, ticket: string): { player: PublicPlayer; sessionToken: string } | null {
  const hash = hashToken(ticket);
  const seen = ctx.db
    .prepare('SELECT 1 FROM play_tickets WHERE token_hash = ? AND expires_at > ?')
    .get(hash, ctx.clock().toISOString());
  if (!seen) return null;
  return tx(ctx.db, () => {
    const nowIso = ctx.clock().toISOString();
    const row = ctx.db
      .prepare('DELETE FROM play_tickets WHERE token_hash = ? AND expires_at > ? RETURNING player_id')
      .get(hash, nowIso) as { player_id: number } | undefined;
    if (!row) return null;
    const player = getPlayer(ctx, row.player_id);
    if (!player || player.removed_at !== null) return null;
    return { player: publicPlayer(player), sessionToken: createSession(ctx, player.id, FRAME_SESSION_MS) };
  });
}
