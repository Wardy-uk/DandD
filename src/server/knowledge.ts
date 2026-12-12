// Phase 5b: world truth and per-adventurer belief (spec "Knowledge: world
// truth vs discovery", decisions 1 to 7).
//
// FACTS are the world's truth: append-only, current when nothing supersedes
// them; canon facts are about a subject (an NPC, place, faction or arc),
// memory facts are what an NPC keeps about one adventurer. KNOWLEDGE is what
// ONE adventurer believes: a status (how sure they are, never whether it is
// true), a source and a time. A belief holds a world fact as worded, a heard
// lead (its text read from leads), or its own wording; its relation to the
// world is only ever an explicit link. Nothing here compares meanings.
//
// The separation is structural: every belief query is by adventurer id, and
// the player's payload is built from their own rows only, with no fact ids,
// no links and no hidden facts they never learnt.
import type { Adv, Game } from './game.ts';

export const SUBJECT_KINDS = ['npc', 'place', 'faction', 'arc'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];
export const STATUSES = ['known', 'suspected', 'rumour', 'claim', 'contradicted'] as const;
export type Status = (typeof STATUSES)[number];
export type SourceKind = 'seen' | 'npc' | 'adventurer' | 'heard' | 'hunch' | 'migration';
export interface Subject {
  kind: SubjectKind;
  ref: string;
}

export interface Fact {
  id: number;
  kind: 'canon' | 'memory';
  subjectKind: SubjectKind;
  subjectRef: string;
  aboutAdv: number | null;
  text: string;
  source: 'dm' | 'engine' | 'migration';
  createdAt: string;
  approx: boolean;
  advId: number | null;
  supersedes: number | null;
  reason: string | null;
  hidden: boolean;
}

/** One belief of one adventurer, with its words resolved (own text, the fact as worded, or the lead). */
export interface Belief {
  id: number;
  advId: number;
  status: Status;
  factId: number | null;
  leadId: number | null;
  /** The lead's place (for where a rumour points), when this is a heard lead. */
  leadPlaceId: string | null;
  text: string;
  sourceKind: SourceKind;
  sourceNpcId: number | null;
  sourceAdvId: number | null;
  placeId: string | null;
  learnedAt: string;
  changedAt: string | null;
  approx: boolean;
  priorStatus: Status | null;
  contradictedBy: string | null;
  contradictedAt: string | null;
}

/** What the What you know panel gets: words and times only. */
export interface KnowledgeLine {
  id: number;
  status: Status;
  text: string;
  /** "Seen", "Heard on the road", "Tamsin Reed said it"; for a contradicted line, what it was first ("Rumour, heard on the road"). */
  source: string;
  place: string | null;
  at: string;
  approx: boolean;
  contradicted: { by: string; at: string } | null;
  fresh: boolean;
}

interface FactRow {
  id: number;
  kind: 'canon' | 'memory';
  subject_kind: SubjectKind;
  subject_ref: string;
  about_adv: number | null;
  text: string;
  source: 'dm' | 'engine' | 'migration';
  created_at: string;
  approx_time: number;
  adv_id: number | null;
  supersedes: number | null;
  reason: string | null;
  hidden: number;
}

function fact(r: FactRow): Fact {
  return {
    id: Number(r.id),
    kind: r.kind,
    subjectKind: r.subject_kind,
    subjectRef: r.subject_ref,
    aboutAdv: r.about_adv === null ? null : Number(r.about_adv),
    text: r.text,
    source: r.source,
    createdAt: r.created_at,
    approx: Number(r.approx_time) === 1,
    advId: r.adv_id === null ? null : Number(r.adv_id),
    supersedes: r.supersedes === null ? null : Number(r.supersedes),
    reason: r.reason,
    hidden: Number(r.hidden) === 1,
  };
}

