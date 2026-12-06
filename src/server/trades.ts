// Trading between adventurers: a live trade window for two adventurers
// standing together, a courier for when players are not online together, and
// dropping things on the ground for anyone. Server-authoritative: you can
// only offer what you own, every move of an item is one SQLite transaction
// that re-checks ownership first, so nothing can be duplicated by any route.
import { chebyshev } from '../rules/battlemap.ts';
import { isQuestItem, itemValue } from '../rules/items.ts';
import { COURIER_FEE_MIN, COURIER_FEE_RATE, TRADE_MAX_ITEMS } from '../rules/tuning.ts';
import type { Item } from '../rules/types.ts';
import { loadItems, moveItems } from './characters.ts';
import { tx } from './db.ts';
import type { Adv, Game, Result } from './game.ts';

export interface Offer {
  items: number[];
  gold: number;
}

export interface Trade {
  id: number;
  a: number;
  b: number;
  offers: Record<number, Offer>;
  accepted: number[];
}

export interface GroundItem {
  id: number;
  name: string;
  rarity: string;
  plane: string;
  x: number;
  y: number;
}

/** Validates an offer's shape: distinct positive whole item ids (at most TRADE_MAX_ITEMS) and whole, non-negative gold. */
export function parseOffer(items: unknown, gold: unknown): Offer | { error: string } {
  if (!Array.isArray(items) || items.length > TRADE_MAX_ITEMS) return { error: 'invalid_items' };
  if (!items.every((i) => typeof i === 'number' && Number.isInteger(i) && i > 0)) return { error: 'invalid_items' };
  if (new Set(items).size !== items.length) return { error: 'invalid_items' };
  if (typeof gold !== 'number' || !Number.isInteger(gold) || gold < 0 || gold > 1e9) return { error: 'invalid_gold' };
  return { items: items as number[], gold };
}

export function courierFee(items: readonly Item[], gold: number): number {
  const value = items.reduce((n, i) => n + itemValue(i), 0) + gold;
  return Math.max(COURIER_FEE_MIN, Math.ceil(value * COURIER_FEE_RATE));
}

export class TradeManager {
  private game: Game;
  private trades = new Map<number, Trade>();
  private byAdv = new Map<number, number>();
  private nextId = 1;
  /** Test hook: called in the middle of a swap, inside the transaction. */
  failPoint: (() => void) | null = null;

  constructor(game: Game) {
    this.game = game;
  }

  /** Two adventurers can trade on the same or next tile, or anywhere in the same settlement. */
  near(a: Adv, b: Adv): boolean {
    if (a.plane !== b.plane) return false;
    if (chebyshev(a.x, a.y, b.x, b.y) <= 1) return true;
    const ta = this.game.settlementAt(a);
    const tb = this.game.settlementAt(b);
    return ta !== null && tb !== null && ta.id === tb.id;
  }

  tradeOf(advId: number): Trade | null {
    const id = this.byAdv.get(advId);
    return id === undefined ? null : (this.trades.get(id) ?? null);
  }

  /** Is this item on offer in an open trade? (Then it cannot be couriered, dropped, salvaged or crafted.) */
  isOffered(advId: number, itemId: number): boolean {
    return this.offered(advId).has(itemId);
  }

  /** Items currently offered in any open trade (they cannot also be couriered or dropped). */
  private offered(advId: number): Set<number> {
    const t = this.tradeOf(advId);
    return new Set(t ? t.offers[advId].items : []);
  }

  private canTrade(a: Adv | null): string | null {
    if (!a) return 'unknown_adventurer';
    if (!a.char) return 'create_first';
    if (a.fightId !== null) return 'in_fight';
    return null;
  }

  publicTrade(t: Trade): Record<string, unknown> {
    const side = (id: number) => {
      const a = this.game.adv(id);
      const items = (a?.char?.items ?? []).filter((i) => t.offers[id].items.includes(i.id));
      return { advId: id, name: a?.name ?? null, player: a?.player ?? null, items, gold: t.offers[id].gold, accepted: t.accepted.includes(id) };
    };
    return { id: t.id, sides: [side(t.a), side(t.b)] };
  }

  private tell(t: Trade): void {
    const msg = { t: 'trade', trade: this.publicTrade(t) };
    for (const id of [t.a, t.b]) {
      const a = this.game.adv(id);
      if (a) this.game.emit({ to: 'player', playerId: a.playerId, msg });
    }
  }

