// Phase 4a: the chronicle on the live server. One store of facts: 3b's
// world_events table, with a weight per fact and tags (event_tags) for the
// adventurers, places, NPCs, factions and arcs it is about. Every fact is a
// short string the engine wrote; the callers never pass player text or AI
// text in (a fact goes to other players' DM prompts and the news).
import { CHRONICLE_KEEP_WEIGHT, CHRONICLE_PRUNE_DAYS, factWeight, selectFacts } from '../rules/chronicle.ts';
import type { Fact, Tag, Want } from '../rules/chronicle.ts';
import type { FightState } from '../rules/fight.ts';
import { regionOfTile } from '../world/tiles.ts';
import { placeOfPlane } from './dungeons.ts';
import type { Game } from './game.ts';

/** How often old light facts are pruned (from the living tick). */
export const PRUNE_EVERY_MS = 3_600_000;
/** At most this many candidate facts are read for one DM call before the pure selection. */
const CANDIDATES = 300;

export class Chronicle {
  private game: Game;
  private lastPrune = 0;

  constructor(game: Game) {
    this.game = game;
    game.hooks.fightEnd.push((s, results) => this.onFightEnd(s, results));
  }

  /**
   * Notable fights are facts: every loss (someone was beaten), and wins over a
   * band, a dungeon's master, a guardian, an arc's foe, townsfolk, or three or
   * more foes. Engine text: names and what they fought.
   */
  private onFightEnd(s: FightState, results: ReadonlyArray<{ advId: number; name: string }>): void {
    if (!results.length || (s.status !== 'won' && s.status !== 'lost')) return;
    const foes = s.combatants.filter((c) => c.side === 'foe');
    const placeId = typeof s.plane === 'string' ? placeOfPlane(s.plane) : null;
    const boss = placeId !== null && s.source.kind === 'dungeon' && (() => {
      const src = s.source as { group: string };
      return this.game.dungeons.get(placeId)?.groups.find((g) => g.id === src.group)?.boss === true;
    })();
    const notable = s.status === 'lost' || boss || foes.length >= 3 || s.source.kind === 'npc' || s.source.kind === 'arc' || (s.source.kind === 'roam' && (s.source.bandId !== null || s.source.siteId !== null));
    if (!notable) return;
    const label = (c: (typeof foes)[number]): string => (c.npcId !== undefined ? c.name : c.name.toLowerCase());
    const what = !foes.length ? 'something' : foes.length === 1 ? (foes[0].npcId !== undefined ? foes[0].name : `a ${label(foes[0])}`) : `${foes.length} foes, ${label(foes[0])} among them`;
    const who = results.map((r) => r.name);
    const names = who.length <= 1 ? (who[0] ?? 'Someone') : `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}`;
    const place = placeId ? this.game.placeInfo(placeId) : null;
    const where = place ? ` at {place:${place.id}}` : '';
    const text = s.status === 'won' ? `${names} beat ${what}${where}.` : `${names} were beaten by ${what}${where}.`;
    this.write(s.status === 'won' ? 'fight_won' : 'fight_lost', place?.x ?? s.cx ?? 0, place?.y ?? s.cy ?? 0, place?.id ?? null, text, results.map((r) => ({ kind: 'adv' as const, ref: String(r.advId) })));
  }

