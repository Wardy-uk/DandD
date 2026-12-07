// Phase 4a: factions and each adventurer's standing on the live server.
// A region's factions are made from the pure rules (src/rules/factions.ts) the
// first time anyone needs them (entering the region, the same trigger as its
// naming, or a price asked at one of its holdings), and stored: holdings and
// relations are plain rows that phase 4b's world tick can change. Standing
// moves only on engine events (and the DM's talk path, after a passed check,
// once a day); gains are capped per faction per day.
import { flavourBand } from '../ai/bands.ts';
import { dayKey } from '../ai/budget.ts';
import {
  FACTION_DEFS,
  HUNTED_AT,
  REFUSE_AT,
  STANDING_TALK_PER_DAY,
  TRUSTED_AT,
  applyStanding,
  clampStanding,
  combinedPricePct,
  knockOn,
  regionFactions,
  standingTier,
} from '../rules/factions.ts';
import type { FactionKind, Stance } from '../rules/factions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { tx } from './db.ts';
import type { Adv, Game } from './game.ts';

export interface Faction {
  id: string;
  rx: number;
  ry: number;
  kind: FactionKind;
  name: string;
  namedBy: 'template' | 'dm';
  seat: string | null;
  aims: string[];
}

export interface StandingView {
  factionId: string;
  name: string;
  kind: string;
  label: string;
  value: number;
  tier: string;
}

interface Row {
  id: string;
  rx: number;
  ry: number;
  kind: string;
  name: string;
  named_by: 'template' | 'dm';
  seat: string | null;
  aims: string;
}

function fromRow(r: Row): Faction {
  let aims: string[] = [];
  try {
    aims = JSON.parse(r.aims) as string[];
  } catch {
    aims = [];
  }
  return { id: r.id, rx: r.rx, ry: r.ry, kind: r.kind as FactionKind, name: r.name, namedBy: r.named_by, seat: r.seat, aims };
}

export class Factions {
  private game: Game;
  /** Regions whose factions are known to be made (a cache of region_factions). */
  private made = new Set<string>();

  constructor(game: Game) {
    this.game = game;
    for (const r of game.ctx.db.prepare('SELECT rx, ry FROM region_factions').all() as Array<{ rx: number; ry: number }>) this.made.add(`${r.rx},${r.ry}`);
  }

  private nowIso(): string {
    return this.game.ctx.clock().toISOString();
  }

  /** Makes a region's factions once (a region not in the regions table yet is left for later). */
  ensure(rx: number, ry: number): void {
    const key = `${rx},${ry}`;
    if (this.made.has(key)) return;
    const db = this.game.ctx.db;
    if (!db.prepare('SELECT 1 FROM regions WHERE rx = ? AND ry = ?').get(rx, ry)) return;
    const places = db.prepare('SELECT id, kind, name FROM places WHERE rx = ? AND ry = ? ORDER BY id').all(rx, ry) as Array<{ id: string; kind: string; name: string }>;
    const plan = regionFactions(this.game.seed, rx, ry, flavourBand(rx, ry), places);
    const nowIso = this.nowIso();
    tx(db, () => {
      if (db.prepare('SELECT 1 FROM region_factions WHERE rx = ? AND ry = ?').get(rx, ry)) return;
      const insF = db.prepare("INSERT INTO factions (id, rx, ry, slot, kind, name, named_by, seat, aims, created_at) VALUES (?, ?, ?, ?, ?, ?, 'template', ?, ?, ?)");
      const insH = db.prepare('INSERT OR IGNORE INTO faction_holdings (place_id, faction_id, since) VALUES (?, ?, ?)');
      for (const f of plan.factions) {
        insF.run(f.id, rx, ry, f.slot, f.kind, f.name, f.seat, JSON.stringify(f.aims), nowIso);
        for (const h of f.holdings) insH.run(h, f.id, nowIso);
      }
      const insR = db.prepare('INSERT INTO faction_relations (a, b, stance, updated_at) VALUES (?, ?, ?, ?)');
      for (const r of plan.relations) insR.run(r.a, r.b, r.stance, nowIso);
      db.prepare('INSERT INTO region_factions (rx, ry, made_at) VALUES (?, ?, ?)').run(rx, ry, nowIso);
    });
    this.made.add(key);
  }

