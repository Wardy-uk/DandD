// The background naming queue (phase 3): region names, their places, NPCs,
// history and leads; AI names for rare and legendary items; reworded quest
// board jobs. Bounded (QUEUE_MAX pending rows), one row per target, only for
// things players have seen, one call at a time, and paused unless the budget
// band is 'full'. v1 died with 1,989 queued jobs and no ceiling; this cannot.
import { textOf } from '../ai/ai.ts';
import { bandBrief, flavourBand } from '../ai/bands.ts';
import { NAMING_SYSTEM } from '../ai/prompts.ts';
import { ITEM_SCHEMA, JOB_SCHEMA, NAMING_SCHEMA, NEWS_SCHEMA, cleanProse, parseJson, validName, validateNaming } from '../ai/validate.ts';
import type { Job } from '../rules/jobs.ts';
import { NEWS_REWORD_PER_DAY, QUEUE_KEEP_MS } from '../rules/tuning.ts';
import { regionPlan } from '../world/regions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { tx } from './db.ts';
import type { Game } from './game.ts';
import { ROLE_LABEL } from './npcs.ts';

export const QUEUE_MAX = 200;
export const MAX_ATTEMPTS = 5;
/** At most this many rows a backfill scan adds at once. */
export const BACKFILL_BATCH = 20;

export type QueueKind = 'region' | 'item' | 'job' | 'news';

