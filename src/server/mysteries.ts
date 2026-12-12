// Phase 5c: regional mysteries (spec "Mysteries (5c)", "5c decisions" 2 to 7;
// docs/brief-phase-5c.md). One primary mystery per region, centred on one
// existing settlement (never the start town), seeded by ONE planner-tier call
// with a schema, validated by the engine (src/rules/mysteries.ts), one retry
// with the reason codes, then the nightly run at most once a real day.
//
// The engine owns everything that can be checked: who has reached which
// stage (the gate in Knowledge.secretsFor reads it), which threads each
// adventurer has opened, escalation on world time under the world tick's
// guardrails, and the resolving condition. Prose lives in facts (hidden, with
// mystery_id and stage) and threads; nothing here logs or returns it to the
// admin (SPOILER RULE: counts, ids, kinds, stages and costs only).
import { textOf } from '../ai/ai.ts';
import { bandBrief } from '../ai/bands.ts';
import { responseCost } from '../ai/pricing.ts';
import { MYSTERY_SYSTEM } from '../ai/prompts.ts';
import { cleanProse, parseJson, validName } from '../ai/validate.ts';
import { gameDay, phaseOf, realAt } from '../rules/clock.ts';
import type { FightState } from '../rules/fight.ts';
import { SPECIES, groupsByKind, roamerFoes } from '../rules/life.ts';
import type { EntityKind } from '../rules/life.ts';
import { SEED_SCHEMA, SETTLED_KINDS, condKey, nextStageReached, normalise, stepDueAt, validateSeed } from '../rules/mysteries.ts';
import type { MysterySeed, NpcRef, SeedCands, SubjectRef, ValidSeed } from '../rules/mysteries.ts';
import type { CheckResult } from '../rules/talk.ts';
import { DIFFICULTY } from '../rules/tuning.ts';
import { regionDanger } from '../world/regions.ts';
import { isWalkable } from '../world/tiles.ts';
import { tx } from './db.ts';
import { placeOfPlane } from './dungeons.ts';
import type { Adv, Game } from './game.ts';
import type { Subject } from './knowledge.ts';
import { FOLK_RADIUS, npcLabel, npcProtected } from './npcs.ts';

/** The seed call's output cap (decision 7: about 16k tokens). */
export const SEED_MAX_TOKENS = 16_000;
/** A long call: the client's 90 s default would cut a 16k-token answer off. */
export const SEED_TIMEOUT_MS = 600_000;
/** A failed region tries again at most once a real day. */
export const RETRY_MS = 24 * 3_600_000;
/** The mystery tick does its work at most once a real minute (never in the What now tick). */
export const TICK_MS = 60_000;
export const FAILED_CHECK_NOTE = 'MYSTERY: this failed check touched the mystery and still moves it: give half a clue, a cost, or a mistaken impression, and note what they come to believe with note_knowledge as suspected (it may be wrong).';

export interface MysteryRow {
  id: number;
  rx: number;
  ry: number;
  placeId: string;
  status: 'active' | 'resolved';
  seededAt: string;
  model: string | null;
  firstContactAt: string | null;
  resolvedAt: string | null;
  resolvedBy: number | null;
  seed: MysterySeed;
}

interface Row {
  id: number;
  rx: number;
  ry: number;
  place_id: string;
  status: 'active' | 'resolved';
  seeded_at: string;
  model: string | null;
  first_contact_at: string | null;
  resolved_at: string | null;
  resolved_by: number | null;
  seed: string;
}

function row(r: Row): MysteryRow {
  return {
    id: Number(r.id),
    rx: Number(r.rx),
    ry: Number(r.ry),
    placeId: r.place_id,
    status: r.status,
    seededAt: r.seeded_at,
    model: r.model,
    firstContactAt: r.first_contact_at,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by === null ? null : Number(r.resolved_by),
    seed: JSON.parse(r.seed) as MysterySeed,
  };
}

/** One thread an adventurer has opened (the panel's and the scene's view). */
export interface OpenedThread {
  threadId: number;
  mysteryId: number;
  question: string;
  answerFactId: number | null;
  npcIds: number[];
  placeIds: string[];
  originPlaceId: string | null;
  openedAt: string;
  status: 'open' | 'answered';
  answeredAt: string | null;
}

export class Mysteries {
  private game: Game;
  private inFlight = new Set<string>();
  private pending = 0;
  private chain: Promise<void> = Promise.resolve();
  private lastTickAt = Number.NEGATIVE_INFINITY;
  /** Stages reached outside a DM turn (or mid-turn), waiting for this adventurer's turn to show them. */
  private reveals = new Map<number, Array<{ mysteryId: number; stage: number }>>();

  constructor(game: Game) {
    this.game = game;
    game.hooks.enterRegion.push((a, rx, ry) => this.onRegion(a, rx, ry));
    game.hooks.fightEnd.push((s) => this.onFightEnd(s));
  }

  private nowIso(): string {
    return this.game.ctx.clock().toISOString();
  }

  /** Resolves when no seed call is in flight (tests). */
  async idle(): Promise<void> {
    while (this.pending > 0) await this.chain;
  }

  private later(fn: () => Promise<void>): void {
    this.pending++;
    this.chain = this.chain
      .then(fn)
      .catch((err) => console.error('[quest] mystery work failed:', err instanceof Error ? err.stack : err))
      .finally(() => {
        this.pending--;
      });
  }

  // -------------------------------------------------------------------------
  // Reading.

  get(id: number): MysteryRow | null {
    const r = this.game.ctx.db.prepare('SELECT * FROM mysteries WHERE id = ?').get(id) as Row | undefined;
    return r ? row(r) : null;
  }

  /** The region's primary active mystery, if any. */
  active(rx: number, ry: number): MysteryRow | null {
    const r = this.game.ctx.db.prepare("SELECT * FROM mysteries WHERE rx = ? AND ry = ? AND status = 'active' AND owner_adv IS NULL").get(rx, ry) as Row | undefined;
    return r ? row(r) : null;
  }

  all(): MysteryRow[] {
    return (this.game.ctx.db.prepare('SELECT * FROM mysteries ORDER BY id').all() as unknown as Row[]).map(row);
  }

  /** How far this adventurer is into a mystery: 0 not met, 1 the hook seen, then each stage reached. */
  stageOf(advId: number, mysteryId: number): number {
    const r = this.game.ctx.db.prepare('SELECT stage FROM mystery_progress WHERE adventurer_id = ? AND mystery_id = ?').get(advId, mysteryId) as { stage: number } | undefined;
    return r ? Number(r.stage) : 0;
  }

  private progressOf(advId: number): Array<{ mysteryId: number; stage: number; met: string[] }> {
    return (this.game.ctx.db.prepare('SELECT mystery_id, stage, met FROM mystery_progress WHERE adventurer_id = ? AND stage >= 1 ORDER BY mystery_id').all(advId) as Array<{ mystery_id: number; stage: number; met: string }>).map((r) => ({
      mysteryId: Number(r.mystery_id),
      stage: Number(r.stage),
      met: JSON.parse(r.met) as string[],
    }));
  }

