// Phase 4b: the nightly world tick (spec 6.4), pause and resume, and the
// admin's view of it.
//
// Once a night at 04:00 UK time (and on demand from the admin) the world
// moves on in every ACTIVE region: one an adventurer was within one region of
// in the last 7 days. Two halves:
//  - Rules (cost nothing, always run, even at the monthly cap): 3b's own band
//    logic (Living.formBands, the same code the lazy world uses near online
//    players, so there is no second living-world system), then small rules:
//    roads and prices drift with raids and broken bands, holdings change
//    hands after a raid (and the ruler retakes them), relations drift from
//    the chronicle, and abandoned arcs' outcomes are applied to the world.
//  - Story: 1 to 3 moves a region for up to STORY_REGIONS_MAX regions, picked
//    by the planner tier ONLY from a candidate list of legal moves built from
//    real ids (4a's arc-plan pattern): anything else is refused, one retry,
//    then the rules pick zero or one. Each move is validated again when it is
//    applied, written to the chronicle in engine words (the AI's sentence is
//    kept in the fact's data, never in its text) and so reaches the news.
// Every row a tick changes is in its snapshot (snapshot.ts), per region, so
// one (tick, region) can be rolled back. Ticks never overlap; paused, none run.
import { textOf } from '../ai/ai.ts';
import { bandBrief } from '../ai/bands.ts';
import { round4 } from '../ai/budget.ts';
import { WORLD_SYSTEM } from '../ai/prompts.ts';
import { cleanProse, parseJson } from '../ai/validate.ts';
import { PRIVATE_KINDS } from '../rules/chronicle.ts';
import type { Tag } from '../rules/chronicle.ts';
import { FACTION_DEFS } from '../rules/factions.ts';
import type { Stance } from '../rules/factions.ts';
import { dayOf } from '../rules/jobs.ts';
import { bandFormsAt } from '../rules/living.ts';
import {
  ACTIVE_DAYS,
  DAY_MS,
  CANDIDATES_MAX,
  MOVES_SCHEMA,
  ROAD_MAX,
  ROAD_MIN,
  STORY_MOVES_MAX,
  STORY_REGIONS_LEAN,
  STORY_REGIONS_MAX,
  activeRegions,
  moveTarget,
  nextTickAt,
  owedAtBoot,
  priceDrift,
  relationDrift,
  retakeTonight,
  roadDrift,
  rulesPick,
  storyState,
  validateMoves,
} from '../rules/worldtick.ts';
import type { Move, StoryState } from '../rules/worldtick.ts';
import { regionDanger, regionTheme } from '../world/regions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { tx } from './db.ts';
import type { Game } from './game.ts';
import { quoteInput } from './dm.ts';
import { npcLabel, npcProtected, strHash } from './npcs.ts';
import { Snap, conflicts, pruneSnapshots, revert } from './snapshot.ts';
import type { Conflict } from './snapshot.ts';

const OUTLAWS = new Set(['bandits', 'cult']);
const LAIRS = new Set(['camp', 'ruin', 'cave']);
const DEATHS = ['of old wounds', 'of a fever', 'in a fall', 'in the river', 'in their sleep', 'of drink'];

export interface TickRegion {
  rx: number;
  ry: number;
  name: string | null;
  rulesChanges: number;
  storyMoves: number;
  rolledBackAt: string | null;
}

export interface TickSummary {
  id: number;
  trigger: 'schedule' | 'admin';
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  regions: TickRegion[];
  costGbp: number;
  error: string | null;
}

export type StartResult = { ok: true; summary: TickSummary } | { ok: false; error: 'paused' } | { ok: false; error: 'tick_running'; tickId: number };

