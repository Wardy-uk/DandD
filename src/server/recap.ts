// Phase 4b: "While you were away". An adventurer back after RECAP_GAP_MS or
// more gets one recap: what changed in their region and its neighbours, on
// their arcs, and what others did that touched them or their factions.
// Public facts only, in engine words (tokens rendered for the reader when
// read); the DM tells it in a few sentences when the budget is full and there
// is something worth telling. Shown once per return, until dismissed.
import { textOf } from '../ai/ai.ts';
import { BIG_MOMENT, DM_SYSTEM, RECAP_NOTE } from '../ai/prompts.ts';
import { cleanProse } from '../ai/validate.ts';
import { NEWS_KINDS, PRIVATE_KINDS } from '../rules/chronicle.ts';
import { RECAP_GAP_MS, RECAP_LINES_MAX } from '../rules/worldtick.ts';
import { flavourBand } from '../ai/bands.ts';
import { regionOfTile } from '../world/tiles.ts';
import { quoteInput } from './dm.ts';
import type { Game } from './game.ts';

/** Fewer lines than this are shown as they are: not worth a DM call. */
export const RECAP_NARRATE_MIN = 2;
/** An arc with less than this left is mentioned. */
const DEADLINE_SOON_MS = 2 * 86_400_000;

export interface RecapLine {
  kind: string;
  at: string;
  text: string;
}

export interface PublicRecap {
  id: number;
  since: string;
  lines: string[];
  narration: string | null;
  source: 'template' | 'pending' | 'dm';
}

interface RecapRow {
  id: number;
  adventurer_id: number;
  since: string;
  lines: string;
  narration: string | null;
  source: 'template' | 'pending' | 'dm';
}

export class Recaps {
  private game: Game;

  constructor(game: Game) {
    this.game = game;
    // A telling a restart cut short never lands: the list stands alone.
    game.ctx.db.prepare("UPDATE recaps SET source = 'template' WHERE source = 'pending'").run();
  }

  /** From attach: the adventurer came online. `lastSeenAt` is when they were last online. */
  onReturn(advId: number, lastSeenAt: string, now: number = this.game.ctx.clock().getTime()): void {
    const since = Date.parse(lastSeenAt);
    if (!Number.isFinite(since) || now - since < RECAP_GAP_MS) return;
    try {
      const lines = this.linesFor(advId, since, now);
      if (!lines.length) return; // nothing happened: no recap
      const a = this.game.adv(advId);
      if (!a) return;
      const db = this.game.ctx.db;
      // One recap per return: an older one not yet dismissed is replaced.
      db.prepare('UPDATE recaps SET dismissed_at = ? WHERE adventurer_id = ? AND dismissed_at IS NULL').run(new Date(now).toISOString(), advId);
      const narrate = lines.length >= RECAP_NARRATE_MIN && this.canNarrate(a.playerId, now);
      const id = Number(
        db
          .prepare('INSERT INTO recaps (adventurer_id, since, created_at, lines, source) VALUES (?, ?, ?, ?, ?)')
          .run(advId, new Date(since).toISOString(), new Date(now).toISOString(), JSON.stringify(lines), narrate ? 'pending' : 'template').lastInsertRowid,
      );
      this.push(advId, id);
      if (narrate) void this.narrate(advId, id);
    } catch (err) {
      console.error('[quest] recap not made:', err instanceof Error ? err.message : err);
    }
  }

  /** Narration only with the budget full and the player at a normal pace. */
  private canNarrate(playerId: number, now: number): boolean {
    const ai = this.game.ai;
    if (!ai.available()) return false;
    const b = ai.playerBudget(playerId, new Date(now));
    return b.band === 'full' && b.pace === 'normal';
  }