  /** Every thread this adventurer has opened, oldest first. */
  openedThreads(advId: number): OpenedThread[] {
    const rows = this.game.ctx.db
      .prepare(
        `SELECT t.id, t.mystery_id, t.question, t.answer_fact_id, t.npc_ids, t.place_ids, a.origin_place_id, a.opened_at, a.status, a.answered_at
         FROM adventurer_threads a JOIN mystery_threads t ON t.id = a.thread_id WHERE a.adventurer_id = ? ORDER BY a.opened_at, t.id`,
      )
      .all(advId) as Array<{ id: number; mystery_id: number; question: string; answer_fact_id: number | null; npc_ids: string; place_ids: string; origin_place_id: string | null; opened_at: string; status: 'open' | 'answered'; answered_at: string | null }>;
    return rows.map((r) => ({
      threadId: Number(r.id),
      mysteryId: Number(r.mystery_id),
      question: r.question,
      answerFactId: r.answer_fact_id === null ? null : Number(r.answer_fact_id),
      npcIds: JSON.parse(r.npc_ids) as number[],
      placeIds: JSON.parse(r.place_ids) as string[],
      originPlaceId: r.origin_place_id,
      openedAt: r.opened_at,
      status: r.status,
      answeredAt: r.answered_at,
    }));
  }

  /** Whether this adventurer has opened this thread. */
  hasThread(advId: number, threadId: number): boolean {
    return this.game.ctx.db.prepare('SELECT 1 FROM adventurer_threads WHERE adventurer_id = ? AND thread_id = ?').get(advId, threadId) !== undefined;
  }

  /** The thread a mystery fact bears on, if any. */
  threadOfFact(factId: number): number | null {
    const f = this.game.knowledge.fact(factId);
    if (!f || f.mysteryId === null) return null;
    const m = this.get(f.mysteryId);
    const t = m?.seed.factThreads[String(factId)];
    return t ?? (f.subjectKind === 'thread' ? Number(f.subjectRef) : null);
  }

  /** Mysteries this scene touches: its settlement is here, or one of its threads names this place or someone present. */
  private touching(placeId: string | null, npcIds: readonly number[]): Array<{ id: number; threads: Array<{ id: number; npcIds: number[]; placeIds: string[] }> }> {
    const db = this.game.ctx.db;
    const out: Array<{ id: number; threads: Array<{ id: number; npcIds: number[]; placeIds: string[] }> }> = [];
    for (const m of db.prepare('SELECT id, place_id FROM mysteries ORDER BY id').all() as Array<{ id: number; place_id: string }>) {
      const threads = (db.prepare('SELECT id, npc_ids, place_ids FROM mystery_threads WHERE mystery_id = ? ORDER BY idx').all(m.id) as Array<{ id: number; npc_ids: string; place_ids: string }>).map((t) => ({
        id: Number(t.id),
        npcIds: JSON.parse(t.npc_ids) as number[],
        placeIds: JSON.parse(t.place_ids) as string[],
      }));
      const here = placeId !== null && m.place_id === placeId;
      if (here || threads.some((t) => (placeId !== null && t.placeIds.includes(placeId)) || t.npcIds.some((n) => npcIds.includes(n)))) out.push({ id: Number(m.id), threads });
    }
    return out;
  }

  /** Thread subjects for a scene's canon and secrets (the gate still decides which facts pass). */
  threadSubjects(placeId: string | null, npcIds: readonly number[]): Subject[] {
    return this.touching(placeId, npcIds).flatMap((m) => m.threads.map((t) => ({ kind: 'thread' as const, ref: String(t.id) })));
  }

  /** This adventurer's opened threads touching the scene (all of a mystery's when they are in its settlement), with counts of their own rows. */
  sceneThreads(a: Adv, placeId: string | null, npcIds: readonly number[]): Array<{ id: number; question: string; found: number; guesses: number; nowhere: number; answered: boolean }> {
    const touched = new Map(this.touching(placeId, npcIds).map((m) => [m.id, m]));
    if (!touched.size) return [];
    const inTown = new Set(this.all().filter((m) => m.placeId === placeId).map((m) => m.id));
    return this.openedThreads(a.id)
      .filter((t) => touched.has(t.mysteryId) && (inTown.has(t.mysteryId) || (placeId !== null && t.placeIds.includes(placeId)) || t.npcIds.some((n) => npcIds.includes(n))))
      .map((t) => {
        const rows = this.game.ctx.db.prepare('SELECT status, source_kind, via FROM knowledge WHERE adventurer_id = ? AND thread_id = ?').all(a.id, t.threadId) as Array<{ status: string; source_kind: string; via: string | null }>;
        const guess = (r: { status: string; source_kind: string; via: string | null }): boolean => r.status === 'suspected' && (r.source_kind === 'hunch' || r.via === 'glimpse');
        return {
          id: t.threadId,
          question: t.question,
          found: rows.filter((r) => r.status !== 'contradicted' && !guess(r)).length,
          guesses: rows.filter(guess).length,
          nowhere: rows.filter((r) => r.status === 'contradicted').length,
          answered: t.status === 'answered',
        };
      });
  }

  /** The hook fact of a mystery (the gate decides who may be shown it). */
  hookFact(mysteryId: number): number | null {
    return this.get(mysteryId)?.seed.hookFactId ?? null;
  }

  /** Why a place is shut by a mystery's harm, or null. */
  shutReason(placeId: string): string | null {
    const r = this.game.ctx.db.prepare("SELECT 1 FROM mystery_harms WHERE kind = 'place_shuts' AND target_ref = ? AND applied_at IS NOT NULL AND undone_at IS NULL LIMIT 1").get(placeId);
    return r ? 'Shut. The doors are barred and nobody is trading or posting work.' : null;
  }

  // -------------------------------------------------------------------------
  // Seeding.

  private triedRecently(rx: number, ry: number): boolean {
    const since = new Date(this.game.ctx.clock().getTime() - RETRY_MS).toISOString();
    return this.game.ctx.db.prepare('SELECT 1 FROM mystery_attempts WHERE rx = ? AND ry = ? AND at > ? LIMIT 1').get(rx, ry, since) !== undefined;
  }

  private everSeeded(rx: number, ry: number): boolean {
    return this.game.ctx.db.prepare('SELECT 1 FROM mysteries WHERE rx = ? AND ry = ? LIMIT 1').get(rx, ry) !== undefined;
  }

  /** Entering a region that has never had a mystery seeds it (a failed one waits for the nightly run). */
  private onRegion(_a: Adv, rx: number, ry: number): void {
    if (!this.everSeeded(rx, ry) && !this.triedRecently(rx, ry)) this.seed(rx, ry);
  }

  /** At boot: the start region (the enterRegion hook never fires for it). */
  boot(): void {
    const p = this.game.ctx.db.prepare('SELECT rx, ry FROM places WHERE is_start = 1 LIMIT 1').get() as { rx: number; ry: number } | undefined;
    if (p && !this.everSeeded(p.rx, p.ry) && !this.triedRecently(p.rx, p.ry)) this.seed(Number(p.rx), Number(p.ry));
  }

  /**
   * The nightly run: a region with no active mystery whose seed failed (or
   * was skipped at the cap), or whose last mystery was resolved, tries again,
   * at most once a real day. A region nobody has entered since 5c is seeded
   * on entry (the start region at boot), not here.
   */
  nightly(regions: ReadonlyArray<{ rx: number; ry: number }>): void {
    const db = this.game.ctx.db;
    for (const r of regions) {
      const known = this.everSeeded(r.rx, r.ry) || db.prepare('SELECT 1 FROM mystery_attempts WHERE rx = ? AND ry = ? LIMIT 1').get(r.rx, r.ry) !== undefined;
      if (known && !this.active(r.rx, r.ry) && !this.triedRecently(r.rx, r.ry)) this.seed(r.rx, r.ry);
    }
  }