  /**
   * Writes one fact. `text` must be engine-made (names, numbers and {place:ID}
   * tokens only). Never throws into the caller: a fact that cannot be written
   * is logged and play goes on. Returns the fact's id, or null.
   */
  write(kind: string, x: number, y: number, placeId: string | null, text: string, tags: readonly Tag[] = [], data: Record<string, unknown> = {}, at: number = this.game.ctx.clock().getTime()): number | null {
    try {
      const db = this.game.ctx.db;
      const id = Number(
        db
          .prepare('INSERT INTO world_events (ts, kind, rx, ry, place_id, text, data, weight) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(new Date(at).toISOString(), kind, regionOfTile(x), regionOfTile(y), placeId, text, JSON.stringify(data), factWeight(kind)).lastInsertRowid,
      );
      const ins = db.prepare('INSERT OR IGNORE INTO event_tags (event_id, kind, ref) VALUES (?, ?, ?)');
      if (placeId) ins.run(id, 'place', placeId);
      for (const t of tags) ins.run(id, t.kind, t.ref);
      // Phase 4b: a fact written by the nightly tick is part of its snapshot (a rollback removes it).
      this.game.worldTick?.recorder?.inserted(regionOfTile(x), regionOfTile(y), 'world_events', { id });
      return id;
    } catch (err) {
      console.error('[quest] chronicle fact not written:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  /** The facts relevant to a DM call (pure selection, rules/chronicle.ts), told to a reader at `from`. */
  relevant(want: Want, from: { x: number; y: number }, now: number = this.game.ctx.clock().getTime()): Fact[] {
    const keys: Array<[string, string]> = [];
    if (want.adv !== undefined && want.adv !== null) keys.push(['adv', String(want.adv)]);
    for (const p of want.places ?? []) keys.push(['place', p]);
    for (const n of want.npcs ?? []) keys.push(['npc', String(n)]);
    for (const f of want.factions ?? []) keys.push(['faction', f]);
    for (const a of want.arcs ?? []) keys.push(['arc', String(a)]);
    if (!keys.length) return [];
    const db = this.game.ctx.db;
    const where = keys.map(() => '(t.kind = ? AND t.ref = ?)').join(' OR ');
    const rows = db
      .prepare(`SELECT DISTINCT e.id, e.ts, e.kind, e.weight, e.text FROM event_tags t JOIN world_events e ON e.id = t.event_id WHERE ${where} ORDER BY e.ts DESC LIMIT ${CANDIDATES}`)
      .all(...keys.flat()) as Array<{ id: number; ts: string; kind: string; weight: number; text: string }>;
    if (!rows.length) return [];
    const tagRows = db.prepare(`SELECT event_id, kind, ref FROM event_tags WHERE event_id IN (${rows.map(() => '?').join(',')})`).all(...rows.map((r) => r.id)) as Array<{ event_id: number; kind: Tag['kind']; ref: string }>;
    const tags = new Map<number, Tag[]>();
    for (const t of tagRows) tags.set(Number(t.event_id), [...(tags.get(Number(t.event_id)) ?? []), { kind: t.kind, ref: t.ref }]);
    const facts: Fact[] = rows.map((r) => ({ id: Number(r.id), ts: Date.parse(r.ts), kind: r.kind, weight: Number(r.weight), text: r.text, tags: tags.get(Number(r.id)) ?? [] }));
    return selectFacts(facts, want, now).map((f) => ({ ...f, text: this.game.living.render(f.text, from) }));
  }

  /** Light facts older than CHRONICLE_PRUNE_DAYS go (weighty ones stay for good). Returns how many. */
  prune(now: number = this.game.ctx.clock().getTime()): number {
    const cut = new Date(now - CHRONICLE_PRUNE_DAYS * 86_400_000).toISOString();
    const db = this.game.ctx.db;
    db.prepare('DELETE FROM event_tags WHERE event_id IN (SELECT id FROM world_events WHERE weight < ? AND ts < ?)').run(CHRONICLE_KEEP_WEIGHT, cut);
    return Number(db.prepare('DELETE FROM world_events WHERE weight < ? AND ts < ?').run(CHRONICLE_KEEP_WEIGHT, cut).changes);
  }

  /** From the living tick: prune at most once an hour. */
  tick(now: number): void {
    if (now - this.lastPrune < PRUNE_EVERY_MS) return;
    this.lastPrune = now;
    this.prune(now);
  }

  /** Counts for the admin: facts by weight. */
  counts(): Record<string, number> {
    const rows = this.game.ctx.db.prepare('SELECT weight, COUNT(*) AS n FROM world_events GROUP BY weight').all() as Array<{ weight: number; n: number }>;
    return Object.fromEntries(rows.map((r) => [`weight${r.weight}`, Number(r.n)]));
  }
}