  /** The engine's list, newest last, at most RECAP_LINES_MAX (weightiest kept). */
  linesFor(advId: number, since: number, now: number): RecapLine[] {
    const a = this.game.adv(advId);
    if (!a) return [];
    const db = this.game.ctx.db;
    const pos = this.game.worldPos(a);
    const rx = regionOfTile(pos.x);
    const ry = regionOfTile(pos.y);
    const from = new Date(since).toISOString();
    const to = new Date(now).toISOString();
    const news = [...NEWS_KINDS];
    const nearby = db
      .prepare(`SELECT id, ts, kind, weight, text FROM world_events WHERE ts > ? AND ts <= ? AND rx BETWEEN ? AND ? AND ry BETWEEN ? AND ? AND kind IN (${news.map(() => '?').join(',')})`)
      .all(from, to, rx - 1, rx + 1, ry - 1, ry + 1, ...news) as Array<{ id: number; ts: string; kind: string; weight: number; text: string }>;
    // Facts about them, their arcs, and factions they have dealt with, anywhere.
    const arcs = db.prepare("SELECT id FROM arcs WHERE adventurer_id = ? UNION SELECT arc_id FROM arc_members WHERE adventurer_id = ? AND status = 'joined'").all(advId, advId) as Array<{ id: number }>;
    const factions = db.prepare('SELECT faction_id FROM standing WHERE adventurer_id = ? AND value != 0').all(advId) as Array<{ faction_id: string }>;
    const keys: Array<[string, string]> = [['adv', String(advId)], ...arcs.map((r): [string, string] => ['arc', String(r.id)]), ...factions.map((r): [string, string] => ['faction', r.faction_id])];
    const priv = [...PRIVATE_KINDS];
    const tagged = db
      .prepare(
        `SELECT DISTINCT e.id, e.ts, e.kind, e.weight, e.text FROM event_tags t JOIN world_events e ON e.id = t.event_id
         WHERE (${keys.map(() => '(t.kind = ? AND t.ref = ?)').join(' OR ')}) AND e.ts > ? AND e.ts <= ? AND e.kind NOT IN (${priv.map(() => '?').join(',')})`,
      )
      .all(...keys.flat(), from, to, ...priv) as Array<{ id: number; ts: string; kind: string; weight: number; text: string }>;
    const byId = new Map<number, { id: number; ts: string; kind: string; weight: number; text: string }>();
    for (const r of [...nearby, ...tagged]) byId.set(Number(r.id), r);
    let facts = [...byId.values()];
    if (facts.length > RECAP_LINES_MAX) facts = facts.sort((x, y) => Number(y.weight) - Number(x.weight) || y.ts.localeCompare(x.ts)).slice(0, RECAP_LINES_MAX);
    const lines: RecapLine[] = facts.sort((x, y) => x.ts.localeCompare(y.ts) || Number(x.id) - Number(y.id)).map((r) => ({ kind: r.kind, at: r.ts, text: r.text }));
    // Their live arcs running short (engine words).
    const soon = db
      .prepare(`SELECT id, deadline_at FROM arcs WHERE id IN (${arcs.map(() => '?').join(',') || 'NULL'}) AND status = 'active' AND deadline_at IS NOT NULL AND deadline_at > ? AND deadline_at <= ?`)
      .all(...arcs.map((r) => r.id), to, new Date(now + DEADLINE_SOON_MS).toISOString()) as Array<{ id: number; deadline_at: string }>;
    for (const r of soon) {
      const arc = this.game.arcs.get(Number(r.id));
      if (!arc || lines.length >= RECAP_LINES_MAX) continue;
      const hours = Math.max(1, Math.round((Date.parse(r.deadline_at) - now) / 3_600_000));
      lines.push({ kind: 'arc_deadline', at: to, text: `Time is short on ${this.game.arcs.labelOf(arc)}: about ${hours} hour${hours === 1 ? '' : 's'} left.` });
    }
    return lines;
  }

  private row(advId: number): RecapRow | null {
    const r = this.game.ctx.db.prepare('SELECT id, adventurer_id, since, lines, narration, source FROM recaps WHERE adventurer_id = ? AND dismissed_at IS NULL ORDER BY id DESC LIMIT 1').get(advId) as RecapRow | undefined;
    return r ?? null;
  }

  /** The adventurer's recap not yet dismissed, told from where they stand, or null. */
  current(advId: number): PublicRecap | null {
    const r = this.row(advId);
    const a = this.game.adv(advId);
    if (!r || !a) return null;
    const from = this.game.worldPos(a);
    const lines = (JSON.parse(r.lines) as RecapLine[]).map((l) => this.game.living.render(l.text, from));
    return { id: Number(r.id), since: r.since, lines, narration: r.narration, source: r.source };
  }

  /** Dismissed for good. False when there is no such recap of theirs open. */
  dismiss(advId: number, id: number): boolean {
    const now = this.game.ctx.clock().toISOString();
    return Number(this.game.ctx.db.prepare('UPDATE recaps SET dismissed_at = ? WHERE id = ? AND adventurer_id = ? AND dismissed_at IS NULL').run(now, id, advId).changes) > 0;
  }

  private push(advId: number, id: number): void {
    const a = this.game.adv(advId);
    const recap = this.current(advId);
    if (!a || !recap || recap.id !== id) return;
    this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'recap', advId, recap } });
  }

  /** One DM-tier call; on any failure the list stands alone. */
  private async narrate(advId: number, id: number): Promise<void> {
    const a = this.game.adv(advId);
    const r = this.row(advId);
    if (!a || !r || Number(r.id) !== id) return;
    const recap = this.current(advId);
    if (!recap) return;
    const pos = this.game.worldPos(a);
    let narration: string | null = null;
    try {
      const res = await this.game.ai.call({
        feature: 'recap',
        playerId: a.playerId,
        adventurerId: a.id,
        tier: 'dm',
        system: [
          { type: 'text', text: DM_SYSTEM, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: RECAP_NOTE },
        ],
        // Names are players' words: quoted the way the DM's prompt quotes them.
        messages: [
          {
            role: 'user',
            content: `Adventurer: ${quoteInput(a.name)}. Flavour band ${flavourBand(regionOfTile(pos.x), regionOfTile(pos.y))}.\nWhat changed while they were away, oldest first:\n${recap.lines.map((l) => `- ${quoteInput(l)}`).join('\n')}\n${BIG_MOMENT}`,
          },
        ],
        maxTokens: 900,
      });
      // Phase 5b: the recap is a big moment; the cap is a safety rail that never cuts its 8 sentences.
      if (res.ok) narration = cleanProse(textOf(res.message), 1600);
    } catch (err) {
      console.error('[quest] recap narration failed:', err instanceof Error ? err.message : err);
    }
    this.game.ctx.db.prepare('UPDATE recaps SET narration = ?, source = ? WHERE id = ?').run(narration, narration ? 'dm' : 'template', id);
    this.push(advId, id);
  }
}