  /** What the validator checks against, and what the prompt lists. */
  candidates(rx: number, ry: number): { cands: SeedCands; places: Array<{ id: string; kind: string; name: string; discovered: boolean; start: boolean }>; npcs: Array<{ id: number; placeId: string; name: string; label: string; protected: boolean }> } {
    const db = this.game.ctx.db;
    const places = (db.prepare('SELECT id, kind, name, is_start, discovered_at FROM places WHERE rx = ? AND ry = ? ORDER BY id').all(rx, ry) as Array<{ id: string; kind: string; name: string; is_start: number; discovered_at: string | null }>).map((p) => ({
      id: p.id,
      kind: p.kind,
      name: p.name,
      discovered: p.discovered_at !== null,
      start: Number(p.is_start) === 1,
    }));
    // An undiscovered settlement gets its people now, so the seed builds on them.
    for (const p of places) if (SETTLED_KINDS.has(p.kind) && !p.start) this.game.npcs.ensure(p.id);
    const npcs = (db
      .prepare('SELECT n.id, n.place_id, n.name, n.role, n.traits FROM npcs n JOIN places p ON p.id = n.place_id WHERE p.rx = ? AND p.ry = ? AND n.alive = 1 AND n.missing_since IS NULL ORDER BY n.id')
      .all(rx, ry) as Array<{ id: number; place_id: string; name: string; role: string; traits: string }>).map((n) => {
      let title: string | undefined;
      try {
        title = (JSON.parse(n.traits) as { title?: string }).title;
      } catch {
        title = undefined;
      }
      return { id: Number(n.id), placeId: n.place_id, name: n.name, label: npcLabel({ role: n.role as never, traits: { title } }), protected: npcProtected(db, Number(n.id)) };
    });
    const danger = regionDanger(rx, ry);
    const species = [...groupsByKind(danger).keys()].filter((k) => SPECIES[k].hostile && k !== 'band') as string[];
    if (!species.includes('cultists')) species.push('cultists');
    const cands: SeedCands = {
      settlements: new Map(places.filter((p) => SETTLED_KINDS.has(p.kind)).map((p) => [p.id, { id: p.id, start: p.start }])),
      places: new Map(places.map((p) => [p.id, { id: p.id, kind: p.kind, start: p.start }])),
      npcs: new Map(npcs.map((n) => [n.id, { id: n.id, placeId: n.placeId, given: n.name.split(' ')[0], protected: n.protected }])),
      species: new Set(species),
    };
    return { cands, places, npcs };
  }

  /** The seed prompt: engine facts and ids only, never any player's words. */
  prompt(rx: number, ry: number, c: ReturnType<Mysteries['candidates']>): string {
    const g = this.game;
    const region = g.regions().find((r) => r.rx === rx && r.ry === ry);
    const band = bandBrief(rx, ry);
    const hist = g.naming.history(rx, ry);
    const towns = c.places.filter((p) => SETTLED_KINDS.has(p.kind) && !p.start);
    const placeName = (p: { id: string; name: string; discovered: boolean }): string => (p.discovered ? p.name : `${p.name} (nobody has found it: never name it in any text)`);
    const factions = g.factions.inRegion(rx, ry);
    return [
      `Region: ${region?.name ?? 'unnamed'} (${region?.theme ?? '?'}, danger ${regionDanger(rx, ry)} of 10). Flavour band ${band.band}: ${band.name}.`,
      hist.length ? `What people say about it: ${hist.join(' ')}` : '',
      'Settlements you may choose (id | name; settlement_id takes the bare id, any other field takes place:<id>). The start town is not offered and is never touched:',
      ...towns.map((p) => `- ${p.id} | ${placeName(p)}`),
      ...towns.flatMap((t) => {
        const ppl = c.npcs.filter((n) => n.placeId === t.id);
        return [`People of ${t.id} (ref | name | what they are | protected: never a harm target):`, ...ppl.map((n) => `- npc:${n.id} | ${n.name} | ${n.label} | ${n.protected ? 'protected' : '-'}`)];
      }),
      'Places of the region (ref | kind | name):',
      ...c.places.filter((p) => !p.start).map((p) => `- place:${p.id} | ${p.kind} | ${placeName(p)}`),
      factions.length ? 'Factions here (id | name | what they want):' : '',
      ...factions.map((f) => `- ${f.id} | ${f.name} | ${f.aims.join('; ')}`),
      `Species the engine can put at a place: ${[...c.cands.species].join(', ')}.`,
      'Write the mystery as JSON in the schema given.',
    ]
      .filter((l) => l !== '')
      .join('\n');
  }

  /**
   * One seed for a region with no active mystery: never two in flight, the AI
   * cap respected (no call when capped), one retry with the reason codes, then
   * no mystery yet (an attempt row and a log line, codes only).
   */
  seed(rx: number, ry: number): { ok: true } | { ok: false; error: string } {
    const key = `${rx},${ry}`;
    if (this.inFlight.has(key)) return { ok: false, error: 'in_flight' };
    if (this.active(rx, ry)) return { ok: false, error: 'active' };
    const ai = this.game.ai;
    if (!ai.available()) return { ok: false, error: 'no_ai' };
    if (ai.band() === 'capped') {
      // No call; the attempt row (cost 0) lets the nightly run try again a real day later.
      ai.skipped('mystery_seed', null, null);
      this.attempt(rx, ry, 1, false, ['capped'], 0);
      return { ok: false, error: 'capped' };
    }
    const c = this.candidates(rx, ry);
    if (![...c.cands.settlements.values()].some((s) => !s.start)) return { ok: false, error: 'no_settlement' };
    const prompt = this.prompt(rx, ry, c);
    this.inFlight.add(key);
    this.later(async () => {
      try {
        let codes: string[] = [];
        for (let attempt = 1; attempt <= 2; attempt++) {
          const text = codes.length ? `${prompt}\n\nYour previous answer was refused by the engine for these reasons (code@where): ${codes.join(', ')}. Fix every one and answer again in full.` : prompt;
          const res = await ai.call({
            feature: 'mystery_seed',
            playerId: null,
            adventurerId: null,
            tier: 'planner',
            system: [{ type: 'text', text: MYSTERY_SYSTEM, cache_control: { type: 'ephemeral' } }],
            messages: [{ role: 'user', content: text }],
            maxTokens: SEED_MAX_TOKENS,
            schema: SEED_SCHEMA,
            timeoutMs: SEED_TIMEOUT_MS,
          });
          if (!res.ok) {
            if (res.outcome !== 'skipped_budget') this.attempt(rx, ry, attempt, false, [res.outcome], 0);
            console.warn(`[quest] mystery seed ${key}: no call result (${res.outcome})`);
            return;
          }
          const model = typeof res.message.model === 'string' ? res.message.model : 'ai';
          const cost = responseCost(model, res.message.usage).usd;
          const v = res.message.stop_reason === 'max_tokens' ? { ok: false as const, why: ['cut_off'] } : validateSeed(parseJson(textOf(res.message)), this.candidates(rx, ry).cands, cleanProse, validName);
          if (!v.ok) {
            codes = v.why.slice(0, 30);
            this.attempt(rx, ry, attempt, false, codes, cost);
            console.warn(`[quest] mystery seed ${key} attempt ${attempt} refused: ${codes.join(', ')}`);
            continue;
          }
          if (this.active(rx, ry)) return;
          const id = this.insert(rx, ry, v.seed, model, cost, attempt);
          console.log(`[quest] mystery ${id} seeded in ${key} (attempt ${attempt}, $${cost.toFixed(3)})`);
          return;
        }
        console.warn(`[quest] mystery seed ${key}: no mystery yet; the region tries again at a nightly run`);
      } finally {
        this.inFlight.delete(key);
      }
    });
    return { ok: true };
  }