  get(id: string): Faction | null {
    const r = this.game.ctx.db.prepare('SELECT * FROM factions WHERE id = ?').get(id) as Row | undefined;
    return r ? fromRow(r) : null;
  }

  inRegion(rx: number, ry: number): Faction[] {
    this.ensure(rx, ry);
    return (this.game.ctx.db.prepare('SELECT * FROM factions WHERE rx = ? AND ry = ? ORDER BY slot').all(rx, ry) as unknown as Row[]).map(fromRow);
  }

  holdings(factionId: string): string[] {
    return (this.game.ctx.db.prepare('SELECT place_id FROM faction_holdings WHERE faction_id = ? ORDER BY place_id').all(factionId) as Array<{ place_id: string }>).map((r) => r.place_id);
  }

  /** The faction holding a place (its region's factions made first), or null. */
  ownerOf(placeId: string): Faction | null {
    const db = this.game.ctx.db;
    const p = db.prepare('SELECT rx, ry FROM places WHERE id = ?').get(placeId) as { rx: number; ry: number } | undefined;
    if (!p) return null;
    this.ensure(p.rx, p.ry);
    const r = db.prepare('SELECT f.* FROM faction_holdings h JOIN factions f ON f.id = h.faction_id WHERE h.place_id = ?').get(placeId) as Row | undefined;
    return r ? fromRow(r) : null;
  }

  relations(factionId: string): Array<{ other: string; stance: Stance }> {
    const rows = this.game.ctx.db.prepare('SELECT a, b, stance FROM faction_relations WHERE a = ? OR b = ?').all(factionId, factionId) as Array<{ a: string; b: string; stance: Stance }>;
    return rows.map((r) => ({ other: r.a === factionId ? r.b : r.a, stance: r.stance }));
  }

  /** An adventurer's standing with a faction: 0 if they have never met. */
  standing(advId: number, factionId: string): number {
    const r = this.game.ctx.db.prepare('SELECT value FROM standing WHERE adventurer_id = ? AND faction_id = ?').get(advId, factionId) as { value: number } | undefined;
    return r ? Number(r.value) : 0;
  }

  /** The standing that applies at a place (its holder's), or null when nobody holds it. */
  standingAt(advId: number, placeId: string): { faction: Faction; value: number } | null {
    const f = this.ownerOf(placeId);
    return f ? { faction: f, value: this.standing(advId, f.id) } : null;
  }

  /** Meeting a faction (being in one of its holdings) puts it on the sheet at 0. */
  meet(advId: number, factionId: string): void {
    const nowIso = this.nowIso();
    this.game.ctx.db.prepare('INSERT OR IGNORE INTO standing (adventurer_id, faction_id, value, met_at, updated_at) VALUES (?, ?, 0, ?, ?)').run(advId, factionId, nowIso, nowIso);
  }

  /** Percent off (negative: on) at a place's services: a talked-down discount and the holder's standing, capped. */
  pricePct(advId: number, placeId: string, talkPct: number): number {
    const s = this.standingAt(advId, placeId);
    return combinedPricePct(talkPct, s ? s.value : null);
  }

  /** Why a place's people refuse this adventurer (hostile or worse with its holder), or null. */
  refusal(advId: number, placeId: string): string | null {
    const s = this.standingAt(advId, placeId);
    if (!s || s.value > REFUSE_AT) return null;
    return `${s.faction.name} hold this place, and you are ${standingTier(s.value)} to them. Nobody here will deal with you.`;
  }

  hunted(advId: number, placeId: string): Faction | null {
    const s = this.standingAt(advId, placeId);
    return s && s.value <= HUNTED_AT ? s.faction : null;
  }

  private gainedToday(advId: number, factionId: string, day: string): number {
    const r = this.game.ctx.db.prepare('SELECT COALESCE(SUM(delta), 0) AS g FROM standing_log WHERE adventurer_id = ? AND faction_id = ? AND day = ? AND delta > 0').get(advId, factionId, day) as { g: number };
    return Number(r.g);
  }

