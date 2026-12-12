// Phase 3b: a slice of the living world on the live server, evaluated lazily
// from the injected clock (no nightly tick, no snapshots: phase 4):
//  - world events (the source of the news): deeds, deaths, bands, raids;
//  - monster bands that form in a region, march on a hamlet over real days
//    and raid it unless someone breaks them first;
//  - raided hamlets: scarred (dead folk, burnt, services shut), then rebuilt;
//  - today's news and rumours for each settlement and hamlet, reworded by the
//    fast model through the naming queue when the budget allows.
// Bounded: at most MAX_BANDS_PER_REGION active bands a region and MAX_BANDS in
// all; bands are only formed for regions near an online adventurer.
import { NEWS_KINDS } from '../rules/chronicle.ts';
import { STANDING_EVENTS } from '../rules/factions.ts';
import type { Tag } from '../rules/chronicle.ts';
import { makeRng } from '../rules/dice.ts';
import type { FightState } from '../rules/fight.ts';
import { dayOf } from '../rules/jobs.ts';
import type { Job } from '../rules/jobs.ts';
import { SPECIES, groupsByKind, roamerFoes } from '../rules/life.ts';
import type { EntityKind } from '../rules/life.ts';
import { DAY_MS, bandFormsAt, bandFormsOn, bandName, bandPosition, buildNewsItems, newsLine, raidDead, travelMs } from '../rules/living.ts';
import { MONSTERS, bandFor } from '../rules/monsters.ts';
import type { FoeSpec } from '../rules/monsters.ts';
import {
  BAND_BOARD_RANGE,
  BAND_CATCHUP_DAYS,
  JOB_DANGER_STEP,
  JOB_GOLD,
  JOB_XP,
  MAX_BANDS,
  MAX_BANDS_PER_REGION,
  NEWS_DAYS,
  RAID_RECOVER_MS,
  REVENGE_MS,
} from '../rules/tuning.ts';
import { regionDanger, regionTheme } from '../world/regions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { tx } from './db.ts';
import type { Game } from './game.ts';
import { npcLabel, strHash } from './npcs.ts';

/** How often the living world is looked at from the game tick. */
export const LIVING_EVERY_MS = 5000;

export interface BandRow {
  id: number;
  rx: number;
  ry: number;
  name: string;
  species: EntityKind;
  foes: FoeSpec[];
  danger: number;
  ox: number;
  oy: number;
  originPlace: string | null;
  targetPlace: string;
  tx: number;
  ty: number;
  formedAt: number;
  arriveAt: number;
  status: 'roaming' | 'raided' | 'killed';
}

export interface RaidRow {
  id: number;
  placeId: string;
  bandId: number | null;
  at: number;
  recoversAt: number;
  dead: number;
}

const KIND_LABEL: Record<string, string> = {
  settlement: 'a village', hamlet: 'a hamlet', dungeon: 'a hole in the ground that goes down a long way', ruin: 'old ruins', landmark: 'an old landmark',
  farmstead: 'a lonely farm', mill: 'a mill', camp: 'a camp', shrine: 'a wayside shrine', watchtower: 'a watchtower', cave: 'a cave', wreck: 'a wreck', gallows: 'a gallows', stones: 'a ring of standing stones',
};

function dirName(dx: number, dy: number): string {
  if (dx === 0 && dy === 0) return 'here';
  const names = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
  return names[(Math.round((Math.atan2(dy, dx) * 180) / Math.PI / 45) + 8) % 8];
}

export class Living {
  private game: Game;
  private bands = new Map<number, BandRow>();
  private lastUpdate = 0;
  /** What the clients were last told (bands and raided places), to send only changes. */
  private sentKey = '';

  constructor(game: Game) {
    this.game = game;
    this.reload();
    game.hooks.fightEnd.push((s, results) => this.onFightEnd(s, results));
  }

  /** Reads the roaming bands from the database (at boot, and after a tick is rolled back or the world resumes). */
  reload(): void {
    for (const b of this.bands.values()) this.game.life?.removeBand(b.id);
    this.bands.clear();
    for (const r of this.game.ctx.db.prepare("SELECT * FROM bands WHERE status = 'roaming'").all() as Array<Record<string, unknown>>) {
      const b = this.fromRow(r);
      if (b) this.bands.set(b.id, b);
    }
  }

  /**
   * The living world's clock (phase 4b): while it is paused, time stands
   * still for bands, raids and recovery at the moment it was paused.
   */
  private at(now: number): number {
    return this.game.worldTick?.livingNow(now) ?? now;
  }