const BELIEF_SQL = `SELECT k.*, COALESCE(k.text, f.text, l.text) AS words, l.place_id AS lead_place
  FROM knowledge k LEFT JOIN facts f ON f.id = k.fact_id LEFT JOIN leads l ON l.id = k.lead_id`;

interface BeliefRow {
  id: number;
  adventurer_id: number;
  status: Status;
  fact_id: number | null;
  lead_id: number | null;
  lead_place: string | null;
  words: string;
  source_kind: SourceKind;
  source_npc_id: number | null;
  source_adv_id: number | null;
  place_id: string | null;
  learned_at: string;
  changed_at: string | null;
  approx_time: number;
  prior_status: Status | null;
  contradicted_by_text: string | null;
  contradicted_at: string | null;
}

function belief(r: BeliefRow): Belief {
  const n = (v: number | null): number | null => (v === null ? null : Number(v));
  return {
    id: Number(r.id),
    advId: Number(r.adventurer_id),
    status: r.status,
    factId: n(r.fact_id),
    leadId: n(r.lead_id),
    leadPlaceId: r.lead_place,
    text: r.words,
    sourceKind: r.source_kind,
    sourceNpcId: n(r.source_npc_id),
    sourceAdvId: n(r.source_adv_id),
    placeId: r.place_id,
    learnedAt: r.learned_at,
    changedAt: r.changed_at,
    approx: Number(r.approx_time) === 1,
    priorStatus: r.prior_status,
    contradictedBy: r.contradicted_by_text,
    contradictedAt: r.contradicted_at,
  };
}

const STATUS_WORD: Record<Status, string> = { known: 'Known', suspected: 'Suspected', rumour: 'Rumour', claim: 'Claim', contradicted: 'Contradicted' };

export class Knowledge {
  private game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  private nowIso(): string {
    return this.game.ctx.clock().toISOString();
  }

  // -------------------------------------------------------------------------
  // Facts: append-only. There is no update or delete path here (and the schema's triggers refuse one).

  addFact(f: { kind: 'canon' | 'memory'; subject: Subject; aboutAdv?: number | null; text: string; source: 'dm' | 'engine'; advId?: number | null; supersedes?: number | null; reason?: string | null; hidden?: boolean }): Fact {
    const id = Number(
      this.game.ctx.db
        .prepare('INSERT INTO facts (kind, subject_kind, subject_ref, about_adv, text, source, created_at, approx_time, adv_id, supersedes, reason, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)')
        .run(f.kind, f.subject.kind, f.subject.ref, f.aboutAdv ?? null, f.text, f.source, this.nowIso(), f.advId ?? null, f.supersedes ?? null, f.reason ?? null, f.hidden ? 1 : 0).lastInsertRowid,
    );
    return this.fact(id) as Fact;
  }

  fact(id: number): Fact | null {
    const r = this.game.ctx.db.prepare('SELECT * FROM facts WHERE id = ?').get(id) as FactRow | undefined;
    return r ? fact(r) : null;
  }

  /** The fact that superseded this one, if any (a fact with none is current). */
  supersededBy(id: number): Fact | null {
    const r = this.game.ctx.db.prepare('SELECT * FROM facts WHERE supersedes = ?').get(id) as FactRow | undefined;
    return r ? fact(r) : null;
  }

  /** Current canon facts about any of these subjects, oldest first: the open ones (hidden false) or the secret ones (hidden true). */
  current(subjects: readonly Subject[], hidden: boolean): Fact[] {
    if (!subjects.length) return [];
    const where = subjects.map(() => '(f.subject_kind = ? AND f.subject_ref = ?)').join(' OR ');
    const rows = this.game.ctx.db
      .prepare(`SELECT f.* FROM facts f WHERE f.kind = 'canon' AND f.hidden = ? AND (${where}) AND NOT EXISTS (SELECT 1 FROM facts s WHERE s.supersedes = f.id) ORDER BY f.id`)
      .all(hidden ? 1 : 0, ...subjects.flatMap((s) => [s.kind, s.ref])) as unknown as FactRow[];
    return rows.map(fact);
  }