/** A stable hash of a list of lines (FNV-1a), so reworded news is only shown for the exact lines it was made from. */
export function linesHash(lines: readonly string[]): string {
  let h = 2166136261;
  for (const ch of lines.join('\n')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
}

/** The words a reworded line must keep: numbers, and capitalised words that are not the first word. */
export function keepWords(line: string): string[] {
  const out = new Set<string>();
  for (const m of line.matchAll(/\b[0-9]+\b/g)) out.add(m[0]);
  const words = line.split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    const w = words[i].replace(/[^\p{L}'-]/gu, '');
    if (/^\p{Lu}\p{Ll}{2,}/u.test(w) && words[i - 1] && !/[.!?:]$/.test(words[i - 1])) out.add(w);
  }
  return [...out];
}

export interface Lead {
  id: number;
  rx: number;
  ry: number;
  placeId: string;
  text: string;
  source: 'template' | 'dm';
}

const THEME_HISTORY: Record<string, string> = {
  meadow: 'Farmland gone thin, tithed twice over by lords nobody here has seen.',
  'old forest': 'The trees here are older than the roads, and the roads keep losing.',
  marsh: 'Fen and reed, where the ground eats carts and the water keeps what it takes.',
  highlands: 'Hard hills, hard people, and cairns on every crest for the ones the weather took.',
  lakeland: 'Cold water and long memories; every lake here has a drowned village in its story.',
};

export class Naming {
  private game: Game;
  private busy = false;
  private lastBackfill = 0;

  constructor(game: Game) {
    this.game = game;
  }

  private nowIso(): string {
    return this.game.ctx.clock().toISOString();
  }

  pending(): number {
    return Number((this.game.ctx.db.prepare("SELECT COUNT(*) AS n FROM ai_queue WHERE status = 'pending'").get() as { n: number }).n);
  }

  /** Adds a row unless one exists for this target or the queue is full. True when added. */
  enqueue(kind: QueueKind, target: string, payload: unknown = null): boolean {
    if (this.pending() >= QUEUE_MAX) return false;
    const r = this.game.ctx.db
      .prepare('INSERT OR IGNORE INTO ai_queue (kind, target, payload, next_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(kind, target, payload === null ? null : JSON.stringify(payload), this.nowIso(), this.nowIso());
    return Number(r.changes) > 0;
  }

  /**
   * Things players have seen that still carry template names: regions with a
   * discovered place, and rare or legendary items someone holds. Bounded.
   */
  backfill(): number {
    const db = this.game.ctx.db;
    let added = 0;
    const regions = db
      .prepare(
        `SELECT DISTINCT r.rx, r.ry FROM regions r JOIN places p ON p.rx = r.rx AND p.ry = r.ry
         WHERE r.named_by = 'template' AND p.discovered_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM ai_queue q WHERE q.kind = 'region' AND q.target = r.rx || ',' || r.ry)
         LIMIT ?`,
      )
      .all(BACKFILL_BATCH) as Array<{ rx: number; ry: number }>;
    for (const r of regions) {
      this.ensureLore(r.rx, r.ry);
      if (this.enqueue('region', `${r.rx},${r.ry}`)) added++;
    }
    const items = db
      .prepare(
        `SELECT i.id FROM items i WHERE i.rarity IN ('rare', 'legendary') AND i.named_by = 'template' AND i.holder = 'adventurer'
         AND NOT EXISTS (SELECT 1 FROM ai_queue q WHERE q.kind = 'item' AND q.target = CAST(i.id AS TEXT)) LIMIT ?`,
      )
      .all(BACKFILL_BATCH) as Array<{ id: number }>;
    for (const i of items) if (this.enqueue('item', String(i.id))) added++;
    return added;
  }

  // -------------------------------------------------------------------------
  // Region lore and leads (template first; the AI pass replaces them).

  /** Template history and leads for a region, the first time anyone needs them. */
  ensureLore(rx: number, ry: number): void {
    const db = this.game.ctx.db;
    if (db.prepare('SELECT 1 FROM region_lore WHERE rx = ? AND ry = ?').get(rx, ry)) return;
    const plan = regionPlan(this.game.seed, rx, ry);
    const nowIso = this.nowIso();
    const town = plan.places.find((p) => p.kind === 'settlement');
    const townName = town ? this.placeName(town.id, town.name) : 'the villages';
    const targets = plan.places.filter((p) => p.kind !== 'settlement').slice(0, 2);
    tx(db, () => {
      db.prepare("INSERT INTO region_lore (rx, ry, history, status, updated_at) VALUES (?, ?, ?, 'pending', ?)").run(rx, ry, JSON.stringify([THEME_HISTORY[plan.theme] ?? THEME_HISTORY.meadow]), nowIso);
      const ins = db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (?, ?, ?, ?, 'template', ?)");
      for (const p of targets) {
        const name = this.placeName(p.id, p.name);
        const text =
          p.kind === 'landmark'
            ? `A tinker in ${townName} swears she saw lights at ${name} after dark, and nobody went to look.`
            : `Folk in ${townName} say something has been dragging people into ${name}, and the reeve wants it dealt with.`;
        if (db.prepare('SELECT 1 FROM places WHERE id = ?').get(p.id)) ins.run(rx, ry, p.id, text, nowIso);
      }
    });
  }

  private placeName(id: string, fallback: string): string {
    const r = this.game.ctx.db.prepare('SELECT name FROM places WHERE id = ?').get(id) as { name: string } | undefined;
    return r?.name ?? fallback;
  }

  history(rx: number, ry: number): string[] {
    const r = this.game.ctx.db.prepare('SELECT history FROM region_lore WHERE rx = ? AND ry = ?').get(rx, ry) as { history: string } | undefined;
    if (!r) return [];
    try {
      return JSON.parse(r.history) as string[];
    } catch {
      return [];
    }
  }

  /** Live leads in a region and its neighbours. */
  leadsNear(rx: number, ry: number): Lead[] {
    return (this.game.ctx.db
      .prepare('SELECT id, rx, ry, place_id, text, source FROM leads WHERE retired_at IS NULL AND rx BETWEEN ? AND ? AND ry BETWEEN ? AND ? ORDER BY id')
      .all(rx - 1, rx + 1, ry - 1, ry + 1) as Array<{ id: number; rx: number; ry: number; place_id: string; text: string; source: 'template' | 'dm' }>).map((r) => ({
      id: Number(r.id),
      rx: r.rx,
      ry: r.ry,
      placeId: r.place_id,
      text: r.text,
      source: r.source,
    }));
  }

  // -------------------------------------------------------------------------
  // The pump: one queued row at a time.

  /** Runs one queued job if the band is full and nothing else is running. True if a job ran. */
  async pump(): Promise<boolean> {
    const game = this.game;
    if (this.busy || !game.ai.available()) return false;
    const now = game.ctx.clock();
    if (now.getTime() - this.lastBackfill > 60_000) {
      this.lastBackfill = now.getTime();
      this.pruneQueue();
      this.backfill();
    }
    if (game.ai.band() !== 'full') return false; // paused when lean or capped; resumes later by itself
    const row = game.ctx.db
      .prepare("SELECT id, kind, target, payload, attempts FROM ai_queue WHERE status = 'pending' AND next_at <= ? ORDER BY id LIMIT 1")
      .get(now.toISOString()) as { id: number; kind: QueueKind; target: string; payload: string | null; attempts: number } | undefined;
    if (!row) return false;
    this.busy = true;
    let ok = false;
    try {
      if (row.kind === 'region') ok = await this.nameRegion(row.target);
      else if (row.kind === 'item') ok = await this.nameItem(Number(row.target));
      else if (row.kind === 'news') ok = await this.rewordNews(row.target, row.payload);
      else ok = await this.rewordJob(row.target, row.payload);
    } catch (err) {
      console.error(`[quest] naming ${row.kind} ${row.target} failed:`, err instanceof Error ? err.message : err);
      ok = false;
    } finally {
      this.busy = false;
    }
    const db = game.ctx.db;
    if (ok) db.prepare("UPDATE ai_queue SET status = 'done', attempts = attempts + 1 WHERE id = ?").run(row.id);
    else {
      const attempts = row.attempts + 1;
      const next = new Date(game.ctx.clock().getTime() + 60_000 * 2 ** attempts).toISOString();
      db.prepare('UPDATE ai_queue SET attempts = ?, next_at = ?, status = ? WHERE id = ?').run(attempts, next, attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', row.id);
    }
    return true;
  }

  private async nameRegion(target: string): Promise<boolean> {
    const m = /^(-?\d+),(-?\d+)$/.exec(target);
    if (!m) return true; // nothing sensible to do: drop it
    const rx = Number(m[1]);
    const ry = Number(m[2]);
    const db = this.game.ctx.db;
    const region = db.prepare('SELECT name, theme, danger, named_by FROM regions WHERE rx = ? AND ry = ?').get(rx, ry) as { name: string; theme: string; danger: number; named_by: string } | undefined;
    if (!region || region.named_by !== 'template') return true;
    this.ensureLore(rx, ry);
    const places = db.prepare('SELECT id, kind, name FROM places WHERE rx = ? AND ry = ? ORDER BY id').all(rx, ry) as Array<{ id: string; kind: string; name: string }>;
    const npcs = db
      .prepare(`SELECT n.id, n.role, n.name, n.place_id FROM npcs n JOIN places p ON p.id = n.place_id WHERE p.rx = ? AND p.ry = ? AND n.alive = 1 AND n.named_by = 'template' ORDER BY n.id`)
      .all(rx, ry) as Array<{ id: number; role: keyof typeof ROLE_LABEL; name: string; place_id: string }>;
    const neighbours = db
      .prepare('SELECT id, kind, name, rx, ry FROM places WHERE rx BETWEEN ? AND ? AND ry BETWEEN ? AND ? ORDER BY id')
      .all(rx - 1, rx + 1, ry - 1, ry + 1) as Array<{ id: string; kind: string; name: string; rx: number; ry: number }>;
    const band = bandBrief(rx, ry);
    // Phase 4a: the region's factions are named in the same pass.
    const factions = this.game.factions.inRegion(rx, ry).filter((f) => f.namedBy === 'template');
    const user = [
      `Region at (${rx}, ${ry}). Theme: ${region.theme}. Danger ${region.danger} of 10. Flavour band ${band.band}, "${band.name}".`,
      `Template name: ${region.name}.`,
      'Places in this region (rename every one):',
      ...places.map((p) => `- ${p.id}: ${p.kind}, now called "${p.name}"`),
      npcs.length ? 'People in its settlements (rename every one):' : 'No people met here yet (npcs: []).',
      ...npcs.map((n) => `- ${n.id}: the ${ROLE_LABEL[n.role]} of ${places.find((p) => p.id === n.place_id)?.name ?? 'a settlement'}, now called "${n.name}"`),
      factions.length ? 'Factions here (rename every one; a name fit for what they are, never containing a place’s name):' : 'No factions to name (factions: []).',
      ...factions.map((f) => `- ${f.id}: ${f.kind}, now called "${f.name}"`),
      'Places a lead may point at (this region and its neighbours; use these ids only):',
      ...neighbours.map((p) => `- ${p.id}: ${p.kind} "${p.name}"`),
      'Write: region_name; 3 to 5 lines of history; a name for every place, person and faction above; 2 or 3 leads, each with the id of the place it points at.',
    ].join('\n');
    const res = await this.game.ai.call({
      feature: 'name_region',
      playerId: null,
      adventurerId: null,
      tier: 'fast',
      system: [{ type: 'text', text: NAMING_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: user }],
      maxTokens: 3000,
      schema: NAMING_SCHEMA as unknown as Record<string, unknown>,
    });
    if (!res.ok) return false; // template names stay; the region stays pending and is retried later
    const { out, problems } = validateNaming(parseJson(textOf(res.message)), {
      regionPlaces: places,
      regionNpcs: npcs,
      leadPlaces: new Set(neighbours.map((p) => p.id)),
      regionFactions: factions,
      placeNames: neighbours.map((p) => p.name),
    });
    for (const p of problems) console.warn(`[quest] naming region ${target}: dropped ${p.what} (${p.why})`);
    if (!out.regionName && out.places.length === 0) return false;
    const nowIso = this.nowIso();
    tx(db, () => {
      if (out.regionName) db.prepare("UPDATE regions SET name = ?, named_by = 'dm' WHERE rx = ? AND ry = ?").run(out.regionName, rx, ry);
      for (const p of out.places) db.prepare("UPDATE places SET name = ?, named_by = 'dm' WHERE id = ?").run(p.name, p.id);
      for (const n of out.npcs) db.prepare("UPDATE npcs SET name = ?, named_by = 'dm' WHERE id = ?").run(n.name, n.id);
      this.game.factions.rename(out.factions);
      if (out.history.length) db.prepare("UPDATE region_lore SET history = ?, status = 'named', updated_at = ? WHERE rx = ? AND ry = ?").run(JSON.stringify(out.history), nowIso, rx, ry);
      else db.prepare("UPDATE region_lore SET status = 'named', updated_at = ? WHERE rx = ? AND ry = ?").run(nowIso, rx, ry);
      if (out.leads.length) {
        // Template leads nobody has heard yet make way for the real ones.
        db.prepare("UPDATE leads SET retired_at = ? WHERE rx = ? AND ry = ? AND source = 'template' AND retired_at IS NULL AND id NOT IN (SELECT lead_id FROM knowledge WHERE lead_id IS NOT NULL)").run(nowIso, rx, ry);
        const ins = db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (?, ?, ?, ?, 'dm', ?)");
        for (const l of out.leads) ins.run(rx, ry, l.placeId, l.text, nowIso);
      }
    });
    this.game.renamed(out.places.map((p) => p.id));
    return true;
  }

  private async nameItem(id: number): Promise<boolean> {
    const db = this.game.ctx.db;
    const item = db.prepare('SELECT id, base, rarity, props, name, named_by, holder, holder_id FROM items WHERE id = ?').get(id) as
      | { id: number; base: string; rarity: string; props: string; name: string; named_by: string; holder: string; holder_id: number }
      | undefined;
    if (!item || item.named_by !== 'template' || (item.rarity !== 'rare' && item.rarity !== 'legendary')) return true;
    const holder = item.holder === 'adventurer' ? this.game.adv(item.holder_id) : null;
    const band = holder ? flavourBand(regionOfTile(holder.x), regionOfTile(holder.y)) : 0;
    const res = await this.game.ai.call({
      feature: 'name_item',
      playerId: holder?.playerId ?? null,
      adventurerId: holder?.id ?? null,
      tier: 'fast',
      system: [{ type: 'text', text: NAMING_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: `Name one ${item.rarity} item found in flavour band ${band}. Base: ${item.base}. Properties: ${item.props}. Its template name is "${item.name}". Give it a proper name (2 to 40 characters) and a one-sentence history (under 160 characters).`,
        },
      ],
      maxTokens: 800,
      schema: ITEM_SCHEMA as unknown as Record<string, unknown>,
    });
    if (!res.ok) return false;
    const out = parseJson(textOf(res.message)) as { name?: unknown; history?: unknown } | null;
    const lore = cleanProse(out?.history, 160);
    if (!out || !validName(out.name)) {
      console.warn(`[quest] naming item ${id}: dropped an invalid name`);
      return false;
    }
    db.prepare("UPDATE items SET name = ?, named_by = 'dm', lore = ? WHERE id = ? AND named_by = 'template'").run(out.name, lore, id);
    if (holder?.char) {
      const it = holder.char.items.find((i) => i.id === id);
      if (it) {
        it.name = out.name;
        it.namedBy = 'dm';
        if (lore) it.lore = lore;
      }
      this.game.sendSheet(holder);
    }
    return true;
  }

  /** Quest board text players have seen, reworded once per job (cached in job_text). */
  queueJobs(jobs: Job[]): void {
    const db = this.game.ctx.db;
    for (const j of jobs) {
      if (db.prepare('SELECT 1 FROM job_text WHERE job_id = ?').get(j.id)) continue;
      this.enqueue('job', j.id, { title: j.title, text: j.text, type: j.type, board: j.boardName, target: j.target, danger: j.danger });
    }
  }

  /**
   * Phase 3b: news a player has seen, reworded once per (place, day, lines) by
   * the fast model when the band is full. Returns the reworded lines when they
   * exist for exactly these lines, else null (the caller shows the templates).
   */
  newsOverlay(placeId: string, day: number, lines: readonly string[]): string[] | null {
    const r = this.game.ctx.db.prepare('SELECT lines FROM news_text WHERE place_id = ? AND day = ?').get(placeId, day) as { lines: string } | undefined;
    if (!r) return null;
    try {
      const v = JSON.parse(r.lines) as { src: string; lines: string[] };
      return v.src === linesHash(lines) && Array.isArray(v.lines) && v.lines.length === lines.length ? v.lines : null;
    } catch {
      return null;
    }
  }

  /** Queue the rewording of news a player has just read (bounded like everything in the queue). */
  queueNews(placeId: string, placeName: string, day: number, lines: readonly string[]): boolean {
    if (!lines.length || this.newsOverlay(placeId, day, lines)) return false;
    // At most NEWS_REWORD_PER_DAY news rewordings are queued a (local) day, for the whole world.
    const midnight = this.game.ctx.clock();
    midnight.setHours(0, 0, 0, 0);
    const today = Number((this.game.ctx.db.prepare("SELECT COUNT(*) AS n FROM ai_queue WHERE kind = 'news' AND created_at >= ?").get(midnight.toISOString()) as { n: number }).n);
    if (today >= NEWS_REWORD_PER_DAY) return false;
    return this.enqueue('news', `${placeId}:${day}:${linesHash(lines)}`, { placeId, placeName, day, lines });
  }

  /** Finished queue rows (done or failed) older than QUEUE_KEEP_MS go: the table never grows without end. */
  pruneQueue(): number {
    const before = new Date(this.game.ctx.clock().getTime() - QUEUE_KEEP_MS).toISOString();
    return Number(this.game.ctx.db.prepare("DELETE FROM ai_queue WHERE status IN ('done', 'failed') AND created_at < ?").run(before).changes);
  }

  private async rewordNews(target: string, payload: string | null): Promise<boolean> {
    if (!payload) return true;
    let p: { placeId: string; placeName: string; day: number; lines: string[] };
    try {
      p = JSON.parse(payload);
    } catch {
      return true;
    }
    if (!Array.isArray(p.lines) || !p.lines.length || p.lines.length > 8) return true;
    if (this.newsOverlay(p.placeId, p.day, p.lines)) return true;
    const res = await this.game.ai.call({
      feature: 'reword_news',
      playerId: null,
      adventurerId: null,
      tier: 'fast',
      system: [{ type: 'text', text: NAMING_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: `Reword today's news and rumours as told by people in ${p.placeName}: the same ${p.lines.length} lines, in the same order, one plain sentence or two each, under 200 characters, in the voice of the locals. Keep every name and number exactly. Do not add facts.\n${p.lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`,
        },
      ],
      maxTokens: 1200,
      schema: NEWS_SCHEMA as unknown as Record<string, unknown>,
    });
    if (!res.ok) return false;
    const out = parseJson(textOf(res.message)) as { lines?: unknown } | null;
    const got = Array.isArray(out?.lines) ? (out?.lines as unknown[]).map((l) => cleanProse(l, 220)) : [];
    if (got.length !== p.lines.length || got.some((l, i) => !l || !keepWords(p.lines[i]).every((k) => (l as string).includes(k)))) {
      console.warn(`[quest] reword news ${target}: dropped (missing facts, wrong count or empty)`);
      return false;
    }
    this.game.ctx.db
      .prepare('INSERT INTO news_text (place_id, day, lines, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(place_id, day) DO UPDATE SET lines = excluded.lines, created_at = excluded.created_at')
      .run(p.placeId, p.day, JSON.stringify({ src: linesHash(p.lines), lines: got }), this.nowIso());
    return true;
  }

  /** Board jobs with any reworded text applied. */
  overlay(jobs: Job[]): Job[] {
    const db = this.game.ctx.db;
    return jobs.map((j) => {
      const r = db.prepare('SELECT title, text FROM job_text WHERE job_id = ?').get(j.id) as { title: string; text: string } | undefined;
      return r ? { ...j, title: r.title, text: r.text, namedBy: 'dm' as const } : j;
    });
  }

  private async rewordJob(jobId: string, payload: string | null): Promise<boolean> {
    if (!payload) return true;
    let p: { title: string; text: string; type: string; board: string; target: Record<string, unknown>; danger: number };
    try {
      p = JSON.parse(payload);
    } catch {
      return true;
    }
    const db = this.game.ctx.db;
    if (db.prepare('SELECT 1 FROM job_text WHERE job_id = ?').get(jobId)) return true;
    // The facts the reworded text must keep: names and numbers.
    const keep = [p.target.destName, p.target.dungeonName, p.target.count, p.target.amount].filter((v) => v !== undefined && v !== null).map(String);
    const res = await this.game.ai.call({
      feature: 'reword_job',
      playerId: null,
      adventurerId: null,
      tier: 'fast',
      system: [{ type: 'text', text: NAMING_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: `Rewrite this ${p.type} notice on the quest board at ${p.board} (danger ${p.danger}) in the voice of whoever pinned it up. Keep every fact. It must still contain exactly: ${keep.join(', ') || 'nothing extra'}.\nTitle: ${p.title}\nText: ${p.text}\nReturn a title (under 60 characters) and text (under 240 characters).`,
        },
      ],
      maxTokens: 800,
      schema: JOB_SCHEMA as unknown as Record<string, unknown>,
    });
    if (!res.ok) return false;
    const out = parseJson(textOf(res.message)) as { title?: unknown; text?: unknown } | null;
    const title = cleanProse(out?.title, 60);
    const text = cleanProse(out?.text, 260);
    if (!title || !text || !keep.every((k) => text.includes(k) || title.includes(k))) {
      console.warn(`[quest] reword job ${jobId}: dropped (missing facts or empty)`);
      return false;
    }
    db.prepare('INSERT OR IGNORE INTO job_text (job_id, title, text, created_at) VALUES (?, ?, ?, ?)').run(jobId, title, text, this.nowIso());
    return true;
  }
}