  private now(): number {
    return this.at(this.game.ctx.clock().getTime());
  }

  private paused(): boolean {
    return this.game.worldTick?.paused ?? false;
  }

  private fromRow(r: Record<string, unknown>): BandRow | null {
    const target = this.game.placeInfo(String(r.target_place));
    if (!target) return null;
    let foes: FoeSpec[] = [];
    try {
      foes = JSON.parse(String(r.foes)) as FoeSpec[];
    } catch {
      foes = [];
    }
    return {
      id: Number(r.id),
      rx: Number(r.rx),
      ry: Number(r.ry),
      name: String(r.name),
      species: String(r.species) as EntityKind,
      foes: foes.filter((f) => MONSTERS[f.kind]),
      danger: Number(r.danger),
      ox: Number(r.ox),
      oy: Number(r.oy),
      originPlace: r.origin_place === null ? null : String(r.origin_place),
      targetPlace: target.id,
      tx: target.x,
      ty: target.y,
      formedAt: Date.parse(String(r.formed_at)),
      arriveAt: Date.parse(String(r.arrive_at)),
      status: String(r.status) as BandRow['status'],
    };
  }

  /**
   * How a place may be told to a client: its name once someone has found it,
   * otherwise only what it is and which way ("a hamlet to the south-east").
   * An undiscovered place is never named or located exactly.
   */
  placeWords(id: string | null, from: { x: number; y: number }): string {
    const p = id ? this.game.placeInfo(id) : null;
    if (!p) return 'somewhere';
    if (p.discovered) return p.name;
    const what = p.kind === 'hamlet' ? 'a hamlet' : (KIND_LABEL[p.kind] ?? 'a place');
    const d = Math.hypot(p.x - from.x, p.y - from.y);
    return d < 12 ? `${what} nearby` : `${what} to the ${dirName(p.x - from.x, p.y - from.y)}`;
  }