  /**
   * SECRET DM FACTS for one adventurer's scene: hidden current facts about the
   * subjects in it, and nothing else. The single gate 5c will narrow by
   * mystery stage; in 5b every hidden fact about a subject here passes.
   */
  secretsFor(_adv: Adv, subjects: readonly Subject[]): Fact[] {
    return this.current(subjects, true);
  }

  /** What an NPC keeps about one adventurer, oldest first. Never capped in storage. */
  memories(npcId: number, advId: number): Fact[] {
    const rows = this.game.ctx.db
      .prepare("SELECT * FROM facts WHERE kind = 'memory' AND subject_kind = 'npc' AND subject_ref = ? AND about_adv = ? ORDER BY id")
      .all(String(npcId), advId) as unknown as FactRow[];
    return rows.map(fact);
  }

  /** An NPC remembers something about an adventurer: a memory fact (the DM's words, or the engine's). */
  remember(npcId: number, advId: number, text: string, source: 'dm' | 'engine'): Fact {
    return this.addFact({ kind: 'memory', subject: { kind: 'npc', ref: String(npcId) }, aboutAdv: advId, text, source, advId: source === 'dm' ? advId : null });
  }

  // -------------------------------------------------------------------------
  // Beliefs. Every read and write is for one adventurer.

  /** The lead ids this adventurer has heard. */
  heardLeadIds(advId: number): Set<number> {
    return new Set((this.game.ctx.db.prepare('SELECT lead_id FROM knowledge WHERE adventurer_id = ? AND lead_id IS NOT NULL').all(advId) as Array<{ lead_id: number }>).map((r) => Number(r.lead_id)));
  }