  /**
   * Moves a standing on an engine event. Gains are capped per day; the change
   * ripples a little to the faction's allies and enemies (knockOn) unless this
   * is itself a knock-on. Crossing into hostile or trusted can spin an arc
   * offer. Returns the change actually applied.
   */
  change(a: Adv, factionId: string, delta: number, source: string, why: string, ripple = true): number {
    const f = this.get(factionId);
    if (!f || delta === 0 || !a.char) return 0;
    const now = this.game.ctx.clock();
    const day = dayKey(now);
    const before = this.standing(a.id, factionId);
    const { value, applied } = applyStanding(before, delta, this.gainedToday(a.id, factionId, day));
    const nowIso = now.toISOString();
    tx(this.game.ctx.db, () => {
      this.game.ctx.db
        .prepare('INSERT INTO standing (adventurer_id, faction_id, value, met_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(adventurer_id, faction_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(a.id, factionId, value, nowIso, nowIso);
      this.game.ctx.db.prepare('INSERT INTO standing_log (adventurer_id, faction_id, delta, source, day, ts) VALUES (?, ?, ?, ?, ?, ?)').run(a.id, factionId, applied, source, day, nowIso);
    });
    if (applied !== 0) {
      const seat = f.seat ? this.game.placeInfo(f.seat) : null;
      this.game.chronicle.write('standing', seat?.x ?? a.x, seat?.y ?? a.y, null, `${a.name} is now ${standingTier(value)} to ${f.name} (${why}).`, [
        { kind: 'adv', ref: String(a.id) },
        { kind: 'faction', ref: f.id },
      ]);
      this.game.notice(a.playerId, `${f.name}: you are now ${standingTier(value)} to them.`);
      if (before > REFUSE_AT && value <= REFUSE_AT) this.game.arcs.offerDeed(a, { k: 'hostile', factionId });
      if (before < TRUSTED_AT && value >= TRUSTED_AT) this.game.arcs.offerDeed(a, { k: 'trusted', factionId });
      this.game.sendSheet(a);
    }
    // Only what was applied ripples (a gain capped to nothing ripples nothing).
    if (ripple && applied !== 0) for (const k of knockOn(applied, this.relations(factionId))) this.change(a, k.faction, k.delta, 'knock-on', `for their dealings with ${f.name}`, false);
    return applied;
  }

  /**
   * The DM's talk path: one step up or down with the faction that holds the
   * place of an NPC who is present, after a passed check this turn (checked
   * by the caller), at most once per faction per day.
   */
  talkNudge(a: Adv, factionId: string, dir: 1 | -1): { ok: true; value: number } | { ok: false; why: string } {
    const day = dayKey(this.game.ctx.clock());
    const n = Number((this.game.ctx.db.prepare("SELECT COUNT(*) AS n FROM standing_log WHERE adventurer_id = ? AND faction_id = ? AND day = ? AND source = 'talk'").get(a.id, factionId, day) as { n: number }).n);
    if (n >= STANDING_TALK_PER_DAY) return { ok: false, why: 'Talk has already moved them today.' };
    this.change(a, factionId, dir, 'talk', dir > 0 ? 'a good word' : 'a bad word', false);
    return { ok: true, value: this.standing(a.id, factionId) };
  }

  /** Every faction this adventurer has met, for the sheet. */
  standingsOf(advId: number): StandingView[] {
    const rows = this.game.ctx.db
      .prepare('SELECT s.faction_id, s.value, f.name, f.kind FROM standing s JOIN factions f ON f.id = s.faction_id WHERE s.adventurer_id = ? ORDER BY s.updated_at DESC')
      .all(advId) as Array<{ faction_id: string; value: number; name: string; kind: string }>;
    return rows.map((r) => ({ factionId: r.faction_id, name: r.name, kind: r.kind, label: FACTION_DEFS[r.kind as FactionKind]?.label ?? r.kind, value: clampStanding(Number(r.value)), tier: standingTier(Number(r.value)) }));
  }

  /**
   * A faction gains (or, with null, loses) a place. Plain data for phase 4b's
   * tick too. Weighty news when a known place changes hands.
   */
  setHolding(placeId: string, factionId: string | null, why: string): void {
    const db = this.game.ctx.db;
    const p = this.game.placeInfo(placeId);
    if (!p) return;
    const before = this.ownerOf(placeId);
    if ((before?.id ?? null) === factionId) return;
    // Phase 4b: a change the nightly tick makes is in its snapshot (the holding, and the loser's seat).
    const rec = this.game.worldTick?.recorder;
    if (rec) {
      const rx = regionOfTile(p.x);
      const ry = regionOfTile(p.y);
      rec.touch(rx, ry, 'faction_holdings', { place_id: placeId });
      if (before) rec.touch(rx, ry, 'factions', { id: before.id });
    }
    if (factionId === null) db.prepare('DELETE FROM faction_holdings WHERE place_id = ?').run(placeId);
    else db.prepare('INSERT INTO faction_holdings (place_id, faction_id, since) VALUES (?, ?, ?) ON CONFLICT(place_id) DO UPDATE SET faction_id = excluded.faction_id, since = excluded.since').run(placeId, factionId, this.nowIso());
    const after = factionId ? this.get(factionId) : null;
    // A seat lost moves to another holding (or none).
    if (before && before.seat === placeId) {
      const next = this.holdings(before.id)[0] ?? null;
      db.prepare('UPDATE factions SET seat = ? WHERE id = ?').run(next, before.id);
    }
    const text = after ? `${after.name} took {place:${placeId}}${before ? ` from ${before.name}` : ''} (${why}).` : `${before?.name ?? 'Its holders'} lost {place:${placeId}} (${why}).`;
    this.game.chronicle.write('holding', p.x, p.y, placeId, text, [...(before ? [{ kind: 'faction' as const, ref: before.id }] : []), ...(after ? [{ kind: 'faction' as const, ref: after.id }] : [])]);
  }

  /**
   * What any client may see: factions of regions made so far, with the
   * holdings and seat only where the place has been found (an undiscovered
   * place is never named or located to a client).
   */
  publicView(): Array<{ id: string; name: string; kind: string; label: string; rx: number; ry: number; seat: string | null; holdings: string[] }> {
    const db = this.game.ctx.db;
    const found = new Set((db.prepare('SELECT id FROM places WHERE discovered_at IS NOT NULL').all() as Array<{ id: string }>).map((r) => r.id));
    const held = new Map<string, string[]>();
    for (const h of db.prepare('SELECT place_id, faction_id FROM faction_holdings ORDER BY place_id').all() as Array<{ place_id: string; faction_id: string }>) {
      if (found.has(h.place_id)) held.set(h.faction_id, [...(held.get(h.faction_id) ?? []), h.place_id]);
    }
    return (db.prepare('SELECT * FROM factions ORDER BY rx, ry, slot').all() as unknown as Row[]).map((r) => {
      const f = fromRow(r);
      return { id: f.id, name: f.name, kind: f.kind, label: FACTION_DEFS[f.kind]?.label ?? f.kind, rx: f.rx, ry: f.ry, seat: f.seat && found.has(f.seat) ? f.seat : null, holdings: held.get(f.id) ?? [] };
    });
  }

  /** For the admin (NEURO's World tab later): every faction with its holdings and relations. Read only. */
  admin(): Array<Record<string, unknown>> {
    const db = this.game.ctx.db;
    const rels = db.prepare('SELECT a, b, stance FROM faction_relations').all() as Array<{ a: string; b: string; stance: string }>;
    return (db.prepare('SELECT * FROM factions ORDER BY rx, ry, slot').all() as unknown as Row[]).map((r) => {
      const f = fromRow(r);
      return {
        id: f.id,
        name: f.name,
        namedBy: f.namedBy,
        kind: f.kind,
        rx: f.rx,
        ry: f.ry,
        seat: f.seat,
        seatName: f.seat ? (this.game.placeInfo(f.seat)?.name ?? null) : null,
        aims: f.aims,
        holdings: this.holdings(f.id).map((id) => ({ placeId: id, name: this.game.placeInfo(id)?.name ?? null, kind: this.game.placeInfo(id)?.kind ?? null })),
        relations: rels.filter((x) => x.a === f.id || x.b === f.id).map((x) => ({ with: x.a === f.id ? x.b : x.a, stance: x.stance })),
      };
    });
  }

  /** The naming pass renames a region's factions (valid names only; the rest keep their template names). */
  rename(names: ReadonlyArray<{ id: string; name: string }>): void {
    const up = this.game.ctx.db.prepare("UPDATE factions SET name = ?, named_by = 'dm' WHERE id = ?");
    for (const n of names) up.run(n.name, n.id);
  }
}