  /** Event text with {place:ID} tokens rendered for a reader standing at `from`. */
  render(text: string, from: { x: number; y: number }): string {
    return text.replace(/\{place:([^}]+)\}/g, (_, id: string) => this.placeWords(id, from));
  }

  // -------------------------------------------------------------------------
  // World events.

  /**
   * Records something that happened (the news, and from phase 4a the
   * chronicle: one store, see chronicle.ts). Engine text only. Never throws
   * into the caller.
   */
  record(kind: string, x: number, y: number, placeId: string | null, text: string, data: Record<string, unknown> = {}, at: number = this.now(), tags: readonly Tag[] = []): void {
    this.game.chronicle.write(kind, x, y, placeId, text, tags, data, at);
  }

  /**
   * Recent events near a region, newest first, told to a reader at `from`
   * (undiscovered places in words, never by name). Only the public kinds
   * (NEWS_KINDS): one adventurer's standing or talk never reaches the news.
   */
  eventsNear(rx: number, ry: number, now: number, from: { x: number; y: number } = { x: rx * 256, y: ry * 256 }): Array<{ ts: string; kind: string; text: string }> {
    const kinds = [...NEWS_KINDS];
    const rows = this.game.ctx.db
      .prepare(`SELECT ts, kind, text FROM world_events WHERE rx BETWEEN ? AND ? AND ry BETWEEN ? AND ? AND ts >= ? AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY ts DESC, id DESC LIMIT 20`)
      .all(rx - 1, rx + 1, ry - 1, ry + 1, new Date(now - NEWS_DAYS * DAY_MS).toISOString(), ...kinds) as Array<{ ts: string; kind: string; text: string }>;
    return rows.map((r) => ({ ...r, text: this.render(r.text, from) }));
  }

  // -------------------------------------------------------------------------
  // The lazy update.

  /** From the game tick: every LIVING_EVERY_MS, form bands near players and resolve raids that are due. */
  tick(realNow: number): void {
    if (realNow - this.lastUpdate < LIVING_EVERY_MS) return;
    this.lastUpdate = realNow;
    // Phase 4b: paused, nothing forms, raids or recovers, and arcs' clocks stand still.
    const now = this.at(realNow);
    if (this.paused()) {
      this.broadcast(now);
      this.game.chronicle.tick(realNow);
      return;
    }
    const regions = new Set<string>();
    for (const a of this.game.allAdvs()) {
      if (a.sockets === 0 || a.plane !== 'world') continue;
      const rx = regionOfTile(a.x);
      const ry = regionOfTile(a.y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) regions.add(`${rx + dx},${ry + dy}`);
    }
    for (const k of regions) {
      const [rx, ry] = k.split(',').map(Number);
      this.formBands(rx, ry, now);
    }
    this.resolveDue(now);
    this.broadcast(now);
    // Phase 4a: old light facts pruned; arcs' deadlines, holds and offers looked at.
    this.game.chronicle.tick(now);
    this.game.arcs.tick(now);
  }

  /**
   * Bands that formed in a region since it was last looked at (at most
   * BAND_CATCHUP_DAYS back; a region looked at for the first time starts from
   * today), each resolved in turn, so coming back after a few days finds what
   * happened while you were away.
   */
  formBands(rx: number, ry: number, now: number): void {
    if (this.paused()) return;
    const db = this.game.ctx.db;
    const today = dayOf(now);
    const row = db.prepare('SELECT band_day FROM region_life WHERE rx = ? AND ry = ?').get(rx, ry) as { band_day: number } | undefined;
    if (!row && !db.prepare('SELECT 1 FROM regions WHERE rx = ? AND ry = ?').get(rx, ry)) return; // not made yet
    const from = row ? Math.max(row.band_day + 1, today - BAND_CATCHUP_DAYS) : today;
    let done = row?.band_day ?? today - 1;
    for (let day = from; day <= today; day++) {
      const at = bandFormsAt(this.game.seed, rx, ry, day);
      if (at > now) break; // later today: look again then
      done = day;
      if (!bandFormsOn(this.game.seed, rx, ry, day)) continue;
      this.resolveDue(at);
      this.tryForm(rx, ry, day, at);
    }
    if (!row) db.prepare('INSERT INTO region_life (rx, ry, band_day) VALUES (?, ?, ?)').run(rx, ry, done);
    else if (done !== row.band_day) db.prepare('UPDATE region_life SET band_day = ? WHERE rx = ? AND ry = ?').run(done, rx, ry);
  }

  private tryForm(rx: number, ry: number, day: number, at: number): BandRow | null {
    const active = [...this.bands.values()].filter((b) => b.status === 'roaming');
    if (active.length >= MAX_BANDS || active.filter((b) => b.rx === rx && b.ry === ry).length >= MAX_BANDS_PER_REGION) return null;
    const db = this.game.ctx.db;
    const hamlets = db.prepare("SELECT id, name, x, y FROM places WHERE kind = 'hamlet' AND rx = ? AND ry = ? ORDER BY id").all(rx, ry) as Array<{ id: string; name: string; x: number; y: number }>;
    if (!hamlets.length) return null;
    const origins = db.prepare("SELECT id, name, x, y FROM places WHERE kind IN ('dungeon', 'ruin', 'cave') AND rx = ? AND ry = ? ORDER BY id").all(rx, ry) as Array<{ id: string; name: string; x: number; y: number }>;
    const h = strHash(`${this.game.seed}:band:${rx},${ry}:${day}`);
    const rng = makeRng(h);
    const danger = regionDanger(rx, ry);
    const kinds = [...groupsByKind(danger).keys()].filter((k) => SPECIES[k].temper === 'chase' || k === 'undead');
    const species: EntityKind = kinds.length ? kinds[h % kinds.length] : 'bandits';
    const origin = origins.length ? origins[(h >>> 7) % origins.length] : null;
    const ox = origin?.x ?? hamlets[0].x + 90;
    const oy = origin?.y ?? hamlets[0].y;
    // The nearest hamlet to where it gathers is its mark.
    const target = [...hamlets].sort((a, b) => Math.hypot(a.x - ox, a.y - oy) - Math.hypot(b.x - ox, b.y - oy))[0];
    const foes = [...roamerFoes(rng, species, danger), ...roamerFoes(rng, species, danger)];
    if (!foes.length) return null;
    const name = bandName(species, h);
    const arriveAt = at + travelMs(Math.hypot(target.x - ox, target.y - oy));
    const id = Number(
      db
        .prepare("INSERT INTO bands (rx, ry, name, species, foes, danger, ox, oy, origin_place, target_place, formed_at, arrive_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'roaming')")
        .run(rx, ry, name, species, JSON.stringify(foes), danger, ox, oy, origin?.id ?? null, target.id, new Date(at).toISOString(), new Date(arriveAt).toISOString()).lastInsertRowid,
    );
    const b: BandRow = { id, rx, ry, name, species, foes, danger, ox, oy, originPlace: origin?.id ?? null, targetPlace: target.id, tx: target.x, ty: target.y, formedAt: at, arriveAt, status: 'roaming' };
    this.bands.set(id, b);
    // Phase 4b: formed by the nightly tick, it is in its snapshot.
    const rec = this.game.worldTick?.recorder;
    if (rec) {
      rec.inserted(rx, ry, 'bands', { id });
      rec.line(rx, ry, 'band', `${cap(name)} (${SPECIES[species].label}) gathered${origin ? ` at ${origin.name}` : ''} and are marching on ${target.name}.`);
    }
    const where = origin ? `out of {place:${origin.id}}` : `${dirName(ox - target.x, oy - target.y)} of {place:${target.id}}`;
    this.record('band', ox, oy, target.id, `${cap(name)} (${SPECIES[species].label}) gathered ${where} and are heading for {place:${target.id}}.`, { band: id }, at);
    return b;
  }

  /** Every roaming band whose time is up raids its target (in the order they arrive). A band in a fight finishes it first. */
  resolveDue(realNow: number): void {
    if (this.paused()) return;
    const now = this.at(realNow);
    const busy = this.game.fights?.activeBandIds() ?? new Set<number>();
    const due = [...this.bands.values()].filter((b) => b.status === 'roaming' && b.arriveAt <= now && !busy.has(b.id)).sort((a, b) => a.arriveAt - b.arriveAt);
    for (const b of due) this.raid(b);
  }

  /** The band's status ('roaming', 'raided', 'killed'), or null if there is no such band. */
  bandStatus(id: number): string | null {
    const r = this.game.ctx.db.prepare('SELECT status FROM bands WHERE id = ?').get(id) as { status: string } | undefined;
    return r?.status ?? null;
  }

  /**
   * An unstopped band reaches its hamlet: some of the folk really die (the
   * key roles come back by the usual replacement rule), it burns and its
   * services shut until it is rebuilt, the survivors post revenge work and
   * tell where the band came from.
   */
  private raid(b: BandRow): void {
    const db = this.game.ctx.db;
    const npcs = this.game.npcs.ensure(b.targetPlace).filter((n) => n.alive && !n.missing);
    const pickRng = makeRng(strHash(`${this.game.seed}:raid:${b.id}`));
    const dead = raidDead(npcs.map((n) => n.id), () => pickRng.next());
    const target = this.game.placeInfo(b.targetPlace);
    // Lead text is stored: an unfound hamlet is never named in it.
    const placeName = target?.discovered ? target.name : 'a burnt hamlet';
    // Phase 4b: a raid the nightly tick resolves is in its snapshot. An arc that fails because of it cannot be undone.
    const rec = this.game.worldTick?.recorder;
    if (rec) {
      for (const id of dead) rec.touch(b.rx, b.ry, 'npcs', { id });
      rec.touch(b.rx, b.ry, 'bands', { id: b.id });
      const arcs = db.prepare("SELECT DISTINCT a.id FROM arcs a JOIN arc_beats t ON t.arc_id = a.id WHERE a.status = 'active' AND t.done_at IS NULL AND t.kind = 'defeat' AND json_extract(t.spec, '$.foe.bandId') = ?").all(b.id) as Array<{ id: number }>;
      for (const a of arcs) rec.touch(b.rx, b.ry, 'arcs', { id: Number(a.id) }, `arc ${a.id} failed when ${b.name} raided its mark; an arc's failure cannot be undone`);
    }
    let raidId = 0;
    let leadId = 0;
    tx(db, () => {
      for (const id of dead) db.prepare('UPDATE npcs SET alive = 0, died_at = ?, killed_by = NULL WHERE id = ? AND alive = 1').run(new Date(b.arriveAt).toISOString(), id);
      raidId = Number(db.prepare('INSERT INTO raids (place_id, band_id, at, recovers_at, dead) VALUES (?, ?, ?, ?, ?)').run(b.targetPlace, b.id, new Date(b.arriveAt).toISOString(), new Date(b.arriveAt + RAID_RECOVER_MS).toISOString(), dead.length).lastInsertRowid);
      db.prepare("UPDATE bands SET status = 'raided', resolved_at = ? WHERE id = ?").run(new Date(b.arriveAt).toISOString(), b.id);
      if (b.originPlace) {
        const origin = this.game.placeInfo(b.originPlace);
        if (origin) {
          leadId = Number(
            db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (?, ?, ?, ?, 'template', ?)").run(
              b.rx, b.ry, origin.id, `Survivors of ${placeName} swear ${b.name} came out of ${this.placeWords(origin.id, { x: b.tx, y: b.ty })}, and that more of them are still there.`, new Date(b.arriveAt).toISOString(),
            ).lastInsertRowid,
          );
        }
      }
    });
    if (rec) {
      rec.inserted(b.rx, b.ry, 'raids', { id: raidId });
      if (leadId) rec.inserted(b.rx, b.ry, 'leads', { id: leadId });
      rec.line(b.rx, b.ry, 'raid', `${cap(b.name)} raided ${target?.name ?? 'a hamlet'}: ${dead.length} dead.`);
    }
    b.status = 'raided';
    this.bands.delete(b.id);
    this.game.life?.removeBand(b.id);
    const names = npcs.filter((n) => dead.includes(n.id)).map((n) => `${n.name} the ${npcLabel(n)}`);
    const holder = this.game.factions.ownerOf(b.targetPlace);
    this.record('raid', b.tx, b.ty, b.targetPlace, `${cap(b.name)} raided {place:${b.targetPlace}}: ${dead.length} dead${names.length ? ` (${names.slice(0, 3).join(', ')})` : ''}, the houses burnt.`, { band: b.id, dead }, b.arriveAt, [
      ...dead.map((id) => ({ kind: 'npc' as const, ref: String(id) })),
      ...(holder ? [{ kind: 'faction' as const, ref: holder.id }] : []),
    ]);
    this.game.emit({ to: 'all', msg: { t: 'npcs', placeId: b.targetPlace, npcs: this.game.npcs.publicAt(b.targetPlace) } });
    // Phase 4a: an arc to defend this hamlet fails (it got there first).
    this.game.arcs.onBandGone(b.id, 'raided');
  }

  /** A band's fight was won: it is broken, and it is news. Clear jobs on it resolve (jobs.ts). */
  private onFightEnd(s: FightState, results: Array<{ advId: number; name: string }>): void {
    if (s.source.kind === 'dungeon' && s.status === 'won') {
      const placeId = s.plane.startsWith('d:') ? s.plane.slice(2) : null;
      const d = placeId ? this.game.dungeons.get(placeId) : null;
      const g = d?.groups.find((x) => x.id === (s.source as { group: string }).group);
      const place = placeId ? this.game.placeInfo(placeId) : null;
      if (g?.boss && place) this.record('boss', place.x, place.y, place.id, `${names(results)} killed the master of ${place.name}.`, {}, this.now(), results.map((r) => ({ kind: 'adv' as const, ref: String(r.advId) })));
      return;
    }
    if (s.source.kind !== 'roam' || s.source.bandId === null || s.status !== 'won') return;
    const b = this.bands.get(s.source.bandId);
    if (!b) return;
    const now = this.now();
    this.game.ctx.db.prepare("UPDATE bands SET status = 'killed', resolved_at = ?, killed_by = ? WHERE id = ? AND status = 'roaming'").run(new Date(now).toISOString(), results[0]?.advId ?? null, b.id);
    b.status = 'killed';
    this.bands.delete(b.id);
    this.game.life.removeBand(b.id);
    const target = this.game.placeInfo(b.targetPlace);
    const holder = this.game.factions.ownerOf(b.targetPlace);
    this.record('band_killed', s.cx, s.cy, b.targetPlace, `${names(results)} broke ${b.name} before they reached ${target ? `{place:${b.targetPlace}}` : 'their mark'}.`, { band: b.id }, now, [
      ...results.map((r) => ({ kind: 'adv' as const, ref: String(r.advId) })),
      ...(holder ? [{ kind: 'faction' as const, ref: holder.id }] : []),
    ]);
    this.broadcast(now, true);
    // Phase 4a: defending a faction's holding raises standing with it; arcs on this band move on; the nest it came from is a deed offer.
    const winners = s.combatants.filter((c) => c.side === 'hero' && c.status !== 'fled' && c.advId !== undefined).map((c) => this.game.adv(c.advId as number)).filter((x): x is NonNullable<typeof x> => x !== null);
    this.game.arcs.onBandGone(b.id, 'killed', winners.map((w) => w.id));
    for (const w of winners) {
      if (holder) this.game.factions.change(w, holder.id, STANDING_EVENTS.defended, 'defended', `broke ${b.name}`);
      this.game.arcs.offerDeed(w, { k: 'band_broken', bandId: b.id, targetPlaceId: b.targetPlace, originPlaceId: b.originPlace, species: b.species });
    }
  }

  // -------------------------------------------------------------------------
  // Reads.

  /** Roaming bands near a point, where they are now (for the roamers on the map). */
  bandsNear(x: number, y: number, r: number): Array<{ id: number; name: string; x: number; y: number; foes: FoeSpec[]; danger: number }> {
    const now = this.now();
    if (this.paused()) return [];
    const busy = this.game.fights.activeBandIds();
    const out = [];
    for (const b of this.bands.values()) {
      if (b.status !== 'roaming' || b.arriveAt <= now || busy.has(b.id)) continue;
      const [bx, by] = bandPosition({ ox: b.ox, oy: b.oy, tx: b.tx, ty: b.ty, formedAt: b.formedAt, arriveAt: b.arriveAt }, now);
      if (Math.hypot(bx - x, by - y) <= r) out.push({ id: b.id, name: b.name, x: bx, y: by, foes: b.foes, danger: b.danger });
    }
    return out;
  }

  activeBands(): BandRow[] {
    return [...this.bands.values()].filter((b) => b.status === 'roaming');
  }

  /** Raids whose hamlet is still burnt at `now` (newest last). */
  activeRaids(realNow: number = this.now()): RaidRow[] {
    const now = this.at(realNow);
    return (this.game.ctx.db.prepare('SELECT * FROM raids WHERE recovers_at > ? ORDER BY at').all(new Date(now).toISOString()) as Array<Record<string, unknown>>).map((r) => ({
      id: Number(r.id),
      placeId: String(r.place_id),
      bandId: r.band_id === null ? null : Number(r.band_id),
      at: Date.parse(String(r.at)),
      recoversAt: Date.parse(String(r.recovers_at)),
      dead: Number(r.dead),
    }));
  }

  /** Why a place's services are shut (burnt in a raid, or phase 5c: shut by a mystery's harm), or null. */
  shutReason(placeId: string, realNow: number = this.now()): string | null {
    const now = this.at(realNow);
    this.resolveDue(now);
    const r = this.game.ctx.db.prepare('SELECT at, recovers_at FROM raids WHERE place_id = ? AND recovers_at > ? ORDER BY recovers_at DESC LIMIT 1').get(placeId, new Date(now).toISOString()) as
      | { at: string; recovers_at: string }
      | undefined;
    if (!r) return this.game.mysteries.shutReason(placeId);
    const days = Math.max(1, Math.ceil((Date.parse(r.recovers_at) - now) / DAY_MS));
    return `Burnt out in a raid. Nobody is trading or posting work until they have rebuilt (about ${days} day${days === 1 ? '' : 's'}).`;
  }

  /** What every client is shown: bands people know of, and burnt hamlets. */
  publicView(realNow: number = this.now()): { bands: Array<Record<string, unknown>>; raided: Array<Record<string, unknown>> } {
    const now = this.at(realNow);
    const bands = [];
    for (const b of this.bands.values()) {
      if (b.status !== 'roaming' || b.arriveAt <= now) continue;
      const target = this.game.placeInfo(b.targetPlace);
      const [x, y] = bandPosition({ ox: b.ox, oy: b.oy, tx: b.tx, ty: b.ty, formedAt: b.formedAt, arriveAt: b.arriveAt }, now);
      // Known when someone has found its mark or the ground it is on. An unfound mark is told in words only.
      if (!target?.discovered && !this.game.isExplored(x, y)) continue;
      bands.push({
        id: b.id,
        name: b.name,
        label: SPECIES[b.species].label,
        x,
        y,
        targetId: target?.discovered ? b.targetPlace : null,
        targetName: target?.discovered ? target.name : null,
        toward: this.placeWords(b.targetPlace, { x, y }),
        arriveAt: new Date(b.arriveAt).toISOString(),
      });
    }
    // A burnt hamlet is drawn only once someone has found it.
    const raided = this.activeRaids(now)
      .map((r) => ({ r, p: this.game.placeInfo(r.placeId) }))
      .filter((x): x is { r: RaidRow; p: NonNullable<ReturnType<Game['placeInfo']>> } => x.p !== null && x.p.discovered)
      .map(({ r, p }) => ({ placeId: r.placeId, name: p.name, x: p.x, y: p.y, at: new Date(r.at).toISOString(), recoversAt: new Date(r.recoversAt).toISOString() }));
    return { bands, raided };
  }

  /** Tells every client about bands and burnt hamlets when that changed (positions drift slowly: rounded to 4 tiles). */
  broadcast(now: number, force = false): void {
    const view = this.publicView(now);
    const key = JSON.stringify({ b: view.bands.map((b) => [b.id, Math.round(Number(b.x) / 4), Math.round(Number(b.y) / 4)]), r: view.raided.map((r) => [r.placeId, r.recoversAt]) });
    if (!force && key === this.sentKey) return;
    this.sentKey = key;
    this.game.emit({ to: 'all', msg: { t: 'living', ...view } });
  }

  // -------------------------------------------------------------------------
  // Boards: the bounty on a band, and revenge work after a raid.

  /** Extra jobs for a board today: a band marching on a hamlet near here, and revenge for a raid near here. */
  boardJobs(settlement: { id: string; name: string; x: number; y: number }, day: number, realNow: number = this.now()): Job[] {
    const now = this.at(realNow);
    this.resolveDue(now);
    const out: Job[] = [];
    for (const b of this.activeBands()) {
      if (Math.hypot(b.tx - settlement.x, b.ty - settlement.y) > BAND_BOARD_RANGE) continue;
      const target = this.game.placeInfo(b.targetPlace);
      const m = 1 + JOB_DANGER_STEP * Math.max(0, b.danger - 1);
      out.push({
        id: `${settlement.id}:${day}:b${b.id}`,
        type: 'clear',
        board: settlement.id,
        boardName: settlement.name,
        day,
        title: `Break ${b.name}`,
        text: `${cap(b.name)} are marching on ${this.placeWords(b.targetPlace, settlement)}. Break them before they get there and the reeve pays.`,
        namedBy: 'template',
        danger: b.danger,
        target: { bandId: b.id, bandName: b.name, dungeonName: b.name, ...(target?.discovered ? { destName: target.name } : {}) },
        reward: { gold: Math.round(JOB_GOLD.clear * m), xp: Math.round(JOB_XP.clear * m), item: true },
      });
    }
    for (const r of this.activeRaids(now)) {
      if (now - r.at > REVENGE_MS) continue;
      const p = this.game.placeInfo(r.placeId);
      if (!p || Math.hypot(p.x - settlement.x, p.y - settlement.y) > BAND_BOARD_RANGE) continue;
      const band = r.bandId === null ? null : (this.game.ctx.db.prepare('SELECT name, foes, danger FROM bands WHERE id = ?').get(r.bandId) as { name: string; foes: string; danger: number } | undefined);
      let kind = 'thug';
      try {
        kind = (JSON.parse(band?.foes ?? '[]') as FoeSpec[]).find((f) => MONSTERS[f.kind] && !MONSTERS[f.kind].boss)?.kind ?? kind;
      } catch {
        kind = 'thug';
      }
      const danger = band?.danger ?? regionDanger(regionOfTile(p.x), regionOfTile(p.y));
      if (MONSTERS[kind].band > bandFor(danger) + 1) continue;
      const count = 4;
      const m = (1 + JOB_DANGER_STEP * Math.max(0, danger - 1)) * 1.5;
      const plural = MONSTERS[kind].name.toLowerCase().replace(/wolf$/, 'wolve') + 's';
      out.push({
        id: `${settlement.id}:${day}:r${r.id}`,
        type: 'bounty',
        board: settlement.id,
        boardName: settlement.name,
        day,
        title: p.discovered ? `Avenge ${p.name}` : 'Avenge the burnt hamlet',
        text: `The survivors of ${this.placeWords(p.id, settlement)} want blood for their dead: kill ${count} ${plural} in these parts.`,
        namedBy: 'template',
        danger,
        target: { kind, count, rx: regionOfTile(p.x), ry: regionOfTile(p.y), raidId: r.id },
        reward: { gold: Math.round(JOB_GOLD.bounty * m), xp: Math.round(JOB_XP.bounty * m), item: true },
      });
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // News.

  /** Today's news and rumours at a settlement or hamlet (templates; see naming.ts for the AI rewording). */
  newsAt(placeId: string, realNow: number = this.now()): { day: number; lines: string[]; stable: string[]; source: string } | null {
    const now = this.at(realNow);
    const p = this.game.placeInfo(placeId);
    if (!p) return null;
    this.resolveDue(now);
    const rx = regionOfTile(p.x);
    const ry = regionOfTile(p.y);
    const day = dayOf(now);
    const bands = this.activeBands()
      .filter((b) => Math.hypot(b.tx - p.x, b.ty - p.y) <= BAND_BOARD_RANGE || b.targetPlace === p.id)
      .map((b) => {
        const [bx, by] = bandPosition({ ox: b.ox, oy: b.oy, tx: b.tx, ty: b.ty, formedAt: b.formedAt, arriveAt: b.arriveAt }, now);
        return { name: b.name, targetName: this.placeWords(b.targetPlace, p), here: b.targetPlace === p.id, arriveAt: b.arriveAt, distance: Math.hypot(bx - p.x, by - p.y), dir: dirName(bx - p.x, by - p.y) };
      });
    const raids = (this.game.ctx.db.prepare('SELECT place_id, at, recovers_at FROM raids WHERE at >= ? ORDER BY at DESC LIMIT 4').all(new Date(now - RAID_RECOVER_MS - 3 * DAY_MS).toISOString()) as Array<{ place_id: string; at: string; recovers_at: string }>)
      .map((r) => ({ p: this.game.placeInfo(r.place_id), at: Date.parse(r.at), recoversAt: Date.parse(r.recovers_at) }))
      .filter((r) => r.p && Math.abs(regionOfTile(r.p.x) - rx) <= 1 && Math.abs(regionOfTile(r.p.y) - ry) <= 1)
      .map((r) => ({ placeName: this.placeWords((r.p as { id: string }).id, p), at: r.at, recoversAt: r.recoversAt }));
    const events = this.eventsNear(rx, ry, now, p).filter((e) => e.kind !== 'band' || !bands.length);
    const people = this.game.npcs.ensure(placeId).filter((n) => n.alive && !n.missing).map((n) => `${n.name.split(' ')[0]} the ${npcLabel(n)}`);
    const unfoundRow = this.game.ctx.db.prepare('SELECT kind, x, y FROM places WHERE rx = ? AND ry = ? AND discovered_at IS NULL ORDER BY (x - ?) * (x - ?) + (y - ?) * (y - ?) LIMIT 1').get(rx, ry, p.x, p.x, p.y, p.y) as
      | { kind: string; x: number; y: number }
      | undefined;
    const items = buildNewsItems({
      seed: this.game.seed,
      placeId,
      placeName: p.name,
      day,
      now,
      events,
      bands,
      raids,
      people,
      unfound: unfoundRow ? { kindLabel: KIND_LABEL[unfoundRow.kind] ?? 'something', dir: dirName(unfoundRow.x - p.x, unfoundRow.y - p.y), distance: Math.hypot(unfoundRow.x - p.x, unfoundRow.y - p.y) } : null,
      theme: regionTheme(this.game.seed, rx, ry),
      // Phase 4a: faction-aware news (the holder and its aims; else a feud at war in the region).
      ...(() => {
        const holder = this.game.factions.ownerOf(placeId);
        if (holder) return { holder: { name: holder.name, aims: holder.aims } };
        const fs = this.game.factions.inRegion(rx, ry);
        for (const f of fs) {
          const war = this.game.factions.relations(f.id).find((r) => r.stance === 'war');
          const other = war ? fs.find((x) => x.id === war.other) : null;
          if (other) return { feud: { a: f.name, b: other.name } };
        }
        return {};
      })(),
    });
    // Only the stable text is reworded (and keys the cache); relative times are added as it is read.
    const stable = items.map((i) => i.text);
    const reworded = this.game.naming.newsOverlay(placeId, day, stable);
    return { day, lines: items.map((i, k) => newsLine(i, reworded?.[k] ?? i.text)), stable, source: reworded ? 'dm' : 'template' };
  }

  /** For the admin (NEURO later): bands with their target and ETA, burnt hamlets. */
  admin(realNow: number = this.now()): Record<string, unknown> {
    const now = this.at(realNow);
    this.resolveDue(now);
    const bands = this.activeBands().map((b) => {
      const [x, y] = bandPosition({ ox: b.ox, oy: b.oy, tx: b.tx, ty: b.ty, formedAt: b.formedAt, arriveAt: b.arriveAt }, now);
      const target = this.game.placeInfo(b.targetPlace);
      return { id: b.id, name: b.name, species: b.species, fighters: b.foes.length, danger: b.danger, rx: b.rx, ry: b.ry, x, y, targetId: b.targetPlace, targetName: target?.name ?? null, formedAt: new Date(b.formedAt).toISOString(), etaAt: new Date(b.arriveAt).toISOString() };
    });
    const raided = this.activeRaids(now).map((r) => ({ placeId: r.placeId, name: this.game.placeInfo(r.placeId)?.name ?? null, at: new Date(r.at).toISOString(), recoversAt: new Date(r.recoversAt).toISOString(), dead: r.dead }));
    const totals = this.game.ctx.db.prepare("SELECT status, COUNT(*) AS n FROM bands GROUP BY status").all() as Array<{ status: string; n: number }>;
    return { bands, raided, bandTotals: Object.fromEntries(totals.map((t) => [t.status, Number(t.n)])) };
  }
}

function names(results: ReadonlyArray<{ name: string }>): string {
  const n = results.map((r) => r.name);
  if (n.length <= 1) return n[0] ?? 'Someone';
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