export type RollbackResult =
  | { ok: true; reverted: number }
  | { ok: false; error: 'not_found' }
  | { ok: false; error: 'already_rolled_back' }
  | { ok: false; error: 'snapshot_pruned' }
  | { ok: false; error: 'tick_running'; tickId: number }
  | { ok: false; error: 'conflicts'; conflicts: Conflict[] };

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export class WorldTick {
  private game: Game;
  paused = false;
  pausedAt: number | null = null;
  private running: { tickId: number } | null = null;
  private nextAt: number;
  private owed: boolean;
  private snap: Snap | null = null;
  private work: Promise<void> = Promise.resolve();

  constructor(game: Game) {
    this.game = game;
    const db = game.ctx.db;
    const now = game.ctx.clock().getTime();
    const st = db.prepare('SELECT paused_at FROM living_state WHERE id = 1').get() as { paused_at: string | null } | undefined;
    if (st?.paused_at) {
      this.paused = true;
      this.pausedAt = Date.parse(st.paused_at);
    }
    // A tick a restart cut short is failed (its rows are in its snapshot as far as it got).
    db.prepare("UPDATE world_ticks SET status = 'failed', finished_at = ?, error = 'cut short by a restart' WHERE status = 'running'").run(iso(now));
    this.nextAt = nextTickAt(now);
    this.owed = owedAtBoot(this.lastStartedAt(), now);
  }

  /** The recorder while a tick is changing the world (null otherwise): the living world, factions and the chronicle write their changes into it. */
  get recorder(): Snap | null {
    return this.snap;
  }

  /** The living world's clock: stands still at the moment it was paused. */
  livingNow(now: number): number {
    return this.paused && this.pausedAt !== null ? Math.min(now, this.pausedAt) : now;
  }

  private now(): number {
    return this.game.ctx.clock().getTime();
  }

  private lastStartedAt(): number | null {
    const r = this.game.ctx.db.prepare('SELECT MAX(started_at) AS t FROM world_ticks').get() as { t: string | null };
    return r.t ? Date.parse(r.t) : null;
  }

  /** Waits for a tick's story half (tests). */
  idle(): Promise<void> {
    return this.work;
  }

  /** From the game tick: the nightly run at 04:00 UK time, and one owed at boot. */
  tick(now: number): void {
    if (this.owed) {
      this.owed = false;
      if (!this.paused) this.start('schedule');
    }
    if (now < this.nextAt) return;
    this.nextAt = nextTickAt(now);
    if (!this.paused && !this.running) this.start('schedule');
  }

  // -------------------------------------------------------------------------
  // Pause and resume.

  pause(): { ok: true } | { ok: false; error: 'already_paused' } {
    if (this.paused) return { ok: false, error: 'already_paused' };
    const now = this.now();
    this.game.ctx.db.prepare('INSERT INTO living_state (id, paused_at, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET paused_at = excluded.paused_at, updated_at = excluded.updated_at').run(iso(now), iso(now));
    this.paused = true;
    this.pausedAt = now;
    return { ok: true };
  }

  /**
   * The world runs again. What was already due before the pause happens now,
   * at its own time (bands that should have formed before it in regions
   * nobody looked at since, raids due before it). Every clock still running
   * then moves on by the time it stood still (bands' march, burnt hamlets'
   * rebuilding, arcs' deadlines, offers and hold steps), so nothing fires
   * the instant it resumes, and bands that would have formed while it was
   * paused never do.
   */
  resume(): { ok: true } | { ok: false; error: 'already_running' } {
    if (!this.paused || this.pausedAt === null) return { ok: false, error: 'already_running' };
    const db = this.game.ctx.db;
    const living = this.game.living;
    const now = this.now();
    const at = this.pausedAt;
    const d = Math.max(0, now - at);
    const shift = (col: string): string => `strftime('%Y-%m-%dT%H:%M:%fZ', ${col}, '+' || (? / 1000.0) || ' seconds')`;
    this.paused = false;
    try {
      for (const r of db.prepare('SELECT rx, ry FROM region_life WHERE band_day < ?').all(dayOf(at)) as Array<{ rx: number; ry: number }>) living.formBands(r.rx, r.ry, at);
      living.resolveDue(at);
      tx(db, () => {
        db.prepare(`UPDATE bands SET formed_at = ${shift('formed_at')}, arrive_at = ${shift('arrive_at')} WHERE status = 'roaming' AND arrive_at > ?`).run(d, d, iso(at));
        db.prepare(`UPDATE raids SET recovers_at = ${shift('recovers_at')} WHERE recovers_at > ?`).run(d, iso(at));
        db.prepare(`UPDATE arcs SET deadline_at = ${shift('deadline_at')} WHERE status IN ('offered', 'active') AND deadline_at > ?`).run(d, iso(at));
        db.prepare(`UPDATE arcs SET offer_expires_at = ${shift('offer_expires_at')} WHERE status = 'offered' AND offer_expires_at > ?`).run(d, iso(at));
        // A hold step's time (ms in its spec) moves on like a deadline.
        db.prepare(
          "UPDATE arc_beats SET spec = json_set(spec, '$.until', json_extract(spec, '$.until') + ?) WHERE kind = 'hold' AND done_at IS NULL AND json_extract(spec, '$.until') > ? AND arc_id IN (SELECT id FROM arcs WHERE status IN ('offered', 'active'))",
        ).run(d, at);
        // Bands due to form while it was paused never do: every region's day moves past them.
        const today = dayOf(now);
        const up = db.prepare('UPDATE region_life SET band_day = ? WHERE rx = ? AND ry = ?');
        for (const r of db.prepare('SELECT rx, ry, band_day FROM region_life').all() as Array<{ rx: number; ry: number; band_day: number }>) {
          let day = r.band_day;
          while (day < today && bandFormsAt(this.game.seed, r.rx, r.ry, day + 1) <= now) day++;
          if (day !== r.band_day) up.run(day, r.rx, r.ry);
        }
        db.prepare('UPDATE living_state SET paused_at = NULL, updated_at = ? WHERE id = 1').run(iso(now));
      });
    } catch (err) {
      this.paused = true;
      throw err;
    }
    this.pausedAt = null;
    living.reload();
    living.broadcast(now, true);
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // Which regions.

  /**
   * Regions an adventurer was within one region of in the last ACTIVE_DAYS
   * (their walked trail, and where each one is now), most recent first; only
   * regions that exist.
   */
  activeRegions(now: number = this.now()): Array<{ rx: number; ry: number; lastAt: number }> {
    const db = this.game.ctx.db;
    const since = iso(now - ACTIVE_DAYS * DAY_MS);
    // Region of a tile is floor((v + 128) / 256); the offset keeps SQLite's integer division a floor for negative tiles.
    const seen = (db
      .prepare('SELECT ((x + 128 + 256000) / 256) - 1000 AS rx, ((y + 128 + 256000) / 256) - 1000 AS ry, MAX(at) AS at FROM adventurer_trail WHERE at >= ? GROUP BY rx, ry')
      .all(since) as Array<{ rx: number; ry: number; at: string }>).map((r) => ({ rx: Number(r.rx), ry: Number(r.ry), at: Date.parse(r.at) }));
    for (const a of this.game.allAdvs()) {
      const at = a.sockets > 0 ? now : Date.parse(a.lastSeenAt);
      if (!(at >= now - ACTIVE_DAYS * DAY_MS)) continue;
      const p = this.game.worldPos(a);
      seen.push({ rx: regionOfTile(p.x), ry: regionOfTile(p.y), at });
    }
    const made = new Set((db.prepare('SELECT rx, ry FROM regions').all() as Array<{ rx: number; ry: number }>).map((r) => `${r.rx},${r.ry}`));
    return activeRegions(seen).filter((r) => made.has(`${r.rx},${r.ry}`));
  }

  private regionName(rx: number, ry: number): string | null {
    const r = this.game.ctx.db.prepare('SELECT name FROM regions WHERE rx = ? AND ry = ?').get(rx, ry) as { name: string } | undefined;
    return r?.name ?? null;
  }

  /** The story half's state now (spec 6.5). */
  storyState(): StoryState {
    const ai = this.game.ai;
    if (!ai.available()) return 'no_ai';
    const b = ai.budget();
    return storyState({ ai: true, band: b.band, spentTodayGbp: b.spentTodayGbp, allowanceGbp: b.allowanceGbp });
  }

  // -------------------------------------------------------------------------
  // A run.

  /**
   * Starts a tick: the rules half now (synchronously), the story half in the
   * background. Refused while paused or while another tick runs.
   */
  start(trigger: 'schedule' | 'admin'): StartResult {
    if (this.paused) return { ok: false, error: 'paused' };
    if (this.running) return { ok: false, error: 'tick_running', tickId: this.running.tickId };
    const db = this.game.ctx.db;
    const now = this.now();
    const story = this.storyState();
    const prev = this.lastStartedAt();
    const tickId = Number(db.prepare("INSERT INTO world_ticks (trigger, status, started_at, story) VALUES (?, 'running', ?, ?)").run(trigger, iso(now), story).lastInsertRowid);
    this.running = { tickId };
    const snap = new Snap(db, tickId, () => iso(this.now()));
    const since = Math.max(prev ?? now - DAY_MS, now - ACTIVE_DAYS * DAY_MS);
    const active = this.activeRegions(now);
    try {
      this.snap = snap;
      this.rulesHalf(snap, active, since, now);
      snap.seal();
      this.snap = null;
      this.writeRegions(snap);
      pruneSnapshots(db, now);
    } catch (err) {
      this.snap = null;
      try {
        snap.seal();
      } catch {
        // the tick is failed below either way
      }
      this.finish(snap, err);
      return { ok: true, summary: this.summary(tickId) as TickSummary };
    } finally {
      this.snap = null;
    }
    // Phase 5c: a region with no active mystery (a failed seed, or its last one resolved) may be seeded now, at most once a real day.
    try {
      this.game.mysteries.nightly(active);
    } catch (err) {
      console.error('[quest] mystery nightly seeding failed:', err instanceof Error ? err.message : err);
    }
    this.work = this.storyHalf(snap, active, story, now)
      .then(() => this.finish(snap, null))
      .catch((err: unknown) => this.finish(snap, err));
    return { ok: true, summary: this.summary(tickId) as TickSummary };
  }

  private writeRegions(snap: Snap): void {
    const up = this.game.ctx.db.prepare(
      'INSERT INTO tick_regions (tick_id, rx, ry, rules_changes, story_moves) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tick_id, rx, ry) DO UPDATE SET rules_changes = excluded.rules_changes, story_moves = excluded.story_moves',
    );
    for (const r of snap.regions.values()) up.run(snap.tickId, r.rx, r.ry, r.rules, r.story);
  }

  private finish(snap: Snap, err: unknown): void {
    try {
      this.record(snap, err);
    } catch (e) {
      console.error('[quest] world tick not recorded:', e instanceof Error ? e.message : e);
    } finally {
      // Whatever happened, the next tick may run.
      this.running = null;
    }
    this.game.living.broadcast(this.now(), true);
  }

  private record(snap: Snap, err0: unknown): void {
    const db = this.game.ctx.db;
    let err = err0;
    try {
      this.writeRegions(snap);
    } catch (e) {
      // The tick is still marked finished (failed), so it is never left running.
      err ??= e;
    }
    const t = db.prepare('SELECT started_at FROM world_ticks WHERE id = ?').get(snap.tickId) as { started_at: string };
    const now = iso(this.now());
    const cost = Number((db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS c FROM ai_ledger WHERE feature = 'world_tick' AND ts >= ? AND ts <= ?").get(t.started_at, now) as { c: number }).c);
    if (err) console.error('[quest] world tick failed:', err instanceof Error ? err.stack : err);
    db.prepare('UPDATE world_ticks SET status = ?, finished_at = ?, cost_usd = ?, error = ? WHERE id = ?').run(err ? 'failed' : 'done', now, cost, err ? String(err instanceof Error ? err.message : err).slice(0, 300) : null, snap.tickId);
  }

  /** Every active region (and every region with an abandoned arc to settle): bands, then the small rules. */
  private rulesHalf(snap: Snap, active: ReadonlyArray<{ rx: number; ry: number }>, since: number, now: number): void {
    const db = this.game.ctx.db;
    const regions = new Map<string, { rx: number; ry: number }>(active.map((r) => [`${r.rx},${r.ry}`, { rx: r.rx, ry: r.ry }]));
    const arcs = db.prepare("SELECT id, rx, ry FROM arcs WHERE status = 'abandoned' AND world_tick IS NULL AND outcome IS NOT NULL ORDER BY id").all() as Array<{ id: number; rx: number; ry: number }>;
    for (const a of arcs) regions.set(`${a.rx},${a.ry}`, { rx: a.rx, ry: a.ry });
    for (const r of regions.values()) {
      // Listed even when nothing changes there: the tick looked.
      snap.regions.set(`${r.rx},${r.ry}`, snap.regions.get(`${r.rx},${r.ry}`) ?? { rx: r.rx, ry: r.ry, rules: 0, story: 0 });
      if (active.some((x) => x.rx === r.rx && x.ry === r.ry)) {
        // 3b's own logic: bands that formed since the region was last looked at, and raids that are due.
        this.game.living.formBands(r.rx, r.ry, now);
      }
    }
    this.game.living.resolveDue(now);
    for (const r of regions.values()) {
      if (active.some((x) => x.rx === r.rx && x.ry === r.ry)) this.regionRules(snap, r.rx, r.ry, since, now);
    }
    for (const a of arcs) this.settleArc(snap, Number(a.id));
  }

  /** The centre of a region (facts about the region as a whole are placed there). */
  private centre(rx: number, ry: number): { x: number; y: number } {
    return { x: rx * 256, y: ry * 256 };
  }

  /** A region's roads and prices (0 = as usual; a region no tick has touched is as usual). */
  regionWorld(rx: number, ry: number): { roads: number; prices: number } {
    const r = this.game.ctx.db.prepare('SELECT roads, prices FROM region_world WHERE rx = ? AND ry = ?').get(rx, ry) as { roads: number; prices: number } | undefined;
    return { roads: r ? Number(r.roads) : 0, prices: r ? Number(r.prices) : 0 };
  }

  private setRegionWorld(snap: Snap, rx: number, ry: number, v: { roads: number; prices: number }): void {
    snap.touch(rx, ry, 'region_world', { rx, ry });
    this.game.ctx.db
      .prepare('INSERT INTO region_world (rx, ry, roads, prices, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(rx, ry) DO UPDATE SET roads = excluded.roads, prices = excluded.prices, updated_at = excluded.updated_at')
      .run(rx, ry, v.roads, v.prices, iso(this.now()));
  }

  /** Roads, prices, holdings and relations in one region, from what happened there since the last tick. */
  private regionRules(snap: Snap, rx: number, ry: number, since: number, now: number): void {
    const db = this.game.ctx.db;
    const g = this.game;
    const sinceIso = iso(since);
    const name = this.regionName(rx, ry) ?? `${rx}, ${ry}`;
    const c = this.centre(rx, ry);
    const raids = db.prepare('SELECT r.id, r.place_id FROM raids r JOIN places p ON p.id = r.place_id WHERE p.rx = ? AND p.ry = ? AND r.at >= ? ORDER BY r.id').all(rx, ry, sinceIso) as Array<{ id: number; place_id: string }>;
    const burnt = Number((db.prepare('SELECT COUNT(*) AS n FROM raids r JOIN places p ON p.id = r.place_id WHERE p.rx = ? AND p.ry = ? AND r.recovers_at > ?').get(rx, ry, iso(now)) as { n: number }).n);
    const marching = g.living.activeBands().filter((b) => b.rx === rx && b.ry === ry).length;
    const broken = Number((db.prepare("SELECT COUNT(*) AS n FROM bands WHERE rx = ? AND ry = ? AND status = 'killed' AND resolved_at >= ?").get(rx, ry, sinceIso) as { n: number }).n);
    // Roads and prices.
    const cur = this.regionWorld(rx, ry);
    const roads = roadDrift(cur.roads, { raids: raids.length, bandsMarching: marching, bandsBroken: broken });
    const prices = priceDrift(cur.prices, { recentRaids: raids.length, burnt });
    if (roads !== cur.roads || prices !== cur.prices) {
      this.setRegionWorld(snap, rx, ry, { roads, prices });
      if (roads !== cur.roads) {
        const why = roads > cur.roads ? (raids.length ? 'since the raid' : 'with a war band about') : broken ? 'now the band is broken' : 'after a quiet spell';
        const text = roads > cur.roads ? `The roads in these parts are more dangerous ${why}.` : `The roads in these parts are quieter ${why}.`;
        g.chronicle.write('roads', c.x, c.y, null, text, [], { tick: snap.tickId });
        snap.line(rx, ry, 'roads', `Roads in ${name}: ${roadWord(cur.roads)} to ${roadWord(roads)} (${why}).`);
      }
      if (prices !== cur.prices) {
        const text = prices > cur.prices ? 'Prices are up in these parts after the trouble.' : 'Prices are easing in these parts.';
        g.chronicle.write('prices', c.x, c.y, null, text, [], { tick: snap.tickId });
        snap.line(rx, ry, 'prices', `Prices in ${name}: ${pctWord(cur.prices)} to ${pctWord(prices)}.`);
      }
    }
    // Holdings: a hamlet raided goes to the region's outlaws; or the ruler retakes one from them. One change a night.
    const fs = g.factions.inRegion(rx, ry);
    const outlaw = fs.find((f) => OUTLAWS.has(f.kind));
    const ruler = fs.find((f) => !OUTLAWS.has(f.kind) && FACTION_DEFS[f.kind]?.lawful);
    let moved = false;
    for (const r of raids) {
      if (moved || !outlaw) break;
      const p = g.placeInfo(r.place_id);
      const holder = g.factions.ownerOf(r.place_id);
      if (!p || p.kind !== 'hamlet' || holder?.id === outlaw.id) continue;
      g.factions.setHolding(r.place_id, outlaw.id, 'taken while it burnt');
      snap.line(rx, ry, 'holding', `${outlaw.name} took ${p.name}${holder ? ` from ${holder.name}` : ''} after the raid.`);
      moved = true;
    }
    if (!moved && ruler) {
      const held = db.prepare("SELECT h.place_id, h.faction_id FROM faction_holdings h JOIN places p ON p.id = h.place_id JOIN factions f ON f.id = h.faction_id WHERE p.rx = ? AND p.ry = ? AND p.kind = 'hamlet' AND f.kind IN ('bandits', 'cult') ORDER BY h.place_id").all(rx, ry) as Array<{ place_id: string; faction_id: string }>;
      for (const h of held) {
        const stance = g.factions.relations(ruler.id).find((x) => x.other === h.faction_id)?.stance;
        if (stance !== 'war' && stance !== 'rival') continue;
        if (g.living.shutReason(h.place_id, now) !== null || !retakeTonight(g.seed, h.place_id, dayOf(now))) continue;
        const from = g.factions.get(h.faction_id);
        g.factions.setHolding(h.place_id, ruler.id, 'retaken');
        snap.line(rx, ry, 'holding', `${ruler.name} retook ${g.placeInfo(h.place_id)?.name ?? h.place_id} from ${from?.name ?? 'outlaws'}.`);
        break;
      }
    }
    // Relations drift from deeds: a fact both factions are tagged in, since the last tick.
    for (let i = 0; i < fs.length; i++) {
      for (let j = i + 1; j < fs.length; j++) {
        const [a, b] = fs[i].id < fs[j].id ? [fs[i], fs[j]] : [fs[j], fs[i]];
        const row = db.prepare('SELECT stance FROM faction_relations WHERE a = ? AND b = ?').get(a.id, b.id) as { stance: Stance } | undefined;
        if (!row) continue;
        const clashes = Number(
          (db
            .prepare("SELECT COUNT(*) AS n FROM event_tags x JOIN event_tags y ON y.event_id = x.event_id JOIN world_events e ON e.id = x.event_id WHERE x.kind = 'faction' AND x.ref = ? AND y.kind = 'faction' AND y.ref = ? AND e.ts >= ? AND e.kind != 'relations'")
            .get(a.id, b.id, sinceIso) as { n: number }).n,
        );
        const next = relationDrift(g.seed, a.id, b.id, dayOf(now), row.stance, clashes);
        if (next === row.stance) continue;
        this.setStance(snap, rx, ry, a, b, next);
        snap.line(rx, ry, 'relations', `${a.name} and ${b.name}: ${row.stance} to ${next}${clashes ? ' (they clashed)' : ' (a quiet spell)'}.`);
      }
    }
  }

  private setStance(snap: Snap, rx: number, ry: number, a: { id: string; name: string; seat: string | null }, b: { id: string; name: string }, to: Stance, data: Record<string, unknown> = { tick: snap.tickId }): void {
    snap.touch(rx, ry, 'faction_relations', { a: a.id, b: b.id });
    this.game.ctx.db.prepare('UPDATE faction_relations SET stance = ?, updated_at = ? WHERE a = ? AND b = ?').run(to, iso(this.now()), a.id, b.id);
    const seat = a.seat ? this.game.placeInfo(a.seat) : null;
    const at = seat ?? this.centre(rx, ry);
    this.game.chronicle.write('relations', at.x, at.y, null, `${cap(a.name)} and ${b.name} are now ${stanceWords(to)}.`, [
      { kind: 'faction', ref: a.id },
      { kind: 'faction', ref: b.id },
    ], data);
  }

  /**
   * An abandoned arc's outcome (4a kept it as data) applied to the world:
   * others saw it through (its world effects: holdings; roads calmer after a
   * clearing or vengeance) or it went bad (its failure holdings; roads worse).
   * Standing and rewards belong to adventurers and are never applied here.
   */
  private settleArc(snap: Snap, arcId: number): void {
    const g = this.game;
    const arc = g.arcs.get(arcId);
    if (!arc || arc.status !== 'abandoned' || !arc.outcome) return;
    const result = (arc.outcome as { result?: string }).result;
    const good = result === 'others_succeeded';
    snap.touch(arc.rx, arc.ry, 'arcs', { id: arc.id });
    g.ctx.db.prepare('UPDATE arcs SET world_tick = ? WHERE id = ?').run(snap.tickId, arc.id);
    const label = g.arcs.labelOf(arc);
    const plain = g.living.render(label, this.centre(arc.rx, arc.ry));
    for (const e of good ? arc.success : arc.failure) {
      if (e.k !== 'holding' || !g.placeInfo(e.placeId) || (e.faction !== null && !g.factions.get(e.faction))) continue;
      g.factions.setHolding(e.placeId, e.faction, good ? 'others finished what was abandoned' : 'what was abandoned went bad');
      snap.line(arc.rx, arc.ry, 'holding', `Arc ${arc.id} (${plain}), abandoned: ${e.faction ? `${g.factions.get(e.faction)?.name} now hold` : 'nobody holds'} ${g.placeInfo(e.placeId)?.name}.`);
    }
    const roadsMove = arc.kind === 'clear' || arc.kind === 'avenge' ? (good ? -1 : 1) : arc.kind === 'defend' && !good ? 1 : 0;
    const cur = this.regionWorld(arc.rx, arc.ry);
    const roads = Math.max(ROAD_MIN, Math.min(ROAD_MAX, cur.roads + roadsMove));
    const at = arc.anchor ? g.placeInfo(arc.anchor) : null;
    const c = at ?? this.centre(arc.rx, arc.ry);
    const tags: Tag[] = [{ kind: 'arc', ref: String(arc.id) }, ...(arc.patron ? [{ kind: 'faction' as const, ref: arc.patron }] : [])];
    if (roads !== cur.roads) {
      this.setRegionWorld(snap, arc.rx, arc.ry, { roads, prices: cur.prices });
      g.chronicle.write('world', c.x, c.y, at?.id ?? null, good ? `With ${label} seen through by others, the roads nearby are quieter.` : `With nobody seeing ${label} through, the roads nearby are more dangerous.`, tags, { tick: snap.tickId });
    } else {
      g.chronicle.write('world', c.x, c.y, at?.id ?? null, good ? `Others saw ${label} through in the end.` : `Nobody saw ${label} through, and it went bad.`, tags, { tick: snap.tickId });
    }
    snap.line(arc.rx, arc.ry, 'arc', `Arc ${arc.id} (${plain}), abandoned: ${good ? 'others finished it' : 'it went bad'}${roads !== cur.roads ? `; roads ${roadWord(roads)}` : ''}.`);
  }

  // -------------------------------------------------------------------------
  // The story half.

  /** Legal moves for one region tonight, from real ids, interleaved by kind and capped. */
  candidates(rx: number, ry: number, snap: Snap | null, now: number): Move[] {
    const g = this.game;
    const db = g.ctx.db;
    const day = dayOf(now);
    const order = (k: string): number => strHash(`${g.seed}:cand:${day}:${k}`);
    const touched = (tbl: string, key: Record<string, string | number>): boolean => snap?.has(tbl, key) ?? false;
    const fs = g.factions.inRegion(rx, ry);
    const byId = new Map(fs.map((f) => [f.id, f]));
    const places = db.prepare('SELECT id, kind, is_start FROM places WHERE rx = ? AND ry = ? ORDER BY id').all(rx, ry) as Array<{ id: string; kind: string; is_start: number }>;
    const holder = new Map((db.prepare('SELECT h.place_id, h.faction_id FROM faction_holdings h JOIN places p ON p.id = h.place_id WHERE p.rx = ? AND p.ry = ?').all(rx, ry) as Array<{ place_id: string; faction_id: string }>).map((h) => [h.place_id, h.faction_id]));
    const stanceOf = (a: string, b: string): Stance | null => g.factions.relations(a).find((r) => r.other === b)?.stance ?? null;
    // People: alive, placed in this region; never the starting town's people, never a smith, healer,
    // shopkeeper or board-keeper anywhere (a town's services), never someone an open arc still needs.
    // Phase 5c: the guardrails are one shared function (npcProtected), also used by mysteries; a missing NPC is not here to die.
    const npcs = (db.prepare('SELECT n.id, n.place_id, n.role FROM npcs n JOIN places p ON p.id = n.place_id WHERE p.rx = ? AND p.ry = ? AND n.alive = 1 AND n.missing_since IS NULL AND p.is_start = 0 ORDER BY n.id').all(rx, ry) as Array<{ id: number; place_id: string; role: string }>)
      .filter((n) => !npcProtected(db, Number(n.id)) && !touched('npcs', { id: Number(n.id) }))
      .sort((a, b) => order(`npc${a.id}`) - order(`npc${b.id}`))
      .slice(0, 3)
      .map((n, i): Move => ({ id: '', k: 'npc_dies', npcId: Number(n.id), placeId: n.place_id, why: DEATHS[(order(`why${n.id}`) + i) % DEATHS.length] }));
    // Holdings: a faction takes a place of a kind it holds from one it is at war or rival with (never the starting town).
    const takes: Move[] = [];
    for (const p of places) {
      if (p.is_start === 1 || touched('faction_holdings', { place_id: p.id })) continue;
      const from = holder.get(p.id) ?? null;
      for (const f of fs) {
        if (f.id === from || !FACTION_DEFS[f.kind]?.holds.includes(p.kind)) continue;
        const st = from ? stanceOf(f.id, from) : 'war';
        if (st !== 'war' && st !== 'rival') continue;
        takes.push({ id: '', k: 'holding', placeId: p.id, from, to: f.id });
      }
    }
    takes.sort((a, b) => order(`take${moveTarget(a)}${(a as { to: string }).to}`) - order(`take${moveTarget(b)}${(b as { to: string }).to}`));
    // Relations: one step either way for each pair.
    const stances: Move[] = [];
    for (let i = 0; i < fs.length; i++) {
      for (let j = i + 1; j < fs.length; j++) {
        const [a, b] = fs[i].id < fs[j].id ? [fs[i], fs[j]] : [fs[j], fs[i]];
        const st = stanceOf(a.id, b.id);
        if (!st) continue;
        for (const to of [STEP[st][0], STEP[st][1]]) if (to && to !== st) stances.push({ id: '', k: 'stance', a: a.id, b: b.id, from: st, to });
      }
    }
    stances.sort((x, y) => order(`st${(x as { a: string }).a}${(x as { to: string }).to}`) - order(`st${(y as { a: string }).a}${(y as { to: string }).to}`));
    // A rival company clears an outlaws' lair.
    const lairs: Move[] = places
      .filter((p) => LAIRS.has(p.kind) && holder.has(p.id) && OUTLAWS.has(byId.get(holder.get(p.id) as string)?.kind ?? '') && !touched('faction_holdings', { place_id: p.id }))
      .slice(0, 2)
      .map((p) => ({ id: '', k: 'lair_cleared', placeId: p.id, from: holder.get(p.id) as string }));
    // Roads: outlaws take a toll, or the ruler's men ride them.
    const roadsNow = this.regionWorld(rx, ry).roads;
    const roads: Move[] = [];
    const outlaw = fs.find((f) => OUTLAWS.has(f.kind));
    const ruler = fs.find((f) => !OUTLAWS.has(f.kind) && FACTION_DEFS[f.kind]?.lawful);
    if (outlaw && roadsNow < ROAD_MAX) roads.push({ id: '', k: 'road', delta: 1, by: outlaw.id });
    if (ruler && roadsNow > ROAD_MIN) roads.push({ id: '', k: 'road', delta: -1, by: ruler.id });
    // Interleave so a capped list still has every kind.
    const lists = [npcs, takes, stances, lairs, roads];
    const out: Move[] = [];
    for (let i = 0; out.length < CANDIDATES_MAX && lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length && out.length < CANDIDATES_MAX) out.push({ ...l[i], id: `m${out.length + 1}` });
    }
    return out;
  }

  /** A move in words: plain names for the admin, place words for the planner (an unfound place is never named to it). */
  describe(m: Move, rx: number, ry: number, plain: boolean): string {
    const g = this.game;
    const c = this.centre(rx, ry);
    const pl = (id: string): string => (plain ? (g.placeInfo(id)?.name ?? id) : g.living.placeWords(id, c));
    const fac = (id: string | null): string => (id ? (g.factions.get(id)?.name ?? id) : 'nobody');
    switch (m.k) {
      case 'npc_dies': {
        const n = g.npcs.get(m.npcId);
        return `${n?.name ?? 'someone'} the ${n ? npcLabel(n) : 'local'} of ${pl(m.placeId)} dies ${m.why}`;
      }
      case 'holding':
        return `${cap(fac(m.to))} take ${pl(m.placeId)}${m.from ? ` from ${fac(m.from)}` : ''}`;
      case 'stance':
        return `${cap(fac(m.a))} and ${fac(m.b)} go from ${stanceWords(m.from)} to ${stanceWords(m.to)}`;
      case 'lair_cleared':
        return `A rival company clears ${fac(m.from)} out of ${pl(m.placeId)}`;
      case 'road':
        return m.delta > 0 ? `${cap(fac(m.by))} start taking a toll on the roads (more dangerous)` : `${cap(fac(m.by))} send men to ride the roads (safer)`;
    }
  }

  /** The planner's prompt for one region: engine facts and candidates only, never a player's words. */
  prompt(rx: number, ry: number, cands: readonly Move[], max: number, now: number): string {
    const g = this.game;
    const c = this.centre(rx, ry);
    const band = bandBrief(rx, ry);
    const fs = g.factions.inRegion(rx, ry);
    const w = this.regionWorld(rx, ry);
    const facts = (g.ctx.db
      .prepare('SELECT kind, text FROM world_events WHERE rx BETWEEN ? AND ? AND ry BETWEEN ? AND ? AND ts >= ? ORDER BY ts DESC, id DESC LIMIT 60')
      .all(rx - 1, rx + 1, ry - 1, ry + 1, iso(now - 14 * DAY_MS)) as Array<{ kind: string; text: string }>)
      .filter((f) => !PRIVATE_KINDS.has(f.kind))
      .slice(0, 15);
    return [
      `Region ${this.regionName(rx, ry) ?? 'unnamed'} (${rx}, ${ry}): ${regionTheme(g.seed, rx, ry)}, danger ${regionDanger(rx, ry)} of 10. Flavour band ${band.band}, "${band.name}".`,
      `Roads: ${roadWord(w.roads)}. Prices: ${pctWord(w.prices)}.`,
      fs.length ? 'Factions (id | name | what they are | seat | what they want | relations):' : 'No factions here.',
      ...fs.map((f) => {
        const rel = g.factions.relations(f.id).map((r) => `${r.stance} with ${fs.find((x) => x.id === r.other)?.name ?? r.other}`).join(', ') || 'none';
        return `- ${f.id} | ${f.name} | ${FACTION_DEFS[f.kind]?.label ?? f.kind} | ${f.seat ? g.living.placeWords(f.seat, c) : 'none'} | ${f.aims.join('; ')} | ${rel}`;
      }),
      facts.length ? 'What the world remembers here lately (engine facts, newest first):' : 'Nothing remembered here lately.',
      // Facts carry adventurers' names: quoted the way the DM's prompt quotes them.
      ...facts.map((f) => `- ${quoteInput(g.living.render(f.text, c))}`),
      'Moves the engine can make here tonight (id | what):',
      ...cands.map((m) => `- ${m.id} | ${this.describe(m, rx, ry, false)}`),
      `Pick 1 to ${max} moves that follow from what has happened. Reply as JSON: {"moves": [{"id": "m1", "text": "one sentence"}]}.`,
    ].join('\n');
  }

  /** Story moves for the most recently visited regions, one planner call each (one retry), then applied. */
  private async storyHalf(snap: Snap, active: ReadonlyArray<{ rx: number; ry: number }>, story: StoryState, now: number): Promise<void> {
    const g = this.game;
    if (story === 'paused_cap' || story === 'paused_band') {
      if (story === 'paused_cap') g.ai.skipped('world_tick', null, null);
      return;
    }
    const lean = story === 'on' && g.ai.band() === 'lean';
    const regions = active.slice(0, lean ? STORY_REGIONS_LEAN : STORY_REGIONS_MAX);
    const max = lean ? 1 : STORY_MOVES_MAX;
    for (const r of regions) {
      if (this.paused) return;
      // The budget can move while the tick runs (players play, and each region's call costs): look again.
      const st = story === 'on' ? this.storyState() : story;
      if (st === 'paused_cap') g.ai.skipped('world_tick', null, null);
      if (st === 'paused_cap' || st === 'paused_band') return;
      const cands = this.candidates(r.rx, r.ry, snap, now);
      if (!cands.length) continue;
      let picked: Array<{ move: Move; text: string | null }> | null = null;
      if (st === 'on') {
        const map = new Map(cands.map((m) => [m.id, m]));
        const prompt = this.prompt(r.rx, r.ry, cands, max, now);
        for (let attempt = 0; attempt < 2 && !picked; attempt++) {
          const res = await g.ai.call({
            feature: 'world_tick',
            playerId: null,
            adventurerId: null,
            tier: 'planner',
            system: [{ type: 'text', text: WORLD_SYSTEM, cache_control: { type: 'ephemeral' } }],
            messages: [{ role: 'user', content: prompt }],
            maxTokens: 800,
            schema: MOVES_SCHEMA as unknown as Record<string, unknown>,
          });
          if (!res.ok) break;
          const v = validateMoves(parseJson(textOf(res.message)), map, max, cleanProse);
          if (v.ok) picked = v.moves;
          else console.warn(`[quest] world tick ${snap.tickId} region ${r.rx},${r.ry}: moves dropped: ${v.why}`);
        }
      }
      // Paused while the planner was thinking: nothing more is applied.
      if (this.paused) return;
      if (!picked) {
        const m = rulesPick(g.seed, r.rx, r.ry, dayOf(now), cands);
        picked = m ? [{ move: m, text: null }] : [];
      }
      // Applied in one synchronous step (players cannot act in between), each checked again against the world as it is now.
      this.snap = snap;
      try {
        for (const p of picked) this.apply(snap, r.rx, r.ry, p.move, p.text);
        snap.seal();
      } finally {
        this.snap = null;
      }
      this.writeRegions(snap);
    }
  }

  /** One story move, if it is still legal: the change, a fact in engine words (the AI's sentence kept in its data), a line. */
  private apply(snap: Snap, rx: number, ry: number, m: Move, text: string | null): boolean {
    const g = this.game;
    const db = g.ctx.db;
    const data = { tick: snap.tickId, story: true, ...(text ? { ai: text } : {}) };
    const said = text ? ` Planner: "${text}"` : ' (rules)';
    const line = `${cap(this.describe(m, rx, ry, true))}.${said}`;
    switch (m.k) {
      case 'npc_dies': {
        const n = g.npcs.get(m.npcId);
        const p = g.placeInfo(m.placeId);
        // Checked again after the AI's wait: an arc may need them now.
        if (!n || !n.alive || n.missing || n.placeId !== m.placeId || !p || npcProtected(db, n.id)) return false;
        snap.touch(rx, ry, 'npcs', { id: n.id });
        db.prepare('UPDATE npcs SET alive = 0, died_at = ?, killed_by = NULL WHERE id = ? AND alive = 1').run(iso(this.now()), n.id);
        const holder = g.factions.ownerOf(p.id);
        g.chronicle.write('npc_death', p.x, p.y, p.id, `${n.name} the ${npcLabel(n)} of {place:${p.id}} died ${m.why}.`, [{ kind: 'npc', ref: String(n.id) }, ...(holder ? [{ kind: 'faction' as const, ref: holder.id }] : [])], data);
        g.emit({ to: 'all', msg: { t: 'npcs', placeId: p.id, npcs: g.npcs.publicAt(p.id) } });
        break;
      }
      case 'holding':
      case 'lair_cleared': {
        const now = g.factions.ownerOf(m.placeId)?.id ?? null;
        if (now !== m.from || !g.placeInfo(m.placeId)) return false;
        if (m.k === 'holding') {
          if (!g.factions.get(m.to)) return false;
          g.factions.setHolding(m.placeId, m.to, 'taken in the night');
        } else {
          const p = g.placeInfo(m.placeId) as NonNullable<ReturnType<Game['placeInfo']>>;
          g.factions.setHolding(m.placeId, null, 'driven out by a rival company');
          g.chronicle.write('cleared', p.x, p.y, p.id, `A company of strangers cleared ${g.factions.get(m.from)?.name ?? 'the outlaws'} out of {place:${p.id}}.`, [{ kind: 'faction', ref: m.from }], data);
          const w = this.regionWorld(rx, ry);
          if (w.roads > ROAD_MIN) this.setRegionWorld(snap, rx, ry, { roads: w.roads - 1, prices: w.prices });
        }
        // The holding fact (setHolding) carries the story: keep the planner's words with it too.
        if (text) db.prepare("UPDATE world_events SET data = ? WHERE id = (SELECT MAX(id) FROM world_events WHERE kind = 'holding' AND place_id = ?)").run(JSON.stringify(data), m.placeId);
        break;
      }
      case 'stance': {
        const st = g.factions.relations(m.a).find((r) => r.other === m.b)?.stance;
        const a = g.factions.get(m.a);
        const b = g.factions.get(m.b);
        if (st !== m.from || !a || !b) return false;
        this.setStance(snap, rx, ry, a, b, m.to, data);
        break;
      }
      case 'road': {
        const w = this.regionWorld(rx, ry);
        const by = g.factions.get(m.by);
        const roads = w.roads + m.delta;
        if (!by || roads < ROAD_MIN || roads > ROAD_MAX) return false;
        this.setRegionWorld(snap, rx, ry, { roads, prices: w.prices });
        const seat = by.seat ? g.placeInfo(by.seat) : null;
        const at = seat ?? this.centre(rx, ry);
        g.chronicle.write('roads', at.x, at.y, null, m.delta > 0 ? `${cap(by.name)} are taking a toll on the roads around here; travellers go armed.` : `${cap(by.name)} have men riding the roads; they are safer for now.`, [{ kind: 'faction', ref: by.id }], data);
        break;
      }
    }
    snap.line(rx, ry, m.k, line, true);
    return true;
  }

  // -------------------------------------------------------------------------
  // Reads for the admin.

  summary(id: number): TickSummary | null {
    const db = this.game.ctx.db;
    const t = db.prepare('SELECT * FROM world_ticks WHERE id = ?').get(id) as { id: number; trigger: 'schedule' | 'admin'; status: TickSummary['status']; started_at: string; finished_at: string | null; cost_usd: number; error: string | null } | undefined;
    if (!t) return null;
    const regions = (db.prepare('SELECT r.rx, r.ry, r.rules_changes, r.story_moves, r.rolled_back_at, g.name FROM tick_regions r LEFT JOIN regions g ON g.rx = r.rx AND g.ry = r.ry WHERE r.tick_id = ? ORDER BY r.rx, r.ry').all(id) as Array<{ rx: number; ry: number; rules_changes: number; story_moves: number; rolled_back_at: string | null; name: string | null }>).map((r) => ({
      rx: Number(r.rx),
      ry: Number(r.ry),
      name: r.name,
      rulesChanges: Number(r.rules_changes),
      storyMoves: Number(r.story_moves),
      rolledBackAt: r.rolled_back_at,
    }));
    // A running tick's cost so far, from the ledger; a finished one's as recorded.
    const usd = t.status === 'running' ? Number((db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS c FROM ai_ledger WHERE feature = 'world_tick' AND ts >= ?").get(t.started_at) as { c: number }).c) : Number(t.cost_usd);
    return { id: Number(t.id), trigger: t.trigger, status: t.status, startedAt: t.started_at, finishedAt: t.finished_at, regions, costGbp: round4(usd * this.game.ai.settings().usdToGbp), error: t.error };
  }

  detail(id: number): (TickSummary & { changes: Array<{ rx: number; ry: number; kind: string; line: string }> }) | null {
    const s = this.summary(id);
    if (!s) return null;
    const changes = (this.game.ctx.db.prepare('SELECT rx, ry, kind, line FROM tick_changes WHERE tick_id = ? ORDER BY id').all(id) as Array<{ rx: number; ry: number; kind: string; line: string }>).map((c) => ({ rx: Number(c.rx), ry: Number(c.ry), kind: c.kind, line: c.line }));
    return { ...s, changes };
  }

  list(limit: number): TickSummary[] {
    return (this.game.ctx.db.prepare('SELECT id FROM world_ticks ORDER BY id DESC LIMIT ?').all(limit) as Array<{ id: number }>).map((r) => this.summary(Number(r.id)) as TickSummary);
  }

  /** GET /admin/world/living. */
  livingView(): Record<string, unknown> {
    const last = this.game.ctx.db.prepare('SELECT MAX(id) AS id FROM world_ticks').get() as { id: number | null };
    return {
      paused: this.paused,
      pausedAt: this.pausedAt !== null ? iso(this.pausedAt) : null,
      nextTickAt: this.paused ? null : iso(this.nextAt),
      running: this.running ? { tickId: this.running.tickId } : null,
      storyMoves: this.storyState(),
      activeRegions: this.activeRegions().map((r) => ({ rx: r.rx, ry: r.ry, name: this.regionName(r.rx, r.ry) })),
      lastTick: last.id !== null ? this.summary(Number(last.id)) : null,
    };
  }

  /**
   * Rolls back one tick's diff for one region (never players' actions since):
   * refused with every conflict named when anything it would restore has
   * changed since; once only; not while that tick is still running.
   */
  rollback(tickId: number, rx: number, ry: number): RollbackResult {
    const db = this.game.ctx.db;
    const t = db.prepare('SELECT status, pruned FROM world_ticks WHERE id = ?').get(tickId) as { status: string; pruned: number } | undefined;
    const r = db.prepare('SELECT rolled_back_at FROM tick_regions WHERE tick_id = ? AND rx = ? AND ry = ?').get(tickId, rx, ry) as { rolled_back_at: string | null } | undefined;
    if (!t || !r) return { ok: false, error: 'not_found' };
    if (r.rolled_back_at) return { ok: false, error: 'already_rolled_back' };
    if (this.running?.tickId === tickId) return { ok: false, error: 'tick_running', tickId };
    if (t.pruned === 1) return { ok: false, error: 'snapshot_pruned' };
    const found = conflicts(db, tickId, rx, ry);
    if (found.length) return { ok: false, error: 'conflicts', conflicts: found };
    const now = this.now();
    const npcPlaces = new Set<string>();
    let factions = false;
    const n = revert(db, tickId, rx, ry, (rows) => {
      db.prepare('UPDATE tick_regions SET rolled_back_at = ? WHERE tick_id = ? AND rx = ? AND ry = ?').run(iso(now), tickId, rx, ry);
      for (const r of rows) {
        // A band put back on the march gets a fresh arrival (it would otherwise raid again at once), so players can meet it.
        if (r.tbl === 'bands' && r.before !== null) {
          db.prepare("UPDATE bands SET arrive_at = ? WHERE id = ? AND status = 'roaming' AND arrive_at <= ?").run(iso(now + ROLLBACK_MARCH_MS), Number(r.key.id), iso(now));
        }
        // An abandoned arc's settlement rolled back stays undone: no later tick applies it again (Nick rolled it back on purpose).
        if (r.tbl === 'arcs') db.prepare("UPDATE arcs SET world_tick = ? WHERE id = ? AND world_tick IS NULL AND status = 'abandoned'").run(-tickId, Number(r.key.id));
        if (r.tbl === 'npcs' && r.before) {
          const place = (JSON.parse(r.before) as { place_id?: string | null }).place_id;
          if (place) npcPlaces.add(place);
        }
        if (r.tbl === 'faction_holdings' || r.tbl === 'factions' || r.tbl === 'faction_relations') factions = true;
      }
    });
    this.game.living.reload();
    this.game.living.broadcast(now, true);
    // The messages clients already understand: the people of a place, and a world reload for holdings and relations.
    for (const p of npcPlaces) this.game.emit({ to: 'all', msg: { t: 'npcs', placeId: p, npcs: this.game.npcs.publicAt(p) } });
    if (factions) this.game.emit({ to: 'all', msg: { t: 'renamed' } });
    return { ok: true, reverted: n };
  }
}

/** A band a rollback puts back on the march arrives this long after the rollback. */
export const ROLLBACK_MARCH_MS = 12 * 3_600_000;

const STEP: Record<Stance, [Stance | null, Stance | null]> = { war: [null, 'rival'], rival: ['war', 'neutral'], neutral: ['rival', 'ally'], ally: ['neutral', null] };

function stanceWords(s: Stance): string {
  return s === 'war' ? 'at war' : s === 'ally' ? 'allies' : s === 'rival' ? 'rivals' : 'at peace';
}

function roadWord(v: number): string {
  return v <= -1 ? 'patrolled and safe' : v === 0 ? 'as usual' : v === 1 ? 'dangerous' : 'very dangerous';
}

function pctWord(v: number): string {
  return v === 0 ? 'usual' : v > 0 ? `${v}% dearer` : `${-v}% cheaper`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