  /** A lead heard: a rumour that points at the lead (its words are never copied). False when already heard. */
  hearLead(advId: number, leadId: number, fromNpc: number | null): boolean {
    const r = this.game.ctx.db
      .prepare('INSERT OR IGNORE INTO knowledge (adventurer_id, status, lead_id, source_kind, source_npc_id, learned_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(advId, 'rumour', leadId, fromNpc === null ? 'heard' : 'npc', fromNpc, this.nowIso());
    const made = Number(r.changes) === 1;
    if (made) this.changed(advId);
    return made;
  }

  /** A new belief. Exactly one of factId or text. */
  learn(
    advId: number,
    b: { status: Exclude<Status, 'contradicted'>; factId?: number | null; text?: string | null; sourceKind: SourceKind; sourceNpcId?: number | null; sourceAdvId?: number | null; placeId?: string | null; relation?: { kind: 'affirms' | 'contradicts'; factId: number | null; field: string | null } | null },
  ): number {
    const rel = b.relation ?? null;
    const id = Number(
      this.game.ctx.db
        .prepare(
          `INSERT INTO knowledge (adventurer_id, status, fact_id, text, relation, rel_fact_id, rel_field, source_kind, source_npc_id, source_adv_id, place_id, learned_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(advId, b.status, b.factId ?? null, b.factId ? null : (b.text ?? null), rel?.kind ?? null, rel?.factId ?? null, rel?.field ?? null, b.sourceKind, b.sourceNpcId ?? null, b.sourceAdvId ?? null, b.placeId ?? null, this.nowIso()).lastInsertRowid,
    );
    this.changed(advId);
    return id;
  }

  /** Does this adventurer already hold this fact (in any status)? */
  holds(advId: number, factId: number): boolean {
    return this.game.ctx.db.prepare('SELECT 1 FROM knowledge WHERE adventurer_id = ? AND fact_id = ? LIMIT 1').get(advId, factId) !== undefined;
  }

  belief(id: number): Belief | null {
    const r = this.game.ctx.db.prepare(`${BELIEF_SQL} WHERE k.id = ?`).get(id) as BeliefRow | undefined;
    return r ? belief(r) : null;
  }

  /** Everything one adventurer believes, oldest first. */
  beliefs(advId: number): Belief[] {
    return (this.game.ctx.db.prepare(`${BELIEF_SQL} WHERE k.adventurer_id = ? ORDER BY COALESCE(k.changed_at, k.learned_at), k.id`).all(advId) as unknown as BeliefRow[]).map(belief);
  }

  /** A belief changes status. To 'contradicted' it keeps what it was and what contradicted it. */
  setStatus(id: number, status: Status, contradictedBy: string | null = null): void {
    const b = this.belief(id);
    if (!b) return;
    const now = this.nowIso();
    if (status === 'contradicted') {
      this.game.ctx.db.prepare('UPDATE knowledge SET status = ?, prior_status = ?, contradicted_by_text = ?, contradicted_at = ?, changed_at = ? WHERE id = ?').run(status, b.status, contradictedBy, now, now, id);
    } else this.game.ctx.db.prepare('UPDATE knowledge SET status = ?, changed_at = ? WHERE id = ?').run(status, now, id);
    this.changed(b.advId);
  }

  /** The beliefs of these adventurers that hold this fact and are not yet contradicted. */
  holding(advIds: readonly number[], factId: number): Belief[] {
    if (!advIds.length) return [];
    return (this.game.ctx.db
      .prepare(`${BELIEF_SQL} WHERE k.fact_id = ? AND k.status != 'contradicted' AND k.adventurer_id IN (${advIds.map(() => '?').join(',')})`)
      .all(factId, ...advIds) as unknown as BeliefRow[]).map(belief);
  }

  // -------------------------------------------------------------------------
  // The What you know panel and its badge.

  private seenAt(advId: number): string | null {
    const r = this.game.ctx.db.prepare('SELECT knowledge_seen_at FROM adventurers WHERE id = ?').get(advId) as { knowledge_seen_at: string | null } | undefined;
    return r?.knowledge_seen_at ?? null;
  }

  /** Lines learned or changed since the panel was last opened. */
  freshCount(advId: number): number {
    const seen = this.seenAt(advId);
    const r = this.game.ctx.db
      .prepare('SELECT COUNT(*) AS n FROM knowledge WHERE adventurer_id = ? AND (? IS NULL OR COALESCE(changed_at, learned_at) > ?)')
      .get(advId, seen, seen) as { n: number };
    return Number(r.n);
  }

  /** The panel was opened: nothing is new any more. */
  markSeen(advId: number): void {
    this.game.ctx.db.prepare('UPDATE adventurers SET knowledge_seen_at = ? WHERE id = ?').run(this.nowIso(), advId);
    this.changed(advId);
  }

  /** The ws nudge: the client refetches (and the badge shows the count). */
  private changed(advId: number): void {
    const a = this.game.adv(advId);
    if (a) this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'knowledge', advId, fresh: this.freshCount(advId) } });
  }

  /** One adventurer's beliefs for the panel: their own rows only, as words. */
  panel(advId: number): { lines: KnowledgeLine[]; fresh: number } {
    const a = this.game.adv(advId);
    const from = a ? this.game.worldPos(a) : { x: 0, y: 0 };
    const seen = this.seenAt(advId);
    const lines = this.beliefs(advId).map((b): KnowledgeLine => {
      const at = b.status === 'contradicted' ? b.learnedAt : (b.changedAt ?? b.learnedAt);
      const said = this.sourceWords(b);
      const placeId = b.placeId ?? b.leadPlaceId;
      const p = placeId ? this.game.placeInfo(placeId) : null;
      return {
        id: b.id,
        status: b.status,
        text: b.leadId !== null ? this.game.living.render(b.text, from) : b.text,
        source: b.status === 'contradicted' && b.priorStatus ? `${STATUS_WORD[b.priorStatus]}, ${said.charAt(0).toLowerCase()}${said.slice(1)}` : said,
        // A place nobody has found is never named.
        place: p ? (p.discovered ? p.name : null) : null,
        at,
        approx: b.approx,
        contradicted: b.status === 'contradicted' && b.contradictedAt ? { by: b.contradictedBy ?? 'something since says otherwise', at: b.contradictedAt } : null,
        fresh: seen === null || (b.changedAt ?? b.learnedAt) > seen,
      };
    });
    return { lines, fresh: lines.filter((l) => l.fresh).length };
  }

  /** Where a belief came from, in plain words (engine-made: names only). */
  sourceWords(b: Pick<Belief, 'sourceKind' | 'sourceNpcId' | 'sourceAdvId' | 'status' | 'priorStatus' | 'leadId'>): string {
    const status = b.status === 'contradicted' ? (b.priorStatus ?? 'rumour') : b.status;
    switch (b.sourceKind) {
      case 'seen':
        return 'Seen';
      case 'hunch':
        return 'Your own hunch';
      case 'npc': {
        const n = b.sourceNpcId !== null ? this.game.npcs.get(b.sourceNpcId) : null;
        const name = n?.name ?? 'Someone';
        return status === 'claim' ? `${name} said it` : `Heard from ${name}`;
      }
      case 'adventurer': {
        const name = b.sourceAdvId !== null ? (this.game.adv(b.sourceAdvId)?.name ?? this.advName(b.sourceAdvId)) : 'Someone';
        return `${name} said it`;
      }
      default:
        return b.leadId !== null ? 'Heard on the road' : 'Heard';
    }
  }

  private advName(id: number): string {
    const r = this.game.ctx.db.prepare('SELECT name FROM adventurers WHERE id = ?').get(id) as { name: string } | undefined;
    return r?.name ?? 'Someone';
  }

  // -------------------------------------------------------------------------
  // Canon refusals: refs and counts only (no prose), for the admin.

  refused(advId: number, tool: string, subject: Subject | null, field: string | null, conflictFactId: number | null): void {
    this.game.ctx.db
      .prepare('INSERT INTO canon_refusals (ts, adventurer_id, tool, subject_kind, subject_ref, field, conflict_fact_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(this.nowIso(), advId, tool, subject?.kind ?? null, subject?.ref ?? null, field, conflictFactId);
  }

  /** Counts by day, tool and field, and the latest refusals as refs. */
  refusals(limit = 50): { counts: Array<{ day: string; tool: string; field: string | null; n: number }>; recent: Array<{ ts: string; adventurerId: number | null; tool: string; subjectKind: string | null; subjectRef: string | null; field: string | null; conflictFactId: number | null }> } {
    const db = this.game.ctx.db;
    const counts = (db.prepare('SELECT substr(ts, 1, 10) AS day, tool, field, COUNT(*) AS n FROM canon_refusals GROUP BY day, tool, field ORDER BY day DESC, tool, field').all() as Array<{ day: string; tool: string; field: string | null; n: number }>).map((r) => ({ day: r.day, tool: r.tool, field: r.field, n: Number(r.n) }));
    const recent = (db.prepare('SELECT ts, adventurer_id, tool, subject_kind, subject_ref, field, conflict_fact_id FROM canon_refusals ORDER BY id DESC LIMIT ?').all(limit) as Array<{ ts: string; adventurer_id: number | null; tool: string; subject_kind: string | null; subject_ref: string | null; field: string | null; conflict_fact_id: number | null }>).map((r) => ({
      ts: r.ts,
      adventurerId: r.adventurer_id === null ? null : Number(r.adventurer_id),
      tool: r.tool,
      subjectKind: r.subject_kind,
      subjectRef: r.subject_ref,
      field: r.field,
      conflictFactId: r.conflict_fact_id === null ? null : Number(r.conflict_fact_id),
    }));
    return { counts, recent };
  }
}