  private attempt(rx: number, ry: number, attempt: number, ok: boolean, why: string[], cost: number): void {
    this.game.ctx.db.prepare('INSERT INTO mystery_attempts (rx, ry, at, attempt, ok, why, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rx, ry, this.nowIso(), attempt, ok ? 1 : 0, why.length ? why.join(',') : null, cost);
  }

  /** A free walkable tile of the settlement within FOLK_RADIUS, nearest the centre first. */
  private freeSpot(cx: number, cy: number, taken: Set<string>): [number, number] {
    for (let d = 1; d <= FOLK_RADIUS; d++) {
      for (let dy = -d; dy <= d; dy++) {
        for (let dx = -d; dx <= d; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== d) continue;
          const x = cx + dx;
          const y = cy + dy;
          if (dx * dx + dy * dy <= FOLK_RADIUS * FOLK_RADIUS && isWalkable(this.game.terrainAt(x, y)) && !taken.has(`${x},${y}`)) return [x, y];
        }
      }
    }
    return [cx, cy];
  }

  /** Everything a valid seed makes, in ONE transaction: the mystery, its people, facts, threads, the ward and the attempt row. */
  private insert(rx: number, ry: number, v: ValidSeed, model: string, cost: number, attempt: number): number {
    const g = this.game;
    const db = g.ctx.db;
    const now = this.nowIso();
    const town = g.placeInfo(v.settlementId);
    if (!town) throw new Error('mystery settlement vanished');
    const id = tx(db, () => {
      const mid = Number(db.prepare("INSERT INTO mysteries (rx, ry, place_id, status, seeded_at, model, seed) VALUES (?, ?, ?, 'active', ?, ?, '{}')").run(rx, ry, v.settlementId, now, model).lastInsertRowid);
      // The people the seed adds: local or guard, named by the AI (named_by 'dm'), marked with the mystery.
      const existing = db.prepare('SELECT x, y, slot FROM npcs WHERE place_id = ?').all(v.settlementId) as Array<{ x: number; y: number; slot: number }>;
      const taken = new Set(existing.map((n) => `${n.x},${n.y}`));
      taken.add(`${town.x},${town.y}`);
      let slot = existing.reduce((m, n) => Math.max(m, Number(n.slot)), -1) + 1;
      const newIds = new Map<string, number>();
      for (const p of v.newPeople) {
        const [x, y] = this.freeSpot(town.x, town.y, taken);
        taken.add(`${x},${y}`);
        const nid = Number(
          db
            .prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, traits, x, y, created_at, mystery_id) VALUES (?, ?, ?, ?, 'dm', ?, ?, ?, ?, ?)")
            .run(v.settlementId, slot++, p.role, p.name, JSON.stringify({ ...(p.manner ? { manner: p.manner } : {}), title: p.title }), x, y, now, mid).lastInsertRowid,
        );
        newIds.set(p.key, nid);
      }
      const npcId = (r: NpcRef): number => (r.k === 'npc' ? r.id : (newIds.get(r.key) as number));
      const threadIds = new Map<string, number>();
      v.threads.forEach((t, i) => {
        const tid = Number(
          db
            .prepare('INSERT INTO mystery_threads (mystery_id, idx, question, opens_at, npc_ids, place_ids) VALUES (?, ?, ?, ?, ?, ?)')
            .run(mid, i, t.question, t.opensAt, JSON.stringify(t.people.map(npcId)), JSON.stringify(t.places)).lastInsertRowid,
        );
        threadIds.set(t.key, tid);
      });
      const subject = (r: SubjectRef): Subject => (r.k === 'place' ? { kind: 'place', ref: r.id } : r.k === 'thread' ? { kind: 'thread', ref: String(threadIds.get(r.key)) } : { kind: 'npc', ref: String(npcId(r)) });
      const hook = g.knowledge.addFact({ kind: 'canon', subject: subject(v.hook.about), text: v.hook.text, source: 'dm', hidden: true, mysteryId: mid, stage: 1 });
      // The ward is open canon (the settlement relies on it): an engine fact the ward_fails harm supersedes.
      const ward = v.ward ? g.knowledge.addFact({ kind: 'canon', subject: { kind: 'place', ref: v.settlementId }, text: v.ward, source: 'engine' }) : null;
      const factIds = new Map<string, number>();
      for (const f of v.facts) factIds.set(f.key, g.knowledge.addFact({ kind: 'canon', subject: subject(f.about), text: f.text, source: 'dm', hidden: true, mysteryId: mid, stage: f.stage }).id);
      for (const t of v.threads) db.prepare('UPDATE mystery_threads SET answer_fact_id = ? WHERE id = ?').run(factIds.get(t.answer) as number, threadIds.get(t.key) as number);
      const seed = normalise(v, { npc: npcId, fact: (k) => factIds.get(k) as number, thread: (k) => threadIds.get(k) as number, hookFactId: hook.id, wardFactId: ward?.id ?? null });
      db.prepare('UPDATE mysteries SET seed = ? WHERE id = ?').run(JSON.stringify(seed), mid);
      this.attempt(rx, ry, attempt, true, [], cost);
      return mid;
    });
    g.emit({ to: 'all', msg: { t: 'npcs', placeId: v.settlementId, npcs: g.npcs.publicAt(v.settlementId) } });
    return id;
  }

  // -------------------------------------------------------------------------
  // First contact, stages and threads.

  /** Opens the threads of a mystery up to this stage for this adventurer (origin place and time recorded). */
  private openThreads(advId: number, mysteryId: number, stage: number, originPlaceId: string | null): number {
    const r = this.game.ctx.db
      .prepare('INSERT OR IGNORE INTO adventurer_threads (adventurer_id, thread_id, opened_at, origin_place_id) SELECT ?, id, ?, ? FROM mystery_threads WHERE mystery_id = ? AND opens_at <= ?')
      .run(advId, this.nowIso(), originPlaceId, mysteryId, stage);
    const n = Number(r.changes);
    if (n) this.game.knowledge.touched(advId);
    return n;
  }

  /** An adventurer walks into the hook: stage 1, threads of stage 1 open, the mystery's escalation clock starts with the first ever. */
  private firstContact(a: Adv, m: MysteryRow, placeId: string): void {
    const db = this.game.ctx.db;
    const now = this.nowIso();
    tx(db, () => {
      db.prepare(
        `INSERT INTO mystery_progress (adventurer_id, mystery_id, stage, stage_at, first_contact_at) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT(adventurer_id, mystery_id) DO UPDATE SET stage = 1, stage_at = excluded.stage_at, first_contact_at = COALESCE(first_contact_at, excluded.first_contact_at) WHERE stage = 0`,
      ).run(a.id, m.id, now, now);
      db.prepare('UPDATE mysteries SET first_contact_at = ? WHERE id = ? AND first_contact_at IS NULL').run(now, m.id);
    });
    this.openThreads(a.id, m.id, 1, placeId);
  }

  /**
   * Arriving somewhere (the DM's arrival path calls this BEFORE it builds the
   * scene): a missing person found here, a mystery's foe waiting here, first
   * contact at a mystery's settlement (returns that mystery's id: the arrival
   * is its hook), then the stage routes.
   */
  arrive(a: Adv, placeId: string): number | null {
    if (!a.char) return null;
    this.findMissing(a, placeId);
    this.ambush(a, placeId);
    let hook: number | null = null;
    const r = this.game.ctx.db.prepare("SELECT * FROM mysteries WHERE place_id = ? AND status = 'active' ORDER BY id LIMIT 1").get(placeId) as Row | undefined;
    if (r && this.stageOf(a.id, Number(r.id)) === 0) {
      this.firstContact(a, row(r), placeId);
      hook = Number(r.id);
    }
    this.evaluate(a);
    return hook;
  }

  private routeState(a: Adv, m: MysteryRow, met: readonly string[]): Parameters<typeof nextStageReached>[2] {
    const db = this.game.ctx.db;
    return {
      holdsClue: (factId) => db.prepare("SELECT 1 FROM knowledge WHERE adventurer_id = ? AND fact_id = ? AND status != 'contradicted' LIMIT 1").get(a.id, factId) !== undefined,
      placeId: this.game.localPlace(a)?.id ?? placeOfPlane(a.plane),
      phase: phaseOf(this.game.gameNow()),
      disposition: (npcId) => this.game.npcs.relation(npcId, a.id).disposition,
      met: (key) => met.includes(key),
      stepHappened: (step) => db.prepare('SELECT 1 FROM mystery_harms WHERE mystery_id = ? AND step_idx = ? AND applied_at IS NOT NULL').get(m.id, step) !== undefined,
    };
  }

  /**
   * The engine's stage check for one adventurer: any route of the next stage
   * whose conditions all hold moves them on (and on again if the next holds
   * too). New threads open; the reveal waits for their DM turn. Answered
   * threads and an npc_returned resolution are checked here too.
   */
  evaluate(a: Adv): Array<{ mysteryId: number; stage: number }> {
    const out: Array<{ mysteryId: number; stage: number }> = [];
    for (const p of this.progressOf(a.id)) {
      const m = this.get(p.mysteryId);
      if (!m) continue;
      let stage = p.stage;
      const st = this.routeState(a, m, p.met);
      while (stage < m.seed.final && nextStageReached(m.seed, stage, st)) stage++;
      if (stage > p.stage) {
        this.game.ctx.db.prepare('UPDATE mystery_progress SET stage = ?, stage_at = ? WHERE adventurer_id = ? AND mystery_id = ?').run(stage, this.nowIso(), a.id, m.id);
        this.openThreads(a.id, m.id, stage, this.game.localPlace(a)?.id ?? null);
        out.push({ mysteryId: m.id, stage });
        const list = this.reveals.get(a.id) ?? [];
        list.push({ mysteryId: m.id, stage });
        this.reveals.set(a.id, list);
      }
      if (m.status === 'active' && stage >= m.seed.final && m.seed.resolution.k === 'npc_returned' && this.returned(m, m.seed.resolution.npc)) this.resolve(m, a);
    }
    this.answerThreads(a.id);
    return out;
  }

  /** Stages reached since this adventurer's DM last heard (taken once). */
  takeReveals(advId: number): Array<{ mysteryId: number; stage: number }> {
    const r = this.reveals.get(advId) ?? [];
    this.reveals.delete(advId);
    return r;
  }

  /** A thread is answered when the adventurer holds its answer fact as known (learned through the gate). */
  private answerThreads(advId: number): void {
    const r = this.game.ctx.db
      .prepare(
        `UPDATE adventurer_threads SET status = 'answered', answered_at = ? WHERE adventurer_id = ? AND status = 'open'
         AND thread_id IN (SELECT t.id FROM mystery_threads t JOIN knowledge k ON k.fact_id = t.answer_fact_id WHERE k.adventurer_id = ? AND k.status = 'known')`,
      )
      .run(this.nowIso(), advId, advId);
    if (Number(r.changes)) this.game.knowledge.touched(advId);
  }

  private addMet(advId: number, mysteryId: number, key: string): void {
    const r = this.game.ctx.db.prepare('SELECT met FROM mystery_progress WHERE adventurer_id = ? AND mystery_id = ?').get(advId, mysteryId) as { met: string } | undefined;
    if (!r) return;
    const met = JSON.parse(r.met) as string[];
    if (met.includes(key)) return;
    met.push(key);
    this.game.ctx.db.prepare('UPDATE mystery_progress SET met = ? WHERE adventurer_id = ? AND mystery_id = ?').run(JSON.stringify(met), advId, mysteryId);
  }

  /** Whether a check (or the resolving check) is the one a condition names: stat, skill if named, where. */
  private checkMatches(q: { stat: string; skill: string | null; placeId: string | null; npc?: number | null }, r: CheckResult, here: string | null, npcId: number | null): boolean {
    if (q.stat !== r.stat || (q.skill !== null && q.skill !== r.skill)) return false;
    if (q.placeId !== null && q.placeId !== here) return false;
    if (q.npc !== undefined && q.npc !== null) {
      const n = this.game.npcs.get(q.npc);
      if (!n || !n.alive || n.missing || (npcId !== null && npcId !== q.npc) || n.placeId === null || n.placeId !== here) return false;
    }
    return true;
  }

  /**
   * A check the DM asked for (request_check): a passed one meets the route
   * conditions it matches (at or above their difficulty); a failed one that
   * matches still moves (the note tells the DM how); the resolving check; and
   * a natural 20 at a mystery's settlement grants a glimpse. Returns lines for
   * the tool result and whether the turn becomes a big moment.
   */
  onCheck(st: { speaker: Adv; placeId: string | null; members?: readonly Adv[] }, r: CheckResult, npcId: number | null): { lines: string[]; big: boolean } {
    const a = st.speaker;
    const here = st.placeId;
    const lines: string[] = [];
    let big = false;
    for (const p of this.progressOf(a.id)) {
      const m = this.get(p.mysteryId);
      if (!m) continue;
      if (p.stage < m.seed.final) {
        const to = p.stage + 1;
        let failed = false;
        m.seed.routes[to - 2].forEach((route, ri) =>
          route.forEach((q, ci) => {
            if (q.k !== 'check' || !this.checkMatches(q, r, here, npcId)) return;
            if (r.passed && r.dc >= DIFFICULTY[q.dc]) this.addMet(a.id, m.id, condKey(to, ri, ci));
            else failed = true;
          }),
        );
        if (failed && !r.passed && !lines.includes(FAILED_CHECK_NOTE)) lines.push(FAILED_CHECK_NOTE);
      }
      // The resolving check: theirs, or their table's when someone at it has reached the last stage.
      const res = m.seed.resolution;
      const resolver = p.stage >= m.seed.final ? a : (st.members ?? []).find((x) => this.stageOf(x.id, m.id) >= m.seed.final);
      if (m.status === 'active' && resolver && res.k === 'check_at' && r.passed && r.dc >= DIFFICULTY[res.dc] && this.checkMatches({ ...res, npc: null }, r, here, npcId)) this.resolve(m, resolver);
      // A natural 20 at the settlement: one fact of the next stage, as a vision, never a stage.
      if (r.kept === 20 && here === m.placeId && p.stage >= 1 && p.stage < m.seed.final) {
        const g = this.glimpse(a, m, here);
        if (g) {
          lines.push(g);
          big = true;
        }
      }
    }
    this.evaluate(a);
    return { lines, big };
  }

  /**
   * A natural 20's glimpse: the seed's impression of one fact of the next
   * stage (Nick's rule: never the fact's wording). A fact with no glimpse
   * wording is never glimpsed. The row is their own suspicion in the
   * glimpse's words, linked to the fact so it is not glimpsed twice.
   */
  private glimpse(a: Adv, m: MysteryRow, here: string): string | null {
    const words = m.seed.glimpses ?? {};
    const opened = new Set(this.openedThreads(a.id).filter((t) => t.mysteryId === m.id).map((t) => t.threadId));
    const threadOf = (factId: number, subjectKind: string, subjectRef: string): number | null => m.seed.factThreads[String(factId)] ?? (subjectKind === 'thread' ? Number(subjectRef) : null);
    const f = this.game.knowledge.glimpseFor(
      a,
      m.id,
      (x) => {
        const t = threadOf(x.id, x.subjectKind, x.subjectRef);
        return t !== null && opened.has(t);
      },
      (x) => typeof words[String(x.id)] === 'string' && words[String(x.id)] !== '',
    );
    if (!f) return null;
    const text = words[String(f.id)];
    const thread = threadOf(f.id, f.subjectKind, f.subjectRef) ?? [...opened][0] ?? null;
    if (thread !== null && !opened.has(thread)) {
      this.game.ctx.db.prepare('INSERT OR IGNORE INTO adventurer_threads (adventurer_id, thread_id, opened_at, origin_place_id) VALUES (?, ?, ?, ?)').run(a.id, thread, this.nowIso(), here);
    }
    this.game.knowledge.learn(a.id, { status: 'suspected', text, sourceKind: 'hunch', placeId: here, relation: { kind: 'affirms', factId: f.id, field: null }, threadId: thread, via: 'glimpse' });
    return `GLIMPSE (a natural 20 here: give exactly this as a fleeting vision or a sudden feeling, in your own words, never as fact and never explained; it moves nothing on): ${text.replace(/[\u0000-\u001f\u007f]+/g, ' ')}`;
  }

  // -------------------------------------------------------------------------
  // Escalation, on world time.

  /** From the game tick: escalation and the stage routes (place and phase), at most once a real minute. */
  tick(now: number): void {
    if (now - this.lastTickAt < TICK_MS) return;
    this.lastTickAt = now;
    try {
      if (!this.game.worldTick.paused) for (const m of this.all()) if (m.status === 'active') this.escalate(m, now);
      const ids = (this.game.ctx.db.prepare('SELECT DISTINCT adventurer_id FROM mystery_progress WHERE stage >= 1').all() as Array<{ adventurer_id: number }>).map((r) => Number(r.adventurer_id));
      for (const id of ids) {
        const a = this.game.adv(id);
        if (a) this.evaluate(a);
      }
    } catch (err) {
      console.error('[quest] mystery tick failed:', err instanceof Error ? err.stack : err);
    }
  }

  /** When the next step of a mystery falls due (game ms and real ms), or null. */
  nextStep(m: MysteryRow): { step: number; kind: string; dueGame: number; dueAt: number } | null {
    if (m.status !== 'active' || !m.firstContactAt) return null;
    const done = new Set((this.game.ctx.db.prepare('SELECT step_idx FROM mystery_harms WHERE mystery_id = ?').all(m.id) as Array<{ step_idx: number }>).map((r) => Number(r.step_idx)));
    const i = m.seed.steps.findIndex((_, j) => !done.has(j));
    if (i < 0) return null;
    const step = m.seed.steps[i];
    const dueGame = stepDueAt(step, this.game.gameNow(Date.parse(m.firstContactAt)));
    return { step: i, kind: step.harm.k, dueGame, dueAt: realAt(this.game.clockEpoch, dueGame) };
  }

  /** Steps in order, only after first contact, at most one applied per game day; `unless` and the guardrails skip a step for good. */
  private escalate(m: MysteryRow, now: number): void {
    const next = this.nextStep(m);
    if (!next) return;
    const db = this.game.ctx.db;
    const gNow = this.game.gameNow(now);
    if (gNow < next.dueGame) return;
    const last = db.prepare('SELECT MAX(applied_at) AS t FROM mystery_harms WHERE mystery_id = ? AND applied_at IS NOT NULL').get(m.id) as { t: string | null };
    if (last.t && gameDay(this.game.gameNow(Date.parse(last.t))) === gameDay(gNow)) return;
    const step = m.seed.steps[next.step];
    const skip = (why: 'unless' | 'protected'): void => {
      db.prepare('INSERT INTO mystery_harms (mystery_id, step_idx, kind, skipped) VALUES (?, ?, ?, ?)').run(m.id, next.step, step.harm.k, why);
    };
    const top = db.prepare('SELECT MAX(stage) AS s FROM mystery_progress WHERE mystery_id = ?').get(m.id) as { s: number | null };
    if (step.unless !== null && (top.s ?? 0) >= step.unless) return skip('unless');
    if (step.harm.k === 'npc_missing') {
      const n = this.game.npcs.get(step.harm.npc);
      // Re-checked now: an arc may need them by now, or they died.
      if (!n || !n.alive || n.missing || npcProtected(db, n.id)) return skip('protected');
    }
    this.apply(m, next.step, now);
  }

  private apply(m: MysteryRow, idx: number, now: number): void {
    const g = this.game;
    const db = g.ctx.db;
    const step = m.seed.steps[idx];
    const h = step.harm;
    const iso = new Date(now).toISOString();
    const town = g.placeInfo(m.placeId);
    let target: string | null = null;
    tx(db, () => {
      switch (h.k) {
        case 'npc_missing': {
          const n = g.npcs.get(h.npc);
          if (!n) return;
          target = String(n.id);
          db.prepare('UPDATE npcs SET missing_since = ?, missing_mystery = ? WHERE id = ?').run(iso, m.id, n.id);
          g.knowledge.addFact({ kind: 'canon', subject: { kind: 'npc', ref: String(n.id) }, text: `${n.name} the ${npcLabel(n)} has gone missing.`, source: 'engine' });
          g.chronicle.write('mystery', town?.x ?? 0, town?.y ?? 0, m.placeId, `${n.name} has gone missing from {place:${m.placeId}}.`, [{ kind: 'npc', ref: String(n.id) }, { kind: 'place', ref: m.placeId }], {}, now);
          break;
        }
        case 'ward_fails': {
          const head = m.seed.wardFactId === null ? null : this.head(m.seed.wardFactId);
          if (!head) return;
          target = m.placeId;
          g.knowledge.addFact({ kind: 'canon', subject: { kind: 'place', ref: m.placeId }, text: 'The ward here has failed.', source: 'engine', supersedes: head, reason: 'the ward failed' });
          g.chronicle.write('mystery', town?.x ?? 0, town?.y ?? 0, m.placeId, `The ward on {place:${m.placeId}} has failed.`, [{ kind: 'place', ref: m.placeId }], {}, now);
          break;
        }
        case 'place_shuts': {
          const p = g.placeInfo(h.placeId);
          target = h.placeId;
          g.knowledge.addFact({ kind: 'canon', subject: { kind: 'place', ref: h.placeId }, text: 'It has shut its doors: nobody is trading or posting work.', source: 'engine' });
          g.chronicle.write('mystery', p?.x ?? 0, p?.y ?? 0, h.placeId, '{place:' + h.placeId + '} has shut its doors.', [{ kind: 'place', ref: h.placeId }], {}, now);
          break;
        }
        case 'danger_near': {
          const p = g.placeInfo(h.placeId);
          target = h.placeId;
          const label = SPECIES[h.species as EntityKind]?.label ?? h.species;
          g.knowledge.addFact({ kind: 'canon', subject: { kind: 'place', ref: h.placeId }, text: `Something dangerous waits here: ${label}.`, source: 'engine' });
          g.chronicle.write('mystery', p?.x ?? 0, p?.y ?? 0, h.placeId, `${label} have been seen at {place:${h.placeId}}.`, [{ kind: 'place', ref: h.placeId }], {}, now);
          break;
        }
      }
      db.prepare('INSERT INTO mystery_harms (mystery_id, step_idx, kind, target_ref, applied_at) VALUES (?, ?, ?, ?, ?)').run(m.id, idx, h.k, target, iso);
    });
    console.log(`[quest] mystery ${m.id} step ${idx} (${h.k}) applied`);
    this.nudge(m.placeId, now);
  }

  /** The ws nudge after the world changed: the place's people, and the living view (shut places). */
  private nudge(placeId: string, now: number): void {
    this.game.emit({ to: 'all', msg: { t: 'npcs', placeId, npcs: this.game.npcs.publicAt(placeId) } });
    this.game.living.broadcast(now, true);
  }

  /** The current fact at the end of a supersede chain. */
  private head(factId: number): number {
    let id = factId;
    for (let i = 0; i < 100; i++) {
      const next = this.game.knowledge.supersededBy(id);
      if (!next) return id;
      id = next.id;
    }
    return id;
  }

  /** A missing person is found when someone at the stage that reveals where (or later) arrives where they are held. */
  private findMissing(a: Adv, placeId: string): void {
    for (const m of this.all()) {
      m.seed.steps.forEach((s, idx) => {
        if (s.harm.k !== 'npc_missing' || s.harm.heldAt !== placeId || this.stageOf(a.id, m.id) < s.harm.revealStage) return;
        const h = this.game.ctx.db.prepare('SELECT id FROM mystery_harms WHERE mystery_id = ? AND step_idx = ? AND applied_at IS NOT NULL AND undone_at IS NULL').get(m.id, idx) as { id: number } | undefined;
        if (!h) return;
        this.bringBack(m, Number(h.id), s.harm.npc, a);
      });
    }
  }

  private bringBack(m: MysteryRow, harmId: number, npcId: number, by: Adv | null): void {
    const g = this.game;
    const db = g.ctx.db;
    const n = g.npcs.get(npcId);
    const now = g.ctx.clock().getTime();
    tx(db, () => {
      db.prepare('UPDATE npcs SET missing_since = NULL, missing_mystery = NULL WHERE id = ?').run(npcId);
      db.prepare('UPDATE mystery_harms SET undone_at = ? WHERE id = ?').run(new Date(now).toISOString(), harmId);
      if (n) g.knowledge.addFact({ kind: 'canon', subject: { kind: 'npc', ref: String(n.id) }, text: `${n.name} is back.`, source: 'engine' });
    });
    if (n) {
      const town = g.placeInfo(m.placeId);
      g.chronicle.write('mystery', town?.x ?? 0, town?.y ?? 0, m.placeId, by ? `${n.name} was found by ${by.name}.` : `${n.name} is back in {place:${m.placeId}}.`, [{ kind: 'npc', ref: String(n.id) }, { kind: 'place', ref: m.placeId }, ...(by ? [{ kind: 'adv' as const, ref: String(by.id) }] : [])], {}, now);
      if (by) g.dm.addLine([by], 'system', null, `You found ${n.name}.`, g.localPlace(by)?.id ?? null);
    }
    this.nudge(m.placeId, now);
  }

  /** Whether an npc_returned condition holds: the step that took them was undone, or skipped for good. */
  private returned(m: MysteryRow, npcId: number): boolean {
    const idx = m.seed.steps.findIndex((s) => s.harm.k === 'npc_missing' && s.harm.npc === npcId);
    if (idx < 0) return false;
    const h = this.game.ctx.db.prepare('SELECT applied_at, skipped, undone_at FROM mystery_harms WHERE mystery_id = ? AND step_idx = ?').get(m.id, idx) as { applied_at: string | null; skipped: string | null; undone_at: string | null } | undefined;
    return !!h && (h.skipped !== null || h.undone_at !== null);
  }

  /** A mystery's foe waiting here (a danger step's, or the resolving foe for someone at the last stage) attacks, as an arc's does. */
  private ambush(a: Adv, placeId: string): void {
    if (a.fightId !== null || !a.char || this.game.settlementAt(a)) return;
    const p = this.game.placeInfo(placeId);
    if (!p) return;
    const db = this.game.ctx.db;
    for (const m of this.all()) {
      if (m.status !== 'active') continue;
      let species: string | null = null;
      let step = -2;
      m.seed.steps.forEach((s, idx) => {
        if (species || s.harm.k !== 'danger_near' || s.harm.placeId !== placeId) return;
        if (db.prepare('SELECT 1 FROM mystery_harms WHERE mystery_id = ? AND step_idx = ? AND applied_at IS NOT NULL AND undone_at IS NULL').get(m.id, idx)) {
          species = s.harm.species;
          step = idx;
        }
      });
      const res = m.seed.resolution;
      if (!species && res.k === 'defeat_at' && res.placeId === placeId && this.stageOf(a.id, m.id) >= m.seed.final) {
        species = res.species;
        step = -1;
      }
      if (!species) continue;
      const danger = regionDanger(m.rx, m.ry);
      const foes = SPECIES[species as EntityKind] ? roamerFoes(this.game.rng, species as EntityKind, danger) : [];
      if (!foes.length) continue;
      const all = step === -1 ? [...foes, foes[0]] : foes;
      if (this.game.fights.startRoamFight(a, p.x, p.y, all, danger, { kind: 'mystery', mysteryId: m.id, step })) {
        this.game.dm.addLine([a], 'system', null, `Something was waiting at ${p.name}: ${SPECIES[species as EntityKind].label}.`, p.id);
        return;
      }
    }
  }

  /** A mystery's foe beaten: a danger step is undone; the resolving foe resolves it for a hero at the last stage. */
  private onFightEnd(s: FightState): void {
    if (s.source.kind !== 'mystery' || s.status !== 'won') return;
    const m = this.get(s.source.mysteryId);
    if (!m || m.status !== 'active') return;
    const db = this.game.ctx.db;
    const now = this.game.ctx.clock().getTime();
    if (s.source.step >= 0) {
      const step = m.seed.steps[s.source.step];
      const r = db.prepare('UPDATE mystery_harms SET undone_at = ? WHERE mystery_id = ? AND step_idx = ? AND applied_at IS NOT NULL AND undone_at IS NULL').run(new Date(now).toISOString(), m.id, s.source.step);
      if (Number(r.changes) && step?.harm.k === 'danger_near') {
        this.game.knowledge.addFact({ kind: 'canon', subject: { kind: 'place', ref: step.harm.placeId }, text: 'What waited here has been driven off.', source: 'engine' });
      }
      return;
    }
    for (const h of s.combatants) {
      if (h.side !== 'hero' || h.advId === undefined) continue;
      const a = this.game.adv(h.advId);
      if (a && this.stageOf(a.id, m.id) >= m.seed.final) {
        this.resolve(m, a);
        return;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Resolution.

  /**
   * Resolved by the engine (never the DM, never prose): status resolved,
   * reversible harms undone, an engine canon fact anyone may meet, escalation
   * stops; the resolver's next turn is a big moment. Others keep their own
   * threads, stages and beliefs.
   */
  resolve(m: MysteryRow, a: Adv): void {
    const g = this.game;
    const db = g.ctx.db;
    const now = g.ctx.clock().getTime();
    const iso = new Date(now).toISOString();
    const town = g.placeInfo(m.placeId);
    const done = tx(db, () => {
      const r = db.prepare("UPDATE mysteries SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'active'").run(iso, a.id, m.id);
      if (!Number(r.changes)) return false;
      const harms = db.prepare('SELECT id, step_idx, kind, target_ref FROM mystery_harms WHERE mystery_id = ? AND applied_at IS NOT NULL AND undone_at IS NULL').all(m.id) as Array<{ id: number; step_idx: number; kind: string; target_ref: string | null }>;
      for (const h of harms) {
        if (h.kind === 'npc_missing' && h.target_ref) {
          db.prepare('UPDATE npcs SET missing_since = NULL, missing_mystery = NULL WHERE id = ?').run(Number(h.target_ref));
          const n = g.npcs.get(Number(h.target_ref));
          if (n) g.knowledge.addFact({ kind: 'canon', subject: { kind: 'npc', ref: String(n.id) }, text: `${n.name} is back.`, source: 'engine' });
        }
        if (h.kind === 'ward_fails' && m.seed.wardFactId !== null) {
          g.knowledge.addFact({ kind: 'canon', subject: { kind: 'place', ref: m.placeId }, text: 'The ward here holds again.', source: 'engine', supersedes: this.head(m.seed.wardFactId), reason: 'the trouble ended' });
        }
        db.prepare('UPDATE mystery_harms SET undone_at = ? WHERE id = ?').run(iso, h.id);
      }
      g.knowledge.addFact({ kind: 'canon', subject: { kind: 'place', ref: m.placeId }, text: 'The trouble here is over.', source: 'engine' });
      return true;
    });
    if (!done) return;
    g.chronicle.write('mystery', town?.x ?? 0, town?.y ?? 0, m.placeId, `The trouble at {place:${m.placeId}} is over.`, [{ kind: 'place', ref: m.placeId }], {}, now);
    console.log(`[quest] mystery ${m.id} resolved by adventurer ${a.id}`);
    g.dm.justFinished([a.id], true);
    this.nudge(m.placeId, now);
  }

  // -------------------------------------------------------------------------
  // Admin: counts, ids, kinds, stages and costs only (no story reading).

  adminView(): Array<Record<string, unknown>> {
    const db = this.game.ctx.db;
    const regions = db.prepare('SELECT DISTINCT rx, ry FROM (SELECT rx, ry FROM mysteries UNION SELECT rx, ry FROM mystery_attempts) ORDER BY rx, ry').all() as Array<{ rx: number; ry: number }>;
    const clockLabel = (gms: number): string => {
      const d = gameDay(gms);
      const m = Math.floor(((gms % 86_400_000) + 86_400_000) % 86_400_000 / 60_000);
      return `day ${d} ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    };
    return regions.map(({ rx, ry }) => {
      const att = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(ok), 0) AS ok, COALESCE(SUM(cost_usd), 0) AS cost FROM mystery_attempts WHERE rx = ? AND ry = ?').get(rx, ry) as { n: number; ok: number; cost: number };
      const last = db.prepare('SELECT at, attempt, ok, why, cost_usd FROM mystery_attempts WHERE rx = ? AND ry = ? ORDER BY id DESC LIMIT 5').all(rx, ry) as Array<{ at: string; attempt: number; ok: number; why: string | null; cost_usd: number }>;
      const mysteries = this.all()
        .filter((m) => m.rx === rx && m.ry === ry)
        .map((m) => {
          const perStage = db.prepare('SELECT stage, COUNT(*) AS n FROM mystery_progress WHERE mystery_id = ? GROUP BY stage ORDER BY stage').all(m.id) as Array<{ stage: number; n: number }>;
          const harms = db.prepare('SELECT step_idx, kind, applied_at, skipped, undone_at FROM mystery_harms WHERE mystery_id = ? ORDER BY step_idx').all(m.id) as Array<Record<string, unknown>>;
          const next = this.nextStep(m);
          const threads = db.prepare('SELECT COUNT(*) AS n FROM mystery_threads WHERE mystery_id = ?').get(m.id) as { n: number };
          const town = this.game.placeInfo(m.placeId);
          return {
            id: m.id,
            status: m.status,
            settlementId: m.placeId,
            settlementAt: town ? { x: town.x, y: town.y } : null,
            seededAt: m.seededAt,
            model: m.model,
            stages: m.seed.final,
            routesPerStage: m.seed.routes.map((r, i) => ({ stage: i + 2, routes: r.length })),
            threads: Number(threads.n),
            steps: m.seed.steps.map((s, i) => ({ step: i, kind: s.harm.k, after: s.after, n: s.after === 'midnights' || s.after === 'game_days' ? s.n : null })),
            resolution: m.seed.resolution.k,
            firstContactAt: m.firstContactAt,
            harms: harms.map((h) => ({ step: Number(h.step_idx), kind: h.kind, appliedAt: h.applied_at, skipped: h.skipped, undoneAt: h.undone_at })),
            nextStep: next ? { step: next.step, kind: next.kind, dueGame: clockLabel(next.dueGame), dueAt: new Date(next.dueAt).toISOString() } : null,
            adventurersPerStage: Object.fromEntries(perStage.map((p) => [String(p.stage), Number(p.n)])),
            resolvedAt: m.resolvedAt,
            resolvedBy: m.resolvedBy,
          };
        });
      return {
        rx,
        ry,
        mysteries,
        attempts: { count: Number(att.n), ok: Number(att.ok), costUsd: Number(Number(att.cost).toFixed(4)), recent: last.map((x) => ({ at: x.at, attempt: Number(x.attempt), ok: Number(x.ok) === 1, why: x.why, costUsd: Number(x.cost_usd) })) },
      };
    });
  }

  /**
   * Live acceptance 8 (my call): a check player's first contact must not start
   * Nick's escalation clock. After the check players are removed, the
   * mystery's first contact is the earliest of the adventurers still playing
   * (or none). Only before any step has run.
   */
  recountContact(mysteryId: number): { ok: true; firstContactAt: string | null } | { ok: false; error: string } {
    const db = this.game.ctx.db;
    const m = this.get(mysteryId);
    if (!m) return { ok: false, error: 'no_mystery' };
    if (db.prepare('SELECT 1 FROM mystery_harms WHERE mystery_id = ? LIMIT 1').get(mysteryId)) return { ok: false, error: 'steps_already_run' };
    const r = db
      .prepare('SELECT MIN(mp.first_contact_at) AS t FROM mystery_progress mp JOIN adventurers a ON a.id = mp.adventurer_id JOIN players p ON p.id = a.player_id WHERE mp.mystery_id = ? AND mp.stage >= 1 AND p.removed_at IS NULL AND a.died_at IS NULL')
      .get(mysteryId) as { t: string | null };
    db.prepare('UPDATE mysteries SET first_contact_at = ? WHERE id = ?').run(r.t, mysteryId);
    return { ok: true, firstContactAt: r.t };
  }
}