  open(advId: number, withId: unknown): Result<{ trade: Record<string, unknown> }> {
    const a = this.game.adv(advId);
    const err = this.canTrade(a);
    if (err) return { ok: false, error: err };
    if (typeof withId !== 'number' || !Number.isInteger(withId) || withId === advId) return { ok: false, error: 'invalid_partner' };
    const b = this.game.adv(withId);
    const errB = this.canTrade(b);
    if (errB) return { ok: false, error: errB === 'unknown_adventurer' ? 'invalid_partner' : `partner_${errB}` };
    const A = a as Adv;
    const B = b as Adv;
    if (this.byAdv.has(A.id) || this.byAdv.has(B.id)) return { ok: false, error: 'already_trading' };
    if (!this.near(A, B)) return { ok: false, error: 'too_far', message: 'Stand next to them (or in the same settlement) to trade.' };
    if (this.game.playerAbsent(B.playerId, 0)) return { ok: false, error: 'partner_offline' };
    const t: Trade = { id: this.nextId++, a: A.id, b: B.id, offers: { [A.id]: { items: [], gold: 0 }, [B.id]: { items: [], gold: 0 } }, accepted: [] };
    this.trades.set(t.id, t);
    this.byAdv.set(A.id, t.id);
    this.byAdv.set(B.id, t.id);
    this.tell(t);
    return { ok: true, trade: this.publicTrade(t) };
  }

  /** Sets your side of the offer. Any change clears both Accepts. */
  offer(advId: number, items: unknown, gold: unknown): Result {
    const t = this.tradeOf(advId);
    if (!t) return { ok: false, error: 'not_trading' };
    const a = this.game.adv(advId) as Adv;
    const parsed = parseOffer(items, gold);
    if ('error' in parsed) return { ok: false, error: parsed.error };
    const owned = new Map((a.char?.items ?? []).map((i) => [i.id, i]));
    for (const id of parsed.items) {
      const item = owned.get(id);
      if (!item) return { ok: false, error: 'not_your_item' };
      if (item.slot !== null) return { ok: false, error: 'equipped', message: 'Take it off before you trade it.' };
      if (isQuestItem(item.base)) return { ok: false, error: 'quest_item', message: 'A job’s parcel stays with you.' };
    }
    if (parsed.gold > a.gold + a.goldUnbanked) return { ok: false, error: 'not_enough_gold' };
    t.offers[advId] = parsed;
    t.accepted = [];
    this.tell(t);
    return { ok: true };
  }

  accept(advId: number): Result<{ done: boolean }> {
    const t = this.tradeOf(advId);
    if (!t) return { ok: false, error: 'not_trading' };
    if (!t.accepted.includes(advId)) t.accepted.push(advId);
    if (t.accepted.length < 2) {
      this.tell(t);
      return { ok: true, done: false };
    }
    const r = this.swap(t);
    if (!r.ok) {
      this.cancel(t, 'The trade fell through: an offer no longer holds.');
      return r;
    }
    return { ok: true, done: true };
  }

  cancelFor(advId: number, reason: string): Result {
    const t = this.tradeOf(advId);
    if (!t) return { ok: false, error: 'not_trading' };
    this.cancel(t, reason);
    return { ok: true };
  }

  private cancel(t: Trade, reason: string): void {
    if (!this.trades.has(t.id)) return;
    this.trades.delete(t.id);
    this.byAdv.delete(t.a);
    this.byAdv.delete(t.b);
    for (const id of [t.a, t.b]) {
      const a = this.game.adv(id);
      if (a) this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'tradeEnd', id: t.id, done: false, reason } });
    }
  }

  /** The swap: one transaction that re-checks every item and coin before moving anything. */
  private swap(t: Trade): Result {
    const A = this.game.adv(t.a);
    const B = this.game.adv(t.b);
    if (!A || !B || !A.char || !B.char) return { ok: false, error: 'partner_gone' };
    if (!this.near(A, B)) return { ok: false, error: 'too_far' };
    const db = this.game.ctx.db;
    const townA = this.game.settlementAt(A);
    const townB = this.game.settlementAt(B);
    // In a settlement what you receive is banked; in the wild it is not.
    const bankedFor = (x: Adv): boolean => (x === A ? townA : townB) !== null;
    const check = db.prepare("SELECT 1 FROM items WHERE id = ? AND holder = 'adventurer' AND holder_id = ? AND slot IS NULL");
    try {
      tx(db, () => {
        for (const [from, to] of [[A, B], [B, A]] as const) {
          const o = t.offers[from.id];
          for (const id of o.items) if (!check.get(id, from.id)) throw new Error('offer_changed');
          if (o.gold > from.gold + from.goldUnbanked) throw new Error('offer_changed');
          moveItems(db, o.items, 'adventurer', to.id, bankedFor(to));
          this.failPoint?.();
        }
        // Gold: from the bank first; it arrives banked only in a settlement.
        const pay = (from: Adv, to: Adv, n: number): void => {
          const fromBank = Math.min(from.gold, n);
          from.gold -= fromBank;
          from.goldUnbanked -= n - fromBank;
          if (bankedFor(to)) to.gold += n;
          else to.goldUnbanked += n;
        };
        const before = [A.gold, A.goldUnbanked, B.gold, B.goldUnbanked];
        try {
          pay(A, B, t.offers[A.id].gold);
          pay(B, A, t.offers[B.id].gold);
          this.game.saveChar(A);
          this.game.saveChar(B);
        } catch (err) {
          [A.gold, A.goldUnbanked, B.gold, B.goldUnbanked] = before;
          throw err;
        }
      });
    } catch {
      // Nothing moved in the database; reload both packs to be sure memory matches.
      this.reloadItems(A);
      this.reloadItems(B);
      return { ok: false, error: 'offer_changed' };
    }
    this.reloadItems(A);
    this.reloadItems(B);
    this.trades.delete(t.id);
    this.byAdv.delete(t.a);
    this.byAdv.delete(t.b);
    for (const x of [A, B]) {
      this.game.emit({ to: 'player', playerId: x.playerId, msg: { t: 'tradeEnd', id: t.id, done: true, reason: 'Trade done.' } });
      this.game.sendSheet(x);
    }
    return { ok: true };
  }

  private reloadItems(a: Adv): void {
    if (a.char) a.char.items = loadItems(this.game.ctx.db, 'adventurer', a.id);
  }

  /** Cancels any trade whose two sides have drifted apart, gone into a fight, died or disconnected. */
  tick(): void {
    for (const t of [...this.trades.values()]) {
      const A = this.game.adv(t.a);
      const B = this.game.adv(t.b);
      let reason: string | null = null;
      if (!A || !B || !A.char || !B.char) reason = 'The other adventurer is gone.';
      else if (A.fightId !== null || B.fightId !== null) reason = 'A fight broke out.';
      else if (!this.near(A, B)) reason = 'You moved apart.';
      else if (this.game.playerAbsent(A.playerId, 0) || this.game.playerAbsent(B.playerId, 0)) reason = 'Someone disconnected.';
      if (reason) this.cancel(t, reason);
    }
  }

  // -------------------------------------------------------------------------
  // The courier.

  /** Sends items and gold from a settlement to any living adventurer (your own too). Paid at once. */
  send(advId: number, toId: unknown, items: unknown, gold: unknown): Result<{ fee: number }> {
    const a = this.game.adv(advId);
    const err = this.canTrade(a);
    if (err) return { ok: false, error: err };
    const A = a as Adv;
    if (!this.game.settlementAt(A)) return { ok: false, error: 'not_in_settlement', message: 'The courier works from settlements.' };
    if (typeof toId !== 'number' || !Number.isInteger(toId) || toId === advId) return { ok: false, error: 'invalid_recipient' };
    const db = this.game.ctx.db;
    const to = db.prepare('SELECT a.id, a.name, a.created, a.died_at, p.removed_at FROM adventurers a JOIN players p ON p.id = a.player_id WHERE a.id = ?').get(toId) as
      | { id: number; name: string; created: number; died_at: string | null; removed_at: string | null }
      | undefined;
    if (!to || to.died_at !== null || to.removed_at !== null) return { ok: false, error: 'invalid_recipient' };
    const parsed = parseOffer(items, gold);
    if ('error' in parsed) return { ok: false, error: parsed.error };
    if (parsed.items.length === 0 && parsed.gold === 0) return { ok: false, error: 'nothing_to_send' };
    const inTrade = this.offered(A.id);
    const owned = new Map((A.char?.items ?? []).map((i) => [i.id, i]));
    const sending: Item[] = [];
    for (const id of parsed.items) {
      const item = owned.get(id);
      if (!item) return { ok: false, error: 'not_your_item' };
      if (item.slot !== null) return { ok: false, error: 'equipped' };
      if (isQuestItem(item.base)) return { ok: false, error: 'quest_item' };
      if (inTrade.has(id)) return { ok: false, error: 'in_trade', message: 'That is on offer in a trade.' };
      sending.push(item);
    }
    const fee = courierFee(sending, parsed.gold);
    if (parsed.gold + fee > A.gold + A.goldUnbanked) return { ok: false, error: 'not_enough_gold', message: `With the courier's fee of ${fee} that needs ${parsed.gold + fee} gold.` };
    const check = db.prepare("SELECT 1 FROM items WHERE id = ? AND holder = 'adventurer' AND holder_id = ? AND slot IS NULL");
    try {
      tx(db, () => {
        for (const i of sending) if (!check.get(i.id, A.id)) throw new Error('gone');
        const pid = Number(db.prepare('INSERT INTO parcels (from_id, to_id, gold, fee, created_at) VALUES (?, ?, ?, ?, ?)').run(A.id, to.id, parsed.gold, fee, this.game.ctx.clock().toISOString()).lastInsertRowid);
        moveItems(db, sending.map((i) => i.id), 'parcel', pid, true);
        const total = parsed.gold + fee;
        const fromBank = Math.min(A.gold, total);
        A.gold -= fromBank;
        A.goldUnbanked -= total - fromBank;
        this.game.saveChar(A);
      });
    } catch {
      this.reloadItems(A);
      return { ok: false, error: 'offer_changed' };
    }
    this.reloadItems(A);
    this.game.notice(A.playerId, `The courier takes it for ${to.name}, for ${fee} gold. It arrives when they next enter a settlement.`);
    this.game.sendSheet(A);
    return { ok: true, fee };
  }

  /** On entering a settlement: parcels for you arrive, and parcels you sent that cannot be delivered come back. */
  deliver(a: Adv): void {
    if (!a.char) return;
    const db = this.game.ctx.db;
    const nowIso = this.game.ctx.clock().toISOString();
    const notes: string[] = [];
    const incoming = db
      .prepare('SELECT p.id, p.gold, s.name AS from_name, pl.username AS from_player FROM parcels p JOIN adventurers s ON s.id = p.from_id JOIN players pl ON pl.id = s.player_id WHERE p.to_id = ? AND p.delivered_at IS NULL AND p.returned_at IS NULL ORDER BY p.id')
      .all(a.id) as Array<{ id: number; gold: number; from_name: string; from_player: string }>;
    const returning = db
      .prepare('SELECT p.id, p.gold, t.name AS to_name FROM parcels p JOIN adventurers t ON t.id = p.to_id JOIN players pl ON pl.id = t.player_id WHERE p.from_id = ? AND p.delivered_at IS NULL AND p.returned_at IS NULL AND (t.died_at IS NOT NULL OR pl.removed_at IS NOT NULL) ORDER BY p.id')
      .all(a.id) as Array<{ id: number; gold: number; to_name: string }>;
    if (incoming.length === 0 && returning.length === 0) return;
    tx(db, () => {
      for (const p of incoming) {
        const items = loadItems(db, 'parcel', p.id);
        moveItems(db, items.map((i) => i.id), 'adventurer', a.id, true);
        a.gold += p.gold;
        db.prepare('UPDATE parcels SET delivered_at = ? WHERE id = ?').run(nowIso, p.id);
        notes.push(`From ${p.from_name} (${p.from_player}): ${[p.gold ? `${p.gold} gold` : '', ...items.map((i) => i.name)].filter(Boolean).join(', ')}.`);
      }
      for (const p of returning) {
        const items = loadItems(db, 'parcel', p.id);
        moveItems(db, items.map((i) => i.id), 'adventurer', a.id, true);
        a.gold += p.gold;
        db.prepare('UPDATE parcels SET returned_at = ? WHERE id = ?').run(nowIso, p.id);
        notes.push(`Returned, ${p.to_name} could not take it: ${[p.gold ? `${p.gold} gold` : '', ...items.map((i) => i.name)].filter(Boolean).join(', ')}.`);
      }
      this.game.saveChar(a);
    });
    this.reloadItems(a);
    this.game.notice(a.playerId, `The courier finds you. ${notes.join(' ')}`);
    this.game.sendSheet(a);
  }

  /** Parcels a player has sent that are still on the road, and ones waiting for them. */
  parcelsFor(advId: number): Array<Record<string, unknown>> {
    return (
      this.game.ctx.db
        .prepare(
          `SELECT p.id, p.from_id, p.to_id, p.gold, p.fee, p.created_at, f.name AS from_name, t.name AS to_name,
            (SELECT COUNT(*) FROM items i WHERE i.holder = 'parcel' AND i.holder_id = p.id) AS items
           FROM parcels p JOIN adventurers f ON f.id = p.from_id JOIN adventurers t ON t.id = p.to_id
           WHERE (p.from_id = ? OR p.to_id = ?) AND p.delivered_at IS NULL AND p.returned_at IS NULL ORDER BY p.id`,
        )
        .all(advId, advId) as Array<Record<string, unknown>>
    ).map((r) => ({ id: r.id, fromId: r.from_id, toId: r.to_id, from: r.from_name, to: r.to_name, gold: r.gold, fee: r.fee, items: Number(r.items), sentAt: r.created_at }));
  }

  // -------------------------------------------------------------------------
  // Dropping and picking up.

  ground(): GroundItem[] {
    const rows = this.game.ctx.db
      .prepare("SELECT g.item_id, g.plane, g.x, g.y, i.name, i.rarity FROM ground g JOIN items i ON i.id = g.item_id WHERE i.holder = 'ground' ORDER BY g.item_id")
      .all() as Array<{ item_id: number; plane: string; x: number; y: number; name: string; rarity: string }>;
    return rows.map((r) => ({ id: r.item_id, name: r.name, rarity: r.rarity, plane: r.plane, x: r.x, y: r.y }));
  }

  private tellGround(): void {
    this.game.emit({ to: 'all', msg: { t: 'ground', ground: this.ground() } });
  }

  drop(advId: number, itemId: unknown): Result {
    const a = this.game.adv(advId);
    const err = this.canTrade(a);
    if (err) return { ok: false, error: err };
    const A = a as Adv;
    if (typeof itemId !== 'number' || !Number.isInteger(itemId)) return { ok: false, error: 'invalid_item' };
    const item = A.char?.items.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: 'not_your_item' };
    if (item.slot !== null) return { ok: false, error: 'equipped' };
    if (isQuestItem(item.base)) return { ok: false, error: 'quest_item' };
    if (this.offered(A.id).has(item.id)) return { ok: false, error: 'in_trade' };
    const db = this.game.ctx.db;
    tx(db, () => {
      const r = db.prepare("UPDATE items SET holder = 'ground', holder_id = 0, slot = NULL WHERE id = ? AND holder = 'adventurer' AND holder_id = ?").run(item.id, A.id);
      if (Number(r.changes) !== 1) throw new Error('gone');
      db.prepare('INSERT INTO ground (item_id, plane, x, y, dropped_by, dropped_at) VALUES (?, ?, ?, ?, ?, ?)').run(item.id, A.plane, A.x, A.y, A.id, this.game.ctx.clock().toISOString());
    });
    this.reloadItems(A);
    this.tellGround();
    this.game.sendSheet(A);
    return { ok: true };
  }

  /** Anyone standing on or next to a dropped item can take it. */
  pickup(advId: number, itemId: unknown): Result {
    const a = this.game.adv(advId);
    const err = this.canTrade(a);
    if (err) return { ok: false, error: err };
    const A = a as Adv;
    if (typeof itemId !== 'number' || !Number.isInteger(itemId)) return { ok: false, error: 'invalid_item' };
    const db = this.game.ctx.db;
    const g = db.prepare('SELECT item_id, plane, x, y FROM ground WHERE item_id = ?').get(itemId) as { item_id: number; plane: string; x: number; y: number } | undefined;
    if (!g) return { ok: false, error: 'nothing_there' };
    if (g.plane !== A.plane || chebyshev(g.x, g.y, A.x, A.y) > 1) return { ok: false, error: 'too_far' };
    const banked = this.game.settlementAt(A) !== null;
    try {
      tx(db, () => {
        const r = db.prepare("UPDATE items SET holder = 'adventurer', holder_id = ?, banked = ? WHERE id = ? AND holder = 'ground'").run(A.id, banked ? 1 : 0, itemId);
        if (Number(r.changes) !== 1) throw new Error('gone');
        db.prepare('DELETE FROM ground WHERE item_id = ?').run(itemId);
      });
    } catch {
      return { ok: false, error: 'nothing_there' };
    }
    this.reloadItems(A);
    this.tellGround();
    this.game.sendSheet(A);
    return { ok: true };
  }
}
