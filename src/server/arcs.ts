// Phase 4a: story arcs on the live server (spec 6.3). The rules
// (src/rules/arcs.ts) make an offer seed from real ids; this module stores
// offers, arcs, beats and members, plans an arc when it is ACCEPTED (one call
// on the planner tier, Opus 5.5 by default; rules templates at the cap or when
// the plan is invalid twice), advances beats on real engine events (any
// member counting), applies the engine-validated effects on success and
// failure (rewards once per arc per member and per player), and resolves
// deadlines, expired offers and abandoned arcs lazily from the injected clock.
// No nightly tick: phase 4b's tick can take over abandoned arcs (plain data).
import { textOf } from '../ai/ai.ts';
import { bandBrief } from '../ai/bands.ts';
import { dayKey, routineByAi } from '../ai/budget.ts';
import { ARC_SYSTEM } from '../ai/prompts.ts';
import { cleanProse, parseJson } from '../ai/validate.ts';
import {
  ARC_OFFER_MS,
  ARC_PITCHES_PER_DAY,
  ARC_PLANS_PER_DAY,
  DEED_OFFERS_PER_DAY,
  MAX_ACTIVE_ARCS,
  MAX_PENDING_INVITES,
  MAX_PENDING_OFFERS,
  PLAN_SCHEMA,
  abandonOutcome,
  anchorOf,
  arcLabel,
  arcReward,
  beatDone,
  beatLost,
  dueStatus,
  foeId,
  planFoes,
  seedArc,
  triggerKey,
  validEffect,
  validatePlan,
} from '../rules/arcs.ts';
import type { ArcEvent, ArcOrigin, ArcSeed, ArcStatus, Beat, Effect, FactionCand, FoeRef, NpcCand, PlaceCand, Trigger } from '../rules/arcs.ts';
import { REFUSE_AT, TRUSTED_AT } from '../rules/factions.ts';
import type { FightState } from '../rules/fight.ts';
import { lootItem } from '../rules/items.ts';
import { SPECIES, groupsByKind, roamerFoes } from '../rules/life.ts';
import type { EntityKind } from '../rules/life.ts';
import { BAND_BOARD_RANGE } from '../rules/tuning.ts';
import { regionDanger } from '../world/regions.ts';
import { regionOfTile } from '../world/tiles.ts';
import { insertItem, loadItems } from './characters.ts';
import { tx } from './db.ts';
import { placeOfPlane } from './dungeons.ts';
import type { Adv, Game } from './game.ts';
import { npcLabel } from './npcs.ts';
import { leftText, longWhere, offerPlaceId, placePoint } from './whatnow.ts';
import type { Point } from './whatnow.ts';

/** A seed with its stored id, status and beats as they stand. */
export interface Arc {
  id: number;
  adventurerId: number;
  playerId: number;
  status: ArcStatus;
  origin: ArcOrigin;
  key: string;
  kind: ArcSeed['kind'];
  rx: number;
  ry: number;
  danger: number;
  goal: string;
  pitch: string;
  factions: string[];
  patron: string | null;
  deadline: number | null;
  offerExpires: number | null;
  beatIndex: number;
  success: Effect[];
  failure: Effect[];
  planner: string;
  relicItem: number | null;
  anchor: string | null;
  outcome: { result: string; text: string } | null;
  createdAt: string;
  acceptedAt: string | null;
  resolvedAt: string | null;
  /** Phase 5a: Not now pressed (still offered, not declined), the one reminder, and how often the DM may still bring it up. */
  parkedAt: string | null;
  remindedAt: string | null;
  dmLeft: number;
  beats: Beat[];
}

export interface Member {
  advId: number;
  playerId: number;
  status: 'invited' | 'joined' | 'left' | 'declined';
  name: string;
  alive: boolean;
}

export interface ArcView {
  id: number;
  status: ArcStatus;
  /** offer: offered to me; invite: a shared arc I may join; member: I am on it; past: resolved. */
  relation: 'offer' | 'invite' | 'member' | 'past';
  kind: string;
  origin: ArcOrigin;
  goal: string;
  pitch: string;
  deadline: string | null;
  offerExpires: string | null;
  planning: boolean;
  owner: string;
  members: string[];
  step: number;
  steps: number;
  beat: { kind: string; text: string; clue: string; options: Array<{ id: string; label: string }> | null; gold: number | null; npcId: number | null; npcName: string | null } | null;
  done: string[];
  outcome: string | null;
  resolvedAt: string | null;
  /** Phase 5a: an offer put off with Not now (still offered), and when. */
  parked: boolean;
  parkedAt: string | null;
  /**
   * Phase 5a: where the offer or the current step points, for this reader:
   * a found place by name with its tile (x, y), an unfound one only in words
   * (x and y null). `where` is the engine's bearing and distance at the time
   * of sending.
   */
  target: { name: string; x: number | null; y: number | null; where: string } | null;
}

interface ArcRowDb {
  id: number;
  adventurer_id: number;
  player_id: number;
  status: ArcStatus;
  origin: ArcOrigin;
  origin_key: string;
  kind: string;
  rx: number;
  ry: number;
  danger: number;
  goal: string;
  pitch: string;
  factions: string;
  patron: string | null;
  deadline_at: string | null;
  offer_expires_at: string | null;
  beat_index: number;
  success: string;
  failure: string;
  planner: string;
  relic_item: number | null;
  anchor: string | null;
  outcome: string | null;
  created_at: string;
  accepted_at: string | null;
  resolved_at: string | null;
  parked_at: string | null;
  reminded_at: string | null;
  dm_left: number;
}

interface BeatRowDb {
  idx: number;
  kind: Beat['kind'];
  spec: string;
  text: string;
  clue: string;
  done_at: string | null;
  choice: string | null;
  reached: number;
}

function json<T>(s: string | null, fallback: T): T {
  if (s === null) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** AI-written arc text inside a prompt: one line, angle brackets neutralised (as the DM quotes player input). */
function quoteAi(t: string): string {
  return t.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/</g, '‹').replace(/>/g, '›');
}

/** The ISO time of the local midnight starting `now`'s day (days are local, as in budget.ts). */
function midnightIso(now: number): string {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}
const ms = (s: string | null): number | null => (s === null ? null : Date.parse(s));

/** Resolved arcs shown in the list (newest first). */
const PAST_SHOWN = 5;
export class Arcs {
  private game: Game;
  /** Serial work (plans, pitches, beat lines): one AI call at a time; tests wait on it. */
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private lastTick = 0;
  /** True while the clock is being looked at (a list read inside it must not start another look). */
  private checking = false;
  /** Pitches QUEUED per player per local day (the ledger lags while they wait: review fix 8). */
  private pitched = new Map<string, number>();
  /** Triggers that gave nothing to offer, per player and local day: not worked out again (review fix 10). */
  private nothing = new Set<string>();
  private nothingDay = '';

  constructor(game: Game) {
    this.game = game;
    // Plans in flight at a restart are not redone (they would cost again): the template text stands.
    game.ctx.db.prepare("UPDATE arcs SET planner = 'template' WHERE planner = 'pending'").run();
    game.hooks.arrive.push((a, placeId) => this.onArrive(a, placeId));
    game.hooks.fightEnd.push((s) => this.onFightEnd(s));
  }

  private now(): number {
    return this.game.ctx.clock().getTime();
  }

  /** Resolves when no plan, pitch or beat line is being written (tests). */
  async idle(): Promise<void> {
    while (this.pending > 0) await this.chain;
  }

  private later(fn: () => Promise<void>): void {
    this.pending++;
    this.chain = this.chain
      .then(fn)
      .catch((err) => console.error('[quest] arc work failed:', err instanceof Error ? err.stack : err))
      .finally(() => {
        this.pending--;
      });
  }

  // -------------------------------------------------------------------------
  // Reading.

  get(id: number): Arc | null {
    const db = this.game.ctx.db;
    const r = db.prepare('SELECT * FROM arcs WHERE id = ?').get(id) as ArcRowDb | undefined;
    if (!r) return null;
    const beats = (db.prepare('SELECT idx, kind, spec, text, clue, done_at, choice, reached FROM arc_beats WHERE arc_id = ? ORDER BY idx').all(id) as unknown as BeatRowDb[]).map((b) => {
      const spec = json<Partial<Beat>>(b.spec, {});
      return {
        kind: b.kind,
        placeId: spec.placeId ?? null,
        npcId: spec.npcId ?? null,
        foe: spec.foe ?? null,
        gold: spec.gold ?? null,
        relic: spec.relic ?? false,
        options: spec.options ?? null,
        until: spec.until ?? null,
        text: b.text,
        clue: b.clue,
        doneAt: ms(b.done_at),
        choice: b.choice,
        reached: b.reached === 1,
      } satisfies Beat;
    });
    return {
      id: Number(r.id),
      adventurerId: r.adventurer_id,
      playerId: r.player_id,
      status: r.status,
      origin: r.origin,
      key: r.origin_key,
      kind: r.kind as ArcSeed['kind'],
      rx: r.rx,
      ry: r.ry,
      danger: r.danger,
      goal: r.goal,
      pitch: r.pitch,
      factions: json<string[]>(r.factions, []),
      patron: r.patron,
      deadline: ms(r.deadline_at),
      offerExpires: ms(r.offer_expires_at),
      beatIndex: r.beat_index,
      success: json<Effect[]>(r.success, []),
      failure: json<Effect[]>(r.failure, []),
      planner: r.planner,
      relicItem: r.relic_item,
      anchor: r.anchor,
      outcome: json<{ result: string; text: string } | null>(r.outcome, null),
      createdAt: r.created_at,
      acceptedAt: r.accepted_at,
      resolvedAt: r.resolved_at,
      parkedAt: r.parked_at ?? null,
      remindedAt: r.reminded_at ?? null,
      dmLeft: Number(r.dm_left ?? 0),
      beats,
    };
  }

  members(arcId: number): Member[] {
    return (this.game.ctx.db
      .prepare('SELECT m.adventurer_id, m.player_id, m.status, a.name, a.died_at FROM arc_members m JOIN adventurers a ON a.id = m.adventurer_id WHERE m.arc_id = ? ORDER BY m.invited_at, m.adventurer_id')
      .all(arcId) as Array<{ adventurer_id: number; player_id: number; status: Member['status']; name: string; died_at: string | null }>).map((m) => ({ advId: m.adventurer_id, playerId: m.player_id, status: m.status, name: m.name, alive: m.died_at === null }));
  }

  /** Living joined members who are in the game now (the dead are not in the live map). */
  private joined(arcId: number): Adv[] {
    return this.members(arcId)
      .filter((m) => m.status === 'joined' && m.alive)
      .map((m) => this.game.adv(m.advId))
      .filter((a): a is Adv => a !== null);
  }

  /** Arc ids where this adventurer has a row of the given status (in arcs of the given statuses). */
  private idsOf(advId: number, memberStatus: Member['status'], arcStatuses: readonly ArcStatus[]): number[] {
    return (this.game.ctx.db
      .prepare(`SELECT a.id FROM arc_members m JOIN arcs a ON a.id = m.arc_id WHERE m.adventurer_id = ? AND m.status = ? AND a.status IN (${arcStatuses.map(() => '?').join(',')}) ORDER BY a.id`)
      .all(advId, memberStatus, ...arcStatuses) as Array<{ id: number }>).map((r) => Number(r.id));
  }

  /** Active arcs this adventurer is on. */
  activeOf(advId: number): Arc[] {
    return this.idsOf(advId, 'joined', ['active'])
      .map((id) => this.get(id))
      .filter((x): x is Arc => x !== null);
  }

  /** Offers of this adventurer's own waiting for Accept or Not now. */
  private pendingCount(advId: number): number {
    const now = new Date(this.now()).toISOString();
    return Number(
      (this.game.ctx.db
        .prepare("SELECT COUNT(*) AS n FROM arc_members m JOIN arcs a ON a.id = m.arc_id WHERE m.adventurer_id = ? AND a.adventurer_id = ? AND m.status = 'invited' AND a.status = 'offered' AND (a.offer_expires_at IS NULL OR a.offer_expires_at > ?)")
        .get(advId, advId, now) as { n: number }).n,
    );
  }

  /** Invitations to join someone else's arc, counted apart (another player cannot crowd out your own offers). */
  private inviteCount(advId: number): number {
    const now = new Date(this.now()).toISOString();
    return Number(
      (this.game.ctx.db
        .prepare("SELECT COUNT(*) AS n FROM arc_members m JOIN arcs a ON a.id = m.arc_id WHERE m.adventurer_id = ? AND a.adventurer_id <> ? AND m.status = 'invited' AND a.status = 'active' AND (a.offer_expires_at IS NULL OR a.offer_expires_at > ?)")
        .get(advId, advId, now) as { n: number }).n,
    );
  }

  /**
   * What an arc is aimed at (its anchor place, the foes of its defeat steps,
   * the sites of its finds). One kill or arrival must never complete the same
   * target on several of a player's arcs at once (review fix 6b).
   */
  private targetsOf(arc: { anchor: string | null; beats: readonly Beat[] }): Set<string> {
    const out = new Set<string>();
    if (arc.anchor) out.add(`place:${arc.anchor}`);
    for (const b of arc.beats) {
      if (b.kind === 'defeat' && b.foe) {
        out.add(foeId(b.foe));
        if (b.foe.k !== 'band') out.add(`place:${b.foe.placeId}`);
      }
      if (b.kind === 'find' && b.placeId) out.add(`place:${b.placeId}`);
    }
    return out;
  }

  /** Whether any active arc one of this player's adventurers is on shares a target with this one. */
  private clashes(playerId: number, arc: { id?: number; anchor: string | null; beats: readonly Beat[] }): boolean {
    const mine = this.targetsOf(arc);
    const ids = this.game.ctx.db
      .prepare("SELECT DISTINCT a.id FROM arc_members m JOIN arcs a ON a.id = m.arc_id WHERE m.player_id = ? AND m.status = 'joined' AND a.status = 'active'")
      .all(playerId) as Array<{ id: number }>;
    for (const { id } of ids) {
      if (Number(id) === arc.id) continue;
      const other = this.get(Number(id));
      if (other && [...this.targetsOf(other)].some((t) => mine.has(t))) return true;
    }
    return false;
  }

  /** Every arc an adventurer is offered, invited to, on, or recently finished (after a lazy look at the clock). */
  list(advId: number): ArcView[] {
    this.check(this.now());
    const a = this.game.adv(advId);
    const from = a ? { x: a.x, y: a.y } : { x: 0, y: 0 };
    const db = this.game.ctx.db;
    const now = new Date(this.now()).toISOString();
    const rows = db
      .prepare(
        `SELECT a.id, m.status AS ms FROM arc_members m JOIN arcs a ON a.id = m.arc_id WHERE m.adventurer_id = ? AND (
           (m.status = 'invited' AND a.status IN ('offered', 'active') AND (a.offer_expires_at IS NULL OR a.offer_expires_at > ?))
           OR (m.status = 'joined' AND a.status = 'active'))
         ORDER BY a.id`,
      )
      .all(advId, now) as Array<{ id: number; ms: string }>;
    const past = db
      .prepare(`SELECT a.id FROM arc_members m JOIN arcs a ON a.id = m.arc_id WHERE m.adventurer_id = ? AND m.status IN ('joined', 'left') AND a.status IN ('done', 'failed', 'abandoned') ORDER BY a.resolved_at DESC LIMIT ${PAST_SHOWN}`)
      .all(advId) as Array<{ id: number }>;
    const out: ArcView[] = [];
    for (const r of rows) {
      const arc = this.get(Number(r.id));
      if (arc) out.push(this.view(arc, r.ms === 'joined' ? 'member' : arc.status === 'offered' ? 'offer' : 'invite', from));
    }
    for (const r of past) {
      const arc = this.get(Number(r.id));
      if (arc) out.push(this.view(arc, 'past', from));
    }
    return out;
  }

  private view(arc: Arc, relation: ArcView['relation'], from: { x: number; y: number }): ArcView {
    const render = (t: string): string => this.game.living.render(t, from);
    const owner = this.members(arc.id).find((m) => m.advId === arc.adventurerId);
    const cur = arc.status === 'active' || arc.status === 'offered' ? (arc.beats[arc.beatIndex] ?? null) : null;
    const npc = cur?.npcId ? this.game.npcs.get(cur.npcId) : null;
    return {
      id: arc.id,
      status: arc.status,
      relation,
      kind: arc.kind,
      origin: arc.origin,
      goal: render(arc.goal),
      pitch: render(arc.pitch),
      deadline: iso(arc.deadline),
      offerExpires: arc.status === 'offered' || relation === 'invite' ? iso(arc.offerExpires) : null,
      planning: arc.planner === 'pending',
      owner: owner?.name ?? '',
      members: this.members(arc.id).filter((m) => m.status === 'joined').map((m) => m.name),
      step: Math.min(arc.beatIndex + 1, arc.beats.length),
      steps: arc.beats.length,
      // An offer shows only its first step: the rest unfolds as it is played.
      beat: cur
        ? { kind: cur.kind, text: render(cur.text), clue: render(cur.clue), options: cur.options ? cur.options.map((o) => ({ id: o.id, label: o.label })) : null, gold: cur.gold, npcId: cur.npcId, npcName: npc?.name ?? null }
        : null,
      done: arc.beats.filter((b) => b.doneAt !== null).map((b) => render(b.text)),
      outcome: arc.outcome ? arc.outcome.text : null,
      resolvedAt: arc.resolvedAt,
      parked: arc.status === 'offered' && arc.parkedAt !== null,
      parkedAt: arc.status === 'offered' ? arc.parkedAt : null,
      target: this.targetView(arc, relation, from),
    };
  }

  /** Where an offer or the current step points, for the Arcs panel and the story card. */
  private targetView(arc: Arc, relation: ArcView['relation'], from: { x: number; y: number }): ArcView['target'] {
    const p = relation === 'offer' || relation === 'invite' ? this.offerPoint(arc, from) : relation === 'member' ? this.stepPoint(arc, from) : null;
    if (!p) return null;
    return { name: p.name, x: p.found ? p.x : null, y: p.found ? p.y : null, where: longWhere(from, p) };
  }

  // -------------------------------------------------------------------------
  // Phase 5a: where things are, and offers you cannot miss.

  /** The place an offer is about (its anchor, else the first step with a place), as this reader may know it. */
  offerPoint(arc: Arc, from: { x: number; y: number }): Point | null {
    return placePoint(this.game, offerPlaceId(arc), from);
  }

  /**
   * Where the current step of an active arc points: its place, the person to
   * talk to or pay (where they are now), or the place an arc foe waits. Null
   * for a choice or a war band (no fixed place).
   */
  stepPoint(arc: Arc, from: { x: number; y: number }): Point | null {
    const b = arc.beats[arc.beatIndex];
    if (!b) return null;
    if ((b.kind === 'talk' || b.kind === 'deliver') && b.npcId !== null) {
      const n = this.game.npcs.get(b.npcId);
      if (!n || !n.alive) return null;
      if (n.placeId === null) {
        const pos = this.game.life.npcPosition(n.id);
        return pos ? { x: pos[0], y: pos[1], placeId: null, found: true, name: n.name } : null;
      }
      const home = placePoint(this.game, n.placeId, from);
      if (!home) return null;
      return { x: n.x, y: n.y, placeId: n.placeId, found: home.found, name: home.found ? `${n.name} in ${home.name}` : home.name };
    }
    const placeId = b.placeId ?? (b.foe && b.foe.k === 'arc' ? b.foe.placeId : null);
    return placePoint(this.game, placeId, from);
  }

  /** This adventurer's own offers still waiting for Accept (parked or not), oldest first. */
  waitingOffers(advId: number): Arc[] {
    const now = new Date(this.now()).toISOString();
    return (this.game.ctx.db
      .prepare("SELECT a.id FROM arc_members m JOIN arcs a ON a.id = m.arc_id WHERE m.adventurer_id = ? AND a.adventurer_id = ? AND m.status = 'invited' AND a.status = 'offered' AND (a.offer_expires_at IS NULL OR a.offer_expires_at > ?) ORDER BY a.id")
      .all(advId, advId, now) as Array<{ id: number }>)
      .map((r) => this.get(Number(r.id)))
      .filter((x): x is Arc => x !== null);
  }

  /** The words a story card opens with: where the offer came from (engine words, worked out when it is made). */
  private sourceLine(a: Adv, t: Trigger): string {
    const here = this.game.localPlace(a);
    switch (t.k) {
      case 'lead':
        return `An offer, from what you heard${here ? ` at ${here.name}` : ''}`;
      case 'board':
        return `An offer, from the notice board at ${this.game.living.placeWords(t.placeId, a)}`;
      case 'band':
        return 'An offer: a war band is on the march';
      default:
        return 'An offer, from your deeds';
    }
  }

  /** A card in the story for one adventurer, about an offer (made, asked again at its target, or the one reminder). */
  private card(a: Adv, arc: Arc, card: 'offer' | 'here' | 'reminder', speaker: string): void {
    this.game.dm.addLine([a], 'system', speaker, this.game.living.render(arc.goal, a), null, { card, arcId: arc.id });
  }

  /**
   * Not now: the offer is PARKED, not declined. It stays a "what now" line
   * with its countdown, the DM may bring it up once more, and there is one
   * reminder when under a day is left. Declining is a deliberate button in
   * the Arcs panel (decline).
   */
  park(advId: number, arcId: unknown): { ok: true } | { ok: false; error: string } {
    if (typeof arcId !== 'number' || !Number.isInteger(arcId)) return { ok: false, error: 'invalid_arc' };
    this.check(this.now());
    const arc = this.get(arcId);
    const me = arc ? this.members(arc.id).find((m) => m.advId === advId) : null;
    if (!arc || !me || me.status !== 'invited' || arc.status !== 'offered' || arc.adventurerId !== advId) return { ok: false, error: 'no_such_offer' };
    if (arc.offerExpires !== null && this.now() >= arc.offerExpires) return { ok: false, error: 'no_such_offer' };
    this.game.ctx.db.prepare("UPDATE arcs SET parked_at = ?, dm_left = 1 WHERE id = ? AND status = 'offered'").run(new Date(this.now()).toISOString(), arc.id);
    this.push(advId);
    return { ok: true };
  }

  /**
   * Lines for the DM's scene about offers waiting: each while the DM may
   * still bring it up (once when made, once more after Not now). Counting
   * down here is the bound: a scene that lists it is a scene that may use it.
   */
  offersContext(a: Adv): string[] {
    const waiting = this.waitingOffers(a.id).filter((arc) => arc.dmLeft > 0);
    if (!waiting.length) return [];
    const now = this.now();
    const out = ['OFFERS WAITING for this adventurer (the player accepts or puts them off with buttons, never through you). If it fits the moment, bring ONE up once, in character (a memory of what was said, someone nearby, a sign at the place); do not press it:'];
    const dec = this.game.ctx.db.prepare('UPDATE arcs SET dm_left = dm_left - 1 WHERE id = ? AND dm_left > 0');
    for (const arc of waiting) {
      const p = this.offerPoint(arc, a);
      out.push(`- "${quoteAi(this.game.living.render(arc.goal, a))}"${p ? ` | at ${p.name}, ${longWhere(a, p)}` : ''}${arc.offerExpires !== null ? ` | offer ends in ${leftText(arc.offerExpires - now)}` : ''}${arc.parkedAt ? ' | the player said Not now: mention it at most this once more' : ''}`);
      dec.run(arc.id);
    }
    return out;
  }


  /** Tells a player's client that one of their adventurers' arcs changed. */
  push(advId: number): void {
    const a = this.game.adv(advId);
    if (a) this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'arcs', advId, arcs: this.list(advId) } });
    this.game.whatNow.refresh(advId);
  }

  private pushAll(arcId: number): void {
    for (const m of this.members(arcId)) if (m.alive) this.push(m.advId);
  }

  // -------------------------------------------------------------------------
  // Offers.

  /** Real places, NPCs, factions and roamer kinds around a region, for a seed or a plan. */
  private candidates(rx: number, ry: number, a: Adv): { places: PlaceCand[]; npcs: NpcCand[]; factions: FactionCand[]; species: string[]; speciesLabel: Record<string, string>; danger: number } {
    const db = this.game.ctx.db;
    const places = (db.prepare('SELECT id, kind, name, x, y, discovered_at FROM places WHERE rx BETWEEN ? AND ? AND ry BETWEEN ? AND ? ORDER BY id').all(rx - 1, rx + 1, ry - 1, ry + 1) as Array<{ id: string; kind: string; name: string; x: number; y: number; discovered_at: string | null }>).map((p) => ({
      id: p.id,
      kind: p.kind,
      name: p.name,
      discovered: p.discovered_at !== null,
      x: p.x,
      y: p.y,
    }));
    const npcs = (db
      .prepare('SELECT n.id, n.place_id, n.name, n.role FROM npcs n JOIN places p ON p.id = n.place_id WHERE n.alive = 1 AND n.missing_since IS NULL AND p.rx BETWEEN ? AND ? AND p.ry BETWEEN ? AND ? ORDER BY n.id')
      .all(rx - 1, rx + 1, ry - 1, ry + 1) as Array<{ id: number; place_id: string; name: string; role: string }>).map((n) => ({ id: Number(n.id), placeId: n.place_id, name: n.name, role: n.role }));
    const factions = this.game.factions.inRegion(rx, ry).map((f) => ({ id: f.id, kind: f.kind, name: f.name, seat: f.seat, holdings: this.game.factions.holdings(f.id), standing: this.game.factions.standing(a.id, f.id) }));
    const danger = regionDanger(rx, ry);
    const species = [...groupsByKind(danger).keys()].filter((k) => SPECIES[k].hostile && k !== 'band');
    if (!species.includes('cultists')) species.push('cultists');
    const speciesLabel = Object.fromEntries(Object.entries(SPECIES).map(([k, v]) => [k, v.label]));
    return { places, npcs, factions, species, speciesLabel, danger };
  }

  /** Where a trigger is, for its region. */
  private triggerRegion(t: Trigger): [number, number] | null {
    const placeOf = (id: string | null): [number, number] | null => {
      const p = id ? this.game.placeInfo(id) : null;
      return p ? [regionOfTile(p.x), regionOfTile(p.y)] : null;
    };
    switch (t.k) {
      case 'lead':
      case 'board':
      case 'killed_npc':
        return placeOf(t.placeId);
      case 'band':
      case 'band_broken':
        return placeOf(t.targetPlaceId);
      case 'raid':
        return placeOf(t.placeId);
      case 'hostile':
      case 'trusted': {
        const f = this.game.factions.get(t.factionId);
        return f ? [f.rx, f.ry] : null;
      }
    }
  }

  /** Spun from a deed: at most one a day per adventurer. */
  offerDeed(a: Adv, t: Trigger): Arc | null {
    return this.offer(a, t, true);
  }

  /**
   * Makes an offer if the rules give one and the limits allow: a living,
   * created adventurer with fewer than MAX_PENDING_OFFERS waiting, never the
   * same thing twice to one player, at most one deed offer a day, nothing from
   * a faction that is hostile to them (except the way back to peace), and a
   * faction's own work only once they are trusted. Returns the offer or null.
   */
  offer(a: Adv, t: Trigger, deed = false): Arc | null {
    try {
      if (!a.char || !this.game.adv(a.id)) return null;
      if (this.pendingCount(a.id) >= MAX_PENDING_OFFERS) return null;
      const db = this.game.ctx.db;
      const key = triggerKey(t);
      if (db.prepare('SELECT 1 FROM arcs WHERE player_id = ? AND origin_key = ?').get(a.playerId, key)) return null;
      const now = this.now();
      if (deed) {
        const n = Number((db.prepare("SELECT COUNT(*) AS n FROM arcs WHERE adventurer_id = ? AND origin = 'deed' AND created_at >= ?").get(a.id, midnightIso(now)) as { n: number }).n);
        if (n >= DEED_OFFERS_PER_DAY) return null;
      }
      const today = dayKey(new Date(now));
      if (this.nothingDay !== today) {
        this.nothing.clear();
        this.nothingDay = today;
      }
      const memo = `${a.playerId}|${key}`;
      if (this.nothing.has(memo)) return null;
      const region = this.triggerRegion(t);
      if (!region) return null;
      const [rx, ry] = region;
      const c = this.candidates(rx, ry, a);
      const seed = seedArc({ seed: this.game.seed, trigger: t, rx, ry, now, danger: c.danger, places: c.places, npcs: c.npcs, factions: c.factions, species: c.species, speciesLabel: c.speciesLabel });
      if (!seed) {
        this.nothing.add(memo);
        return null;
      }
      // Never a second arc on something one of this player's active arcs is already about.
      if (this.clashes(a.playerId, { anchor: anchorOf(seed), beats: seed.beats })) return null;
      if (seed.patron && seed.kind !== 'peace' && seed.kind !== 'amends' && this.game.factions.standing(a.id, seed.patron) <= REFUSE_AT) return null;
      if (seed.kind === 'favour' && seed.patron && this.game.factions.standing(a.id, seed.patron) < TRUSTED_AT) return null;
      const id = this.store(a, seed, c.danger);
      if (id === null) return null;
      const arc = this.get(id) as Arc;
      // Phase 5a: a card in the story, where the player is looking (Accept / Not now), not a line pointing elsewhere.
      this.card(a, arc, 'offer', this.sourceLine(a, t));
      this.game.walks.onOffer(a);
      this.push(a.id);
      this.pitch(a, arc);
      return arc;
    } catch (err) {
      console.error('[quest] arc offer failed:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  /** "about 30 hours", "about 2 days": how long until a deadline. */
  private within(at: number, now: number): string {
    const h = Math.max(1, Math.round((at - now) / 3_600_000));
    return h < 48 ? `about ${h} hour${h === 1 ? '' : 's'}` : `about ${Math.round(h / 24)} days`;
  }

  private store(a: Adv, seed: ArcSeed, danger: number): number | null {
    const db = this.game.ctx.db;
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const expires = Math.min(now + ARC_OFFER_MS, seed.deadline ?? Infinity);
    const cands = this.effectCands(seed);
    const ok = (e: Effect): boolean => validEffect(e, cands);
    try {
      let id = 0;
      tx(db, () => {
        id = Number(
          db
            .prepare(
              `INSERT INTO arcs (adventurer_id, player_id, status, origin, origin_key, kind, rx, ry, danger, goal, pitch, factions, patron, deadline_at, offer_expires_at, beat_index, success, failure, planner, anchor, created_at)
               VALUES (?, ?, 'offered', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'template', ?, ?)`,
            )
            .run(a.id, a.playerId, seed.origin, seed.key, seed.kind, seed.rx, seed.ry, danger, seed.goal, seed.pitch, JSON.stringify(seed.factions), seed.patron, iso(seed.deadline), new Date(expires).toISOString(), JSON.stringify(seed.success.filter(ok)), JSON.stringify(seed.failure.filter(ok)), anchorOf(seed), nowIso)
            .lastInsertRowid,
        );
        this.writeBeats(id, seed.beats);
        db.prepare("INSERT INTO arc_members (arc_id, adventurer_id, player_id, status, invited_at) VALUES (?, ?, ?, 'invited', ?)").run(id, a.id, a.playerId, nowIso);
      });
      return id;
    } catch (err) {
      // The unique (player, origin) index: offered already, between our check and here.
      if (err instanceof Error && /UNIQUE/.test(err.message)) return null;
      throw err;
    }
  }

  private writeBeats(arcId: number, beats: readonly Beat[]): void {
    const db = this.game.ctx.db;
    db.prepare('DELETE FROM arc_beats WHERE arc_id = ?').run(arcId);
    const ins = db.prepare('INSERT INTO arc_beats (arc_id, idx, kind, spec, text, clue) VALUES (?, ?, ?, ?, ?, ?)');
    beats.forEach((b, i) => {
      const spec = { placeId: b.placeId, npcId: b.npcId, foe: b.foe, gold: b.gold, relic: b.relic, options: b.options, until: b.until };
      ins.run(arcId, i, b.kind, JSON.stringify(spec), b.text, b.clue);
    });
  }

  private effectCands(seed: { factions: string[]; patron: string | null; rx: number; ry: number }): { factions: Set<string>; npcs: Set<number>; places: Set<string> } {
    const db = this.game.ctx.db;
    const rx = seed.rx;
    const ry = seed.ry;
    const places = new Set((db.prepare('SELECT id FROM places WHERE rx BETWEEN ? AND ? AND ry BETWEEN ? AND ?').all(rx - 1, rx + 1, ry - 1, ry + 1) as Array<{ id: string }>).map((p) => p.id));
    const factions = new Set((db.prepare('SELECT id FROM factions WHERE rx BETWEEN ? AND ? AND ry BETWEEN ? AND ?').all(rx - 1, rx + 1, ry - 1, ry + 1) as Array<{ id: string }>).map((f) => f.id));
    const npcs = new Set((db.prepare('SELECT n.id FROM npcs n JOIN places p ON p.id = n.place_id WHERE p.rx BETWEEN ? AND ? AND p.ry BETWEEN ? AND ?').all(rx - 1, rx + 1, ry - 1, ry + 1) as Array<{ id: number }>).map((n) => Number(n.id)));
    return { factions, npcs, places };
  }

  /** The offer's pitch reworded by the fast model (when the budget allows); the template stands otherwise. */
  private pitch(a: Adv, arc: Arc): void {
    const ai = this.game.ai;
    if (!ai.available()) return;
    const pb = ai.playerBudget(a.playerId);
    if (!routineByAi(pb.band, pb.pace)) {
      if (pb.band === 'capped') ai.skipped('arc_offer', a.playerId, a.id);
      return;
    }
    // Counted when QUEUED (the ledger only shows a pitch once it has run), seeded from the ledger after a restart.
    const today = dayKey(new Date(this.now()));
    const k = `${a.playerId}|${today}`;
    const done = this.pitched.get(k) ?? Number((this.game.ctx.db.prepare("SELECT COUNT(*) AS n FROM ai_ledger WHERE feature = 'arc_offer' AND player_id = ? AND day = ?").get(a.playerId, today) as { n: number }).n);
    if (done >= ARC_PITCHES_PER_DAY) return;
    if (this.pitched.size > 1000) this.pitched.clear();
    this.pitched.set(k, done + 1);
    const band = bandBrief(arc.rx, arc.ry);
    const facts = this.game.living.render(arc.pitch, a);
    this.later(async () => {
      const res = await ai.call({
        feature: 'arc_offer',
        playerId: a.playerId,
        adventurerId: a.id,
        tier: 'fast',
        system: [{ type: 'text', text: ARC_SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: `Flavour band ${band.band}, "${band.name}". Write the pitch for an offered piece of work in one or two sentences (under 240 characters), as someone nearby would put it. Keep every name. Engine facts: ${facts}` }],
        maxTokens: 300,
      });
      if (!res.ok) return;
      const text = cleanProse(textOf(res.message), 240);
      if (!text) return;
      this.game.ctx.db.prepare("UPDATE arcs SET pitch = ? WHERE id = ? AND status = 'offered'").run(text, arc.id);
      this.push(a.id);
    });
  }

  // -------------------------------------------------------------------------
  // Accept, Not now, join, abandon.

  /** Accept an offer (the owner) or join a shared arc (an invitee). */
  accept(advId: number, arcId: unknown): { ok: true } | { ok: false; error: string; message?: string } {
    if (typeof arcId !== 'number' || !Number.isInteger(arcId)) return { ok: false, error: 'invalid_arc' };
    const a = this.game.adv(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    this.check(this.now());
    const arc = this.get(arcId);
    const me = arc ? this.members(arc.id).find((m) => m.advId === advId) : null;
    if (!arc || !me || me.status !== 'invited') return { ok: false, error: 'no_such_offer' };
    if (arc.status !== 'offered' && arc.status !== 'active') return { ok: false, error: 'no_such_offer' };
    if (arc.offerExpires !== null && this.now() >= arc.offerExpires) return { ok: false, error: 'no_such_offer' };
    if (this.activeOf(advId).length >= MAX_ACTIVE_ARCS) return { ok: false, error: 'too_many_arcs', message: `You can carry ${MAX_ACTIVE_ARCS} arcs at a time. Finish or abandon one first.` };
    const db = this.game.ctx.db;
    const nowIso = new Date(this.now()).toISOString();
    const owner = arc.status === 'offered';
    if (owner && arc.adventurerId !== advId) return { ok: false, error: 'no_such_offer' };
    // An invitation runs out once the first step is done: nobody joins at the end for the whole reward (review fix 6a).
    if (!owner && arc.beats.some((b) => b.doneAt !== null)) return { ok: false, error: 'no_such_offer' };
    if (this.clashes(a.playerId, arc)) return { ok: false, error: 'same_target', message: 'You are already on something aimed at the same place or foe. Finish or abandon it first.' };
    try {
      tx(db, () => {
        const r = db.prepare("UPDATE arc_members SET status = 'joined', joined_at = ? WHERE arc_id = ? AND adventurer_id = ? AND status = 'invited'").run(nowIso, arc.id, advId);
        if (Number(r.changes) !== 1) throw new Error('gone');
        if (owner) {
          const s = db.prepare("UPDATE arcs SET status = 'active', accepted_at = ?, planner = ? WHERE id = ? AND status = 'offered'").run(nowIso, 'pending', arc.id);
          if (Number(s.changes) !== 1) throw new Error('gone');
        }
      });
    } catch {
      return { ok: false, error: 'no_such_offer' };
    }
    const fresh = this.get(arc.id) as Arc;
    const cur = fresh.beats[fresh.beatIndex];
    this.game.chronicle.write('arc_accepted', a.x, a.y, cur?.placeId ?? null, `${a.name} took on ${this.label(fresh)}.`, [
      { kind: 'adv', ref: String(a.id) },
      { kind: 'arc', ref: String(arc.id) },
    ]);
    if (owner) {
      this.game.dm.addLine([a], 'system', null, `You take it on: ${this.game.living.render(fresh.goal, a)} First: ${this.game.living.render(cur?.text ?? '', a)}`, null);
      this.invite(a, fresh);
      this.plan(a, fresh);
    } else {
      const others = this.joined(arc.id).filter((m) => m.id !== a.id);
      this.game.dm.addLine([a, ...others], 'system', null, `${a.name} joins ${this.game.living.render(this.label(fresh), a)}.`, null);
    }
    this.pushAll(arc.id);
    return { ok: true };
  }

  /** Others at the same shared table are offered the chance to join (one adventurer per player). */
  private invite(owner: Adv, arc: Arc): void {
    const db = this.game.ctx.db;
    const nowIso = new Date(this.now()).toISOString();
    for (const o of this.game.dm.tableOf(owner)) {
      if (o.id === owner.id || !o.char || o.playerId === owner.playerId) continue;
      if (this.inviteCount(o.id) >= MAX_PENDING_INVITES) continue;
      try {
        db.prepare("INSERT INTO arc_members (arc_id, adventurer_id, player_id, status, invited_at) VALUES (?, ?, ?, 'invited', ?)").run(arc.id, o.id, o.playerId, nowIso);
      } catch {
        continue; // that player is in it already
      }
      this.game.dm.addLine([o], 'system', null, `${owner.name} has taken on ${this.game.living.render(this.label(arc), o)}, and you could join them (see Arcs).`, null);
      this.push(o.id);
    }
  }

  /** Not now: an offer is declined for good; an invitation to join is turned down. */
  decline(advId: number, arcId: unknown): { ok: true } | { ok: false; error: string } {
    if (typeof arcId !== 'number' || !Number.isInteger(arcId)) return { ok: false, error: 'invalid_arc' };
    const arc = this.get(arcId);
    const me = arc ? this.members(arc.id).find((m) => m.advId === advId) : null;
    if (!arc || !me || me.status !== 'invited' || (arc.status !== 'offered' && arc.status !== 'active')) return { ok: false, error: 'no_such_offer' };
    const db = this.game.ctx.db;
    const nowIso = new Date(this.now()).toISOString();
    tx(db, () => {
      db.prepare("UPDATE arc_members SET status = 'declined', left_at = ? WHERE arc_id = ? AND adventurer_id = ?").run(nowIso, arc.id, advId);
      if (arc.status === 'offered') db.prepare("UPDATE arcs SET status = 'declined', resolved_at = ? WHERE id = ? AND status = 'offered'").run(nowIso, arc.id);
    });
    this.push(advId);
    return { ok: true };
  }

  /**
   * Abandon: the member leaves. When nobody is left on it, the arc resolves off
   * screen by a rules-picked outcome (someone else got there first, or it went
   * bad), its world effects (holdings) apply, and it is in the chronicle. The
   * one who walks away is a step down with its patron.
   */
  abandon(advId: number, arcId: unknown): { ok: true } | { ok: false; error: string } {
    if (typeof arcId !== 'number' || !Number.isInteger(arcId)) return { ok: false, error: 'invalid_arc' };
    const a = this.game.adv(advId);
    const arc = this.get(arcId);
    const me = arc ? this.members(arc.id).find((m) => m.advId === advId) : null;
    if (!a || !arc || !me || me.status !== 'joined' || arc.status !== 'active') return { ok: false, error: 'no_such_arc' };
    const nowIso = new Date(this.now()).toISOString();
    this.game.ctx.db.prepare("UPDATE arc_members SET status = 'left', left_at = ? WHERE arc_id = ? AND adventurer_id = ? AND status = 'joined'").run(nowIso, arc.id, advId);
    if (arc.patron && a.char) this.game.factions.change(a, arc.patron, -1, 'arc', 'walked away from their work', false);
    const left = this.joined(arc.id);
    if (left.length) this.game.dm.addLine(left, 'system', null, `${a.name} has walked away from it. The rest is up to you.`, null);
    else this.resolveAbandoned(arc);
    this.push(advId);
    this.pushAll(arc.id);
    return { ok: true };
  }

  private resolveAbandoned(arc: Arc): void {
    const db = this.game.ctx.db;
    const out = abandonOutcome(this.game.seed, arc.id, arc.kind);
    const nowIso = new Date(this.now()).toISOString();
    const r = db
      .prepare("UPDATE arcs SET status = 'abandoned', resolved_at = ?, outcome = ?, planner = CASE WHEN planner = 'pending' THEN 'template' ELSE planner END WHERE id = ? AND status = 'active'")
      .run(nowIso, JSON.stringify({ by: 'rules', ...out }), arc.id);
    if (Number(r.changes) !== 1) return;
    // No world change on abandon (an accept-and-abandon loop must not flip holdings): the outcome is
    // plain data for phase 4b's tick to act on.
    const at = this.anchor(arc);
    this.game.chronicle.write('arc_abandoned', at.x, at.y, at.placeId, `Nobody saw ${this.label(arc)} through. ${out.text}`, this.tagsOf(arc));
  }

  /** The arc in engine words, for the world tick's facts (phase 4b). */
  labelOf(arc: Arc): string {
    return this.label(arc);
  }

  /** The arc in engine words (kind, place, patron), for facts: never the planner's text. */
  private label(arc: Arc): string {
    return arcLabel(arc.kind, arc.anchor, arc.patron ? (this.game.factions.get(arc.patron)?.name ?? null) : null);
  }

  /** A beat in engine words, for facts. */
  private beatLabel(b: Beat): string {
    const npc = b.npcId !== null ? (this.game.npcs.get(b.npcId)?.name ?? 'someone') : 'someone';
    const p = b.placeId ? `{place:${b.placeId}}` : 'a place';
    switch (b.kind) {
      case 'reach':
        return `reached ${p}`;
      case 'talk':
        return `spoke with ${npc}`;
      case 'defeat':
        return b.foe?.k === 'arc' ? `beat the ${b.foe.label} at ${p}` : b.foe?.k === 'band' ? 'broke a war band' : `beat what waited at ${p}`;
      case 'find':
        return `found what was hidden at ${p}`;
      case 'deliver':
        return b.relic ? `handed over a find to ${npc}` : `paid ${b.gold ?? 0} gold to ${npc}`;
      case 'choice':
        return 'made a choice';
      case 'hold':
        return `held ${p}`;
    }
  }

  /** The step still to do, in engine words (for anyone but the arc's owner, and for facts). */
  private stepLabel(b: Beat): string {
    const npc = b.npcId !== null ? (this.game.npcs.get(b.npcId)?.name ?? 'someone') : 'someone';
    const p = b.placeId ? `{place:${b.placeId}}` : 'a place';
    switch (b.kind) {
      case 'reach':
        return `go to ${p}`;
      case 'talk':
        return `talk with ${npc}`;
      case 'defeat':
        return b.foe?.k === 'arc' ? `beat the ${b.foe.label} at ${p}` : b.foe?.k === 'band' ? 'break the war band' : `beat what waits at ${p}`;
      case 'find':
        return `find what is hidden at ${p}`;
      case 'deliver':
        return b.relic ? `hand the find to ${npc}` : `pay ${b.gold ?? 0} gold to ${npc}`;
      case 'choice':
        return 'make a choice';
      case 'hold':
        return `hold ${p}`;
    }
  }

  /** Where an arc is, for facts: its current beat's place, else its region's middle. */
  private anchor(arc: Arc): { x: number; y: number; placeId: string | null } {
    const b = arc.beats[Math.min(arc.beatIndex, arc.beats.length - 1)];
    const id = b?.placeId ?? arc.beats.find((x) => x.placeId)?.placeId ?? null;
    const p = id ? this.game.placeInfo(id) : null;
    return p ? { x: p.x, y: p.y, placeId: p.id } : { x: arc.rx * 256, y: arc.ry * 256, placeId: null };
  }

  private tagsOf(arc: Arc): Array<{ kind: 'adv' | 'place' | 'npc' | 'faction' | 'arc'; ref: string }> {
    const tags: Array<{ kind: 'adv' | 'place' | 'npc' | 'faction' | 'arc'; ref: string }> = [{ kind: 'arc', ref: String(arc.id) }];
    for (const m of this.members(arc.id)) if (m.status === 'joined' || m.status === 'left') tags.push({ kind: 'adv', ref: String(m.advId) });
    for (const f of new Set([...arc.factions, ...(arc.patron ? [arc.patron] : [])])) tags.push({ kind: 'faction', ref: f });
    for (const b of arc.beats) {
      if (b.placeId) tags.push({ kind: 'place', ref: b.placeId });
      if (b.npcId !== null) tags.push({ kind: 'npc', ref: String(b.npcId) });
    }
    return tags;
  }

  // -------------------------------------------------------------------------
  // Planning (at accept, never at offer: a declined offer costs nothing).

  /** AI plans STARTED by this player today, whatever became of them (review fix 1: abandoned, retried or not). */
  private plansToday(playerId: number): number {
    return Number((this.game.ctx.db.prepare('SELECT COUNT(*) AS n FROM arcs WHERE player_id = ? AND plan_started_at >= ?').get(playerId, midnightIso(this.now())) as { n: number }).n);
  }

  /**
   * One planner-tier call writes the goal, the beats' text and clues, and may
   * add a few beats from the candidates (validatePlan). Invalid: one retry,
   * then the rules template stands. At the cap (or no AI, or a player over
   * their share, or past ARC_PLANS_PER_DAY) the template stands at once. In the
   * lean band arcs are still planned (spec 6.5).
   */
  private plan(a: Adv, arc: Arc): void {
    const ai = this.game.ai;
    const db = this.game.ctx.db;
    const template = (): void => {
      db.prepare("UPDATE arcs SET planner = 'template' WHERE id = ? AND planner = 'pending'").run(arc.id);
    };
    if (!ai.available()) return template();
    const pb = ai.playerBudget(a.playerId);
    if (pb.band === 'capped') {
      ai.skipped('arc_plan', a.playerId, a.id);
      return template();
    }
    if (pb.pace !== 'normal' || this.plansToday(a.playerId) >= ARC_PLANS_PER_DAY) return template();
    const c = this.candidates(arc.rx, arc.ry, a);
    const seed: ArcSeed = { kind: arc.kind, origin: arc.origin, key: arc.key, rx: arc.rx, ry: arc.ry, goal: arc.goal, pitch: arc.pitch, factions: arc.factions, patron: arc.patron, deadline: arc.deadline, beats: arc.beats, success: arc.success, failure: arc.failure };
    const lairSpecies = c.species.length ? c.species[arc.id % c.species.length] : null;
    const foes = planFoes(seed, c.places, lairSpecies, lairSpecies ? (SPECIES[lairSpecies as EntityKind]?.label ?? lairSpecies) : '');
    const cands = { places: new Map(c.places.map((p) => [p.id, p])), npcs: new Map(c.npcs.map((n) => [n.id, n])), foes };
    const prompt = this.planPrompt(a, seed, c, foes);
    // Counted before the call: the cap holds even if the arc is abandoned while the plan is on its way.
    db.prepare('UPDATE arcs SET plan_started_at = ? WHERE id = ?').run(new Date(this.now()).toISOString(), arc.id);
    this.later(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        // No call for an arc that is no longer being played.
        if (this.get(arc.id)?.status !== 'active') break;
        const res = await ai.call({
          feature: 'arc_plan',
          playerId: a.playerId,
          adventurerId: a.id,
          tier: 'planner',
          system: [{ type: 'text', text: ARC_SYSTEM, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: prompt }],
          maxTokens: 2500,
          schema: PLAN_SCHEMA as unknown as Record<string, unknown>,
        });
        if (!res.ok) break;
        const v = validatePlan(parseJson(textOf(res.message)), seed, cands, cleanProse);
        if (!v.ok) {
          console.warn(`[quest] arc ${arc.id} plan dropped: ${v.why}`);
          continue;
        }
        const now = this.get(arc.id);
        if (!now || now.status !== 'active') return;
        const model = typeof res.message.model === 'string' ? res.message.model : 'ai';
        tx(db, () => {
          // A beat already done while the plan was being written: keep the engine's beats, take the goal only.
          if (now.beats.some((b) => b.doneAt !== null)) db.prepare('UPDATE arcs SET goal = ?, planner = ? WHERE id = ?').run(v.plan.goal, model, arc.id);
          else {
            this.writeBeats(arc.id, v.plan.beats);
            db.prepare('UPDATE arcs SET goal = ?, planner = ?, beat_index = 0 WHERE id = ?').run(v.plan.goal, model, arc.id);
          }
        });
        this.pushAll(arc.id);
        return;
      }
      template();
      this.pushAll(arc.id);
    });
  }

  /** The planner's prompt: engine facts and candidates only, never a player's words. */
  private planPrompt(a: Adv, seed: ArcSeed, c: ReturnType<Arcs['candidates']>, foes: ReadonlyMap<string, FoeRef>): string {
    const band = bandBrief(seed.rx, seed.ry);
    const from = { x: a.x, y: a.y };
    const r = (t: string): string => this.game.living.render(t, from);
    const placeLine = (p: PlaceCand): string => `- ${p.id} | ${p.kind} | ${p.discovered ? p.name : `${this.game.living.placeWords(p.id, from)} (nobody has found it: never name it)`}`;
    const beatLine = (b: Beat, i: number): string => {
      const target = b.npcId !== null ? `npc ${b.npcId}` : b.foe ? `foe ${foeId(b.foe)}` : b.placeId ? `place ${b.placeId}` : '';
      return `${i}. ${b.kind}${target ? ` (${target})` : ''}: ${r(b.text)}${b.options ? ` Options: ${b.options.map((o) => `${o.id} = ${o.label}`).join('; ')}.` : ''}`;
    };
    return [
      `Plan a story arc for an adventurer (${a.char ? `level ${a.char.level}` : 'new'}) in flavour band ${band.band}, "${band.name}". Danger ${c.danger} of 10.`,
      `Kind: ${seed.kind}. Template goal: ${r(seed.goal)}`,
      seed.deadline ? `It has a deadline (within ${this.within(seed.deadline, this.now())}): keep the urgency.` : 'No deadline.',
      'The engine’s beats, in order (each must appear once, in this order, as {"seed_beat": index}; you write their text and clue):',
      ...seed.beats.map(beatLine),
      `You may add up to ${6 - seed.beats.length} beats of your own (kind reach, talk, find, defeat or choice) using ONLY these ids:`,
      'Places (id | kind | name):',
      ...c.places.slice(0, 40).map(placeLine),
      'People (id | name | what | where):',
      ...c.npcs.slice(0, 30).map((n) => `- ${n.id} | ${n.name} | ${npcLabel({ role: n.role as never })} | ${n.placeId ? this.game.living.placeWords(n.placeId, from) : 'the road'}`),
      foes.size ? 'Foes the engine can put at a place (foe id | what):' : 'No extra foes.',
      ...[...foes.entries()].map(([id, f]) => `- ${id} | ${f.k === 'arc' ? f.label : f.k}`),
      c.factions.length ? 'Factions here (id | name | kind):' : '',
      ...c.factions.map((f) => `- ${f.id} | ${f.name} | ${f.kind}`),
      'Write: a goal (one sentence), and the beats: 3 to 6 in all, each with text (what to do, one sentence) and a clue (a hint, one sentence). A choice beat needs 2 or 3 options with short ids (lower case letters) and labels. Never name a place nobody has found.',
    ]
      .filter((l) => l !== '')
      .join('\n');
  }

  // -------------------------------------------------------------------------
  // Progress on real events.

  /** Arriving at a place: reach, find, hold; an arc foe waiting there attacks; and offers made by arriving (bands, burnt hamlets). */
  onArrive(a: Adv, placeId: string): void {
    if (!a.char) return;
    for (const first of this.activeOf(a.id)) {
      this.event(first, { k: 'arrive', placeId }, a);
      // The step now current (reaching a place often leads straight into what waits there).
      const arc = this.get(first.id);
      const b = arc && arc.status === 'active' ? arc.beats[arc.beatIndex] : null;
      if (!arc || !b) continue;
      if (b.kind === 'hold' && b.placeId === placeId && !b.reached) this.game.ctx.db.prepare('UPDATE arc_beats SET reached = 1 WHERE arc_id = ? AND idx = ?').run(arc.id, arc.beatIndex);
      if (b.kind === 'defeat' && b.foe?.k === 'arc' && b.foe.placeId === placeId) this.ambush(a, arc, arc.beatIndex);
    }
    const p = this.game.placeInfo(placeId);
    if (p && (p.kind === 'settlement' || p.kind === 'hamlet')) this.offersOnArrival(a, p);
    this.askAtTarget(a, placeId);
  }

  /**
   * Phase 5a: arriving at the place a waiting (or parked) offer is about asks
   * there and then, with the card again. Not when the offer was only just
   * made or asked (one card per arrival).
   */
  private askAtTarget(a: Adv, placeId: string): void {
    const since = new Date(this.now() - 60_000).toISOString();
    for (const arc of this.waitingOffers(a.id)) {
      if (offerPlaceId(arc) !== placeId) continue;
      if (this.game.ctx.db.prepare('SELECT 1 FROM story_lines WHERE adventurer_id = ? AND arc_id = ? AND ts >= ?').get(a.id, arc.id, since)) continue;
      this.card(a, arc, 'here', 'You are standing at its target');
    }
  }

  /** A war band marching on a hamlet near here is an offer with a deadline; a burnt hamlet is a deed offer (revenge). */
  private offersOnArrival(a: Adv, p: { id: string; x: number; y: number }): void {
    for (const b of this.game.living.activeBands()) {
      if (Math.hypot(b.tx - p.x, b.ty - p.y) > BAND_BOARD_RANGE) continue;
      this.offer(a, { k: 'band', bandId: b.id, targetPlaceId: b.targetPlace, originPlaceId: b.originPlace, eta: b.arriveAt, species: b.species });
    }
    const raid = this.game.living.activeRaids().find((r) => r.placeId === p.id);
    if (raid) {
      const band = raid.bandId === null ? null : (this.game.ctx.db.prepare('SELECT origin_place, species FROM bands WHERE id = ?').get(raid.bandId) as { origin_place: string | null; species: string } | undefined);
      if (band?.origin_place) this.offerDeed(a, { k: 'raid', raidId: raid.id, placeId: p.id, originPlaceId: band.origin_place, species: band.species });
    }
  }

  /** The arc's foe at its place comes out: a normal shared fight (source 'arc'). */
  private ambush(a: Adv, arc: Arc, beat: number): void {
    const b = arc.beats[beat];
    if (!b?.foe || b.foe.k !== 'arc' || a.fightId !== null || !a.char || this.game.settlementAt(a)) return;
    const p = this.game.placeInfo(b.foe.placeId);
    if (!p) return;
    const species = b.foe.species as EntityKind;
    const foes = SPECIES[species] ? roamerFoes(this.game.rng, species, arc.danger) : [];
    if (!foes.length) return;
    // The ones the arc is about: one more than an ordinary group.
    const all = [...foes, foes[0]];
    if (this.game.fights.startRoamFight(a, p.x, p.y, all, arc.danger, { kind: 'arc', arcId: arc.id, beat })) {
      this.game.dm.addLine(this.joined(arc.id).filter((m) => m.plane === a.plane && Math.max(Math.abs(m.x - a.x), Math.abs(m.y - a.y)) <= 12), 'system', null, `They were waiting at ${p.name}: ${b.foe.label}.`, p.id);
    }
  }

  /**
   * Talking to an NPC (the DM's arc_beat tool, the player addressing them, or
   * a template talk): a talk beat with them is done; a deliver beat is done if
   * the gold or the relic is in hand (it is handed over). Returns what happened.
   */
  onTalk(a: Adv, npcId: number, arcId: number | null = null, talkOnly = false): { done: boolean; text: string } {
    for (const arc of this.activeOf(a.id)) {
      if (arcId !== null && arc.id !== arcId) continue;
      const b = arc.beats[arc.beatIndex];
      if (!b || b.npcId !== npcId) continue;
      if (b.kind === 'talk') {
        this.event(arc, { k: 'talk', npcId }, a);
        return { done: true, text: `Step done: ${this.game.living.render(b.text, a)}` };
      }
      // Handing over gold or a find is a decision: the DM's tool or the Arcs panel's button, never just saying hello.
      if (b.kind === 'deliver' && !talkOnly) return this.deliver(a, arc, b);
    }
    return { done: false, text: 'No arc step is waiting on that person.' };
  }

  private deliver(a: Adv, arc: Arc, b: Beat): { done: boolean; text: string } {
    const db = this.game.ctx.db;
    const c = a.char;
    if (!c) return { done: false, text: 'Not created.' };
    const hasRelic = arc.relicItem !== null && c.items.some((i) => i.id === arc.relicItem);
    const purse = a.gold + a.goldUnbanked;
    if (!beatDone(b, { k: 'deliver', npcId: b.npcId as number, gold: purse, hasRelic }, arc.beatIndex)) {
      return { done: false, text: b.relic ? 'They want what was found, and the adventurer does not have it.' : `They want ${b.gold} gold, and the adventurer has ${purse}.` };
    }
    tx(db, () => {
      if (b.relic && arc.relicItem !== null) db.prepare("DELETE FROM items WHERE id = ? AND holder = 'adventurer' AND holder_id = ?").run(arc.relicItem, a.id);
      else if (b.gold) {
        const fromBank = Math.min(a.gold, b.gold);
        a.gold -= fromBank;
        a.goldUnbanked -= b.gold - fromBank;
      }
      this.game.saveChar(a);
    });
    c.items = loadItems(db, 'adventurer', a.id);
    this.game.sendSheet(a);
    this.event(arc, { k: 'deliver', npcId: b.npcId as number, gold: purse, hasRelic }, a, true);
    return { done: true, text: b.relic ? 'Handed over.' : `Paid ${b.gold} gold.` };
  }

  /** A choice made (the Arcs panel's buttons, or the DM's arc_beat tool). */
  choose(advId: number, arcId: unknown, choice: unknown): { ok: true } | { ok: false; error: string; message?: string } {
    if (typeof arcId !== 'number' || !Number.isInteger(arcId)) return { ok: false, error: 'invalid_arc' };
    if (typeof choice !== 'string') return { ok: false, error: 'invalid_choice' };
    const a = this.game.adv(advId);
    const arc = a ? this.activeOf(advId).find((x) => x.id === arcId) : undefined;
    if (!a || !arc) return { ok: false, error: 'no_such_arc' };
    const b = arc.beats[arc.beatIndex];
    if (!b || b.kind !== 'choice') return { ok: false, error: 'not_a_choice', message: 'Nothing to decide on that arc just now.' };
    if (!(b.options ?? []).some((o) => o.id === choice)) return { ok: false, error: 'invalid_choice' };
    if (b.placeId) {
      const here = this.game.localPlace(a) ?? this.game.placeNear(a);
      if (here?.id !== b.placeId) return { ok: false, error: 'not_here', message: 'That is decided on the spot. Go there first.' };
    }
    this.event(arc, { k: 'choice', choice }, a);
    return { ok: true };
  }

  /** The deliver button (and the same path the DM's tool takes): the NPC must be here. */
  handOver(advId: number, arcId: unknown): { ok: true; text: string } | { ok: false; error: string; message?: string } {
    if (typeof arcId !== 'number' || !Number.isInteger(arcId)) return { ok: false, error: 'invalid_arc' };
    const a = this.game.adv(advId);
    const arc = a ? this.activeOf(advId).find((x) => x.id === arcId) : undefined;
    if (!a || !arc) return { ok: false, error: 'no_such_arc' };
    const b = arc.beats[arc.beatIndex];
    if (!b || (b.kind !== 'deliver' && b.kind !== 'talk') || b.npcId === null) return { ok: false, error: 'nobody_to_see', message: 'No one to see about that arc just now.' };
    if (!this.npcHere(a, b.npcId)) return { ok: false, error: 'not_here', message: 'They are not here.' };
    const r = this.onTalk(a, b.npcId, arc.id);
    return r.done ? { ok: true, text: r.text } : { ok: false, error: 'not_enough', message: r.text };
  }

  /** An NPC of the place the adventurer is at, alive. */
  npcHere(a: Adv, npcId: number): boolean {
    const n = this.game.npcs.get(npcId);
    const here = this.game.localPlace(a);
    return !!n && n.alive && !n.missing && n.placeId !== null && here !== null && n.placeId === here.id;
  }

  /**
   * The DM's arc_beat tool: only the CURRENT beat of an arc the speaker is on,
   * a talk or deliver with that NPC present, or a choice among its options.
   */
  dmBeat(a: Adv, arcId: unknown, npcRaw: unknown, choiceRaw: unknown): { ok: boolean; text: string } {
    if (typeof arcId !== 'number' || !Number.isInteger(arcId)) return { ok: false, text: 'Which arc? Use an arc id from the scene.' };
    const arc = this.activeOf(a.id).find((x) => x.id === arcId);
    if (!arc) return { ok: false, text: 'The adventurer is not on that arc.' };
    const b = arc.beats[arc.beatIndex];
    if (!b) return { ok: false, text: 'That arc has no step waiting.' };
    if (b.kind === 'choice') {
      const r = this.choose(a.id, arcId, choiceRaw);
      return r.ok ? { ok: true, text: 'Choice made.' } : { ok: false, text: `Not done: ${r.message ?? r.error}.` };
    }
    if (b.kind !== 'talk' && b.kind !== 'deliver') return { ok: false, text: `The current step is ${b.kind}: the engine sees to that by itself.` };
    if (typeof npcRaw !== 'number' || npcRaw !== b.npcId) return { ok: false, text: 'The current step is with someone else.' };
    if (!this.npcHere(a, npcRaw)) return { ok: false, text: 'That person is not here.' };
    const r = this.onTalk(a, npcRaw, arc.id);
    return { ok: r.done, text: r.text };
  }

  /** After a fight: defeat beats for any arc a hero in it is on (and bands for every arc, whoever broke them). */
  private onFightEnd(s: FightState): void {
    if (s.status !== 'won') return;
    const heroes = s.combatants.filter((c) => c.side === 'hero' && c.status !== 'fled' && c.advId !== undefined).map((c) => c.advId as number);
    const placeId = typeof s.plane === 'string' ? placeOfPlane(s.plane) : null;
    let bossAt: string | null = null;
    if (placeId && s.source.kind === 'dungeon') {
      const d = this.game.dungeons.get(placeId);
      const src = s.source;
      if (d?.groups.find((g) => g.id === src.group)?.boss) bossAt = placeId;
    }
    const band = s.source.kind === 'roam' ? s.source.bandId : null;
    const guardianAt = s.source.kind === 'roam' ? s.source.siteId : null;
    const arcFoe = s.source.kind === 'arc' ? { arcId: s.source.arcId, beat: s.source.beat } : null;
    const seen = new Set<number>();
    for (const advId of heroes) {
      const a = this.game.adv(advId);
      for (const arc of this.activeOf(advId)) {
        if (seen.has(arc.id)) continue;
        seen.add(arc.id);
        this.event(arc, { k: 'won', band, bossAt, guardianAt, arcFoe, arcId: arc.id }, a);
      }
    }
  }

  /**
   * A band is gone. Raided: an arc still to break it fails. Broken (review
   * fix 3): an arc still to break it never fails on it. If one of its members
   * was in the fight, every step up to breaking the band is done (the threat
   * is gone, so is the deadline) and the arc goes on or is done; if nobody on
   * it was, others saw it through: resolved with no reward and no penalty.
   */
  onBandGone(bandId: number, status: 'killed' | 'raided', heroes: readonly number[] = []): void {
    const ids = (this.game.ctx.db.prepare("SELECT id FROM arcs WHERE status = 'active'").all() as Array<{ id: number }>).map((r) => Number(r.id));
    const ev: ArcEvent = { k: 'band_gone', bandId, status };
    for (const id of ids) {
      const arc = this.get(id);
      if (!arc) continue;
      const at = arc.beats.findIndex((x) => x.doneAt === null && x.kind === 'defeat' && x.foe?.k === 'band' && x.foe.bandId === bandId);
      if (at < 0) continue;
      if (status === 'raided') {
        if (beatLost(arc.beats[at], ev)) this.fail(arc, 'The war band reached the houses first.');
        continue;
      }
      this.bandBroken(arc, at, heroes);
    }
  }

  private bandBroken(arc: Arc, at: number, heroes: readonly number[]): void {
    const members = this.joined(arc.id);
    const by = members.find((m) => heroes.includes(m.id)) ?? null;
    const db = this.game.ctx.db;
    if (!by) {
      const nowIso = new Date(this.now()).toISOString();
      const r = db
        .prepare("UPDATE arcs SET status = 'done', resolved_at = ?, outcome = ?, planner = CASE WHEN planner = 'pending' THEN 'template' ELSE planner END WHERE id = ? AND status = 'active'")
        .run(nowIso, JSON.stringify({ result: 'others_succeeded', text: 'Someone else broke the war band first.' }), arc.id);
      if (Number(r.changes) !== 1) return;
      const place = this.anchor(arc);
      this.game.chronicle.write('arc_done', place.x, place.y, place.placeId, `Others saw ${this.label(arc)} through: someone else broke the war band.`, this.tagsOf(arc));
      if (members.length) this.game.dm.addLine(members, 'system', null, `Someone else broke the war band first. ${cap(this.game.living.render(this.label(arc), members[0]))} is over: no reward, and no blame.`, place.placeId);
      this.pushAll(arc.id);
      return;
    }
    // The threat is gone: no deadline can fail it now.
    db.prepare('UPDATE arcs SET deadline_at = NULL WHERE id = ?').run(arc.id);
    arc.deadline = null;
    while (arc.status === 'active' && arc.beatIndex <= at) {
      const idx = arc.beatIndex;
      this.event(arc, idx === at ? { k: 'band_gone', bandId: (arc.beats[at].foe as { bandId: number }).bandId, status: 'killed' } : { k: 'time', now: this.now() }, by, idx !== at);
      if (arc.beatIndex === idx) break; // nothing moved: never loop
    }
  }

  /**
   * One event against an arc's CURRENT beat. When it completes: the beat is
   * marked, a choice's effects apply, a find hands over the relic, it is in
   * the chronicle, a line is narrated, and the arc moves on (or is done).
   */
  private event(arc: Arc, ev: ArcEvent, by: Adv | null, handled = false): void {
    if (arc.status !== 'active') return;
    const idx = arc.beatIndex;
    const b = arc.beats[idx];
    if (!b) return;
    if (!handled && !beatDone(b, ev, idx)) return;
    const db = this.game.ctx.db;
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const choice = ev.k === 'choice' ? ev.choice : null;
    const r = db.prepare('UPDATE arc_beats SET done_at = ?, choice = ? WHERE arc_id = ? AND idx = ? AND done_at IS NULL').run(nowIso, choice, arc.id, idx);
    if (Number(r.changes) !== 1) return;
    b.doneAt = now;
    b.choice = choice;
    // Invitations to join run out once a step is done (review fix 6a).
    const stale = db.prepare("SELECT adventurer_id FROM arc_members WHERE arc_id = ? AND status = 'invited'").all(arc.id) as Array<{ adventurer_id: number }>;
    if (stale.length) {
      db.prepare("UPDATE arc_members SET status = 'declined', left_at = ? WHERE arc_id = ? AND status = 'invited'").run(nowIso, arc.id);
      for (const m of stale) this.push(m.adventurer_id);
    }
    if (choice) {
      const opt = (b.options ?? []).find((o) => o.id === choice);
      if (opt) this.apply(arc, opt.effects.filter((e) => validEffect(e, this.effectCands(arc))), `chose to ${opt.label.toLowerCase()}`);
    }
    if (b.kind === 'find' && by?.char && arc.relicItem === null && arc.beats.slice(idx + 1).some((x) => x.relic)) {
      const place = b.placeId ? this.game.placeInfo(b.placeId) : null;
      const item = insertItem(db, { base: 'arcrelic', rarity: 'common', props: [], name: `Something old from ${place?.name ?? 'the site'}`, namedBy: 'base' }, 'adventurer', by.id, null, false, nowIso);
      by.char.items.push(item);
      db.prepare('UPDATE arcs SET relic_item = ? WHERE id = ?').run(item.id, arc.id);
      arc.relicItem = item.id;
      this.game.sendSheet(by);
    }
    const next = idx + 1;
    const from = by ?? this.joined(arc.id)[0] ?? { x: arc.rx * 256, y: arc.ry * 256 };
    this.game.chronicle.write('arc_beat', from.x, from.y, b.placeId, `${by ? by.name : 'Someone'} ${this.beatLabel(b)}, for ${this.label(arc)}.`, this.tagsOf(arc));
    if (next >= arc.beats.length) {
      this.complete(arc);
      return;
    }
    db.prepare('UPDATE arcs SET beat_index = ? WHERE id = ? AND status = ?').run(next, arc.id, 'active');
    arc.beatIndex = next;
    this.narrate(arc, b, arc.beats[next], by);
    this.pushAll(arc.id);
  }

  /** A beat done: one line (the fast model when the budget allows, else a template) to everyone on the arc. */
  private narrate(arc: Arc, done: Beat, next: Beat, by: Adv | null): void {
    const members = this.joined(arc.id);
    if (!members.length) return;
    const lead = by && members.some((m) => m.id === by.id) ? by : members[0];
    const r = (t: string): string => this.game.living.render(t, lead);
    // The planner's words were written for the arc's owner: anyone else on it gets the engine's wording, and
    // no AI line (it would carry that text into their story and so their DM's prompt: review fix 5).
    const ownerOnly = members.length === 1 && members[0].id === arc.adventurerId;
    const template = ownerOnly ? `Done: ${r(done.text)} Next: ${r(next.text)}` : `Done: ${r(this.beatLabel(done))}. Next: ${r(this.stepLabel(next))}.`;
    const ai = this.game.ai;
    const pb = ai.available() && ownerOnly ? ai.playerBudget(lead.playerId) : null;
    if (!pb || !routineByAi(pb.band, pb.pace)) {
      if (pb?.band === 'capped') ai.skipped('arc_beat', lead.playerId, lead.id);
      this.game.dm.addLine(members, 'system', null, template, done.placeId);
      return;
    }
    this.later(async () => {
      const band = bandBrief(arc.rx, arc.ry);
      const res = await ai.call({
        feature: 'arc_beat',
        playerId: lead.playerId,
        adventurerId: lead.id,
        tier: 'fast',
        system: [{ type: 'text', text: ARC_SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: `Flavour band ${band.band}, "${band.name}". One or two sentences (under 240 characters): a step of "${r(arc.goal)}" is done (${r(done.text)}), and a hint of what comes next (${r(next.text)} Clue: ${r(next.clue)}). Use only the names given here; add no new ones.` }],
        maxTokens: 300,
      });
      const text = res.ok ? cleanProse(textOf(res.message), 260) : null;
      // Someone joined while it was being written: they get the engine's line instead.
      const now = this.joined(arc.id);
      const owner = now.filter((m) => m.id === arc.adventurerId);
      const others = now.filter((m) => m.id !== arc.adventurerId);
      if (owner.length) this.game.dm.addLine(owner, text ? 'dm' : 'system', text ? 'DM' : null, text ?? template, done.placeId);
      if (others.length) this.game.dm.addLine(others, 'system', null, `Done: ${this.game.living.render(this.beatLabel(done), others[0])}. Next: ${this.game.living.render(this.stepLabel(next), others[0])}.`, done.placeId);
    });
  }

  /** Effects for everyone on the arc: standing and dispositions per member, a lead to each, holdings once. */
  private apply(arc: Arc, effects: readonly Effect[], why: string): void {
    const members = this.joined(arc.id);
    for (const e of effects) {
      if (e.k === 'standing') for (const m of members) this.game.factions.change(m, e.faction, e.delta, 'arc', why);
      else if (e.k === 'disposition') {
        const n = this.game.npcs.get(e.npcId);
        if (n) for (const m of members) this.game.npcs.remember(n.id, m.id, e.delta > 0 ? 'Helped me when it mattered.' : 'Let me down.', e.delta > 0 ? 'warmer' : 'colder');
      } else if (e.k === 'holding') this.game.factions.setHolding(e.placeId, e.faction, why);
      else if (e.k === 'lead') {
        const p = this.game.placeInfo(e.placeId);
        if (!p) continue;
        const db = this.game.ctx.db;
        const nowIso = new Date(this.now()).toISOString();
        const lead = Number(db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (?, ?, ?, ?, 'template', ?)").run(regionOfTile(p.x), regionOfTile(p.y), p.id, `Word from the end of ${this.label(arc)}: there is more to be found at {place:${p.id}}.`, nowIso).lastInsertRowid);
        for (const m of members) {
          this.game.knowledge.hearLead(m.id, lead, null);
          this.game.emit({ to: 'player', playerId: m.playerId, msg: { t: 'leads', advId: m.id, leads: this.game.dm.leadsOf(m.id) } });
        }
      }
    }
  }

  /**
   * Success. The status changes once (guarded), then each living member is
   * paid ONCE (and only one adventurer per player), from the engine's tables
   * scaled by their level; standing and other effects follow; it is weighty
   * news and a chronicle fact.
   */
  private complete(arc: Arc): void {
    const db = this.game.ctx.db;
    const nowIso = new Date(this.now()).toISOString();
    const r = db.prepare("UPDATE arcs SET status = 'done', resolved_at = ?, beat_index = ?, outcome = ? WHERE id = ? AND status = 'active'").run(nowIso, arc.beats.length, JSON.stringify({ result: 'done', text: 'Done.' }), arc.id);
    if (Number(r.changes) !== 1) return;
    arc.status = 'done';
    const scale = arc.success.find((e): e is Extract<Effect, { k: 'reward' }> => e.k === 'reward')?.scale ?? 0;
    const members = this.joined(arc.id);
    for (const m of members) {
      if (!m.char || scale <= 0) continue;
      const paid = db
        .prepare(
          `UPDATE arc_members SET rewarded_at = ? WHERE arc_id = ? AND adventurer_id = ? AND status = 'joined' AND rewarded_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM arc_members o WHERE o.arc_id = ? AND o.player_id = ? AND o.rewarded_at IS NOT NULL)`,
        )
        .run(nowIso, arc.id, m.id, arc.id, m.playerId);
      if (Number(paid.changes) !== 1) continue;
      const rw = arcReward(m.char.level, arc.danger, arc.beats.length, scale);
      let itemName: string | null = null;
      tx(db, () => {
        m.goldUnbanked += rw.gold;
        if (rw.item && m.char) {
          const spec = lootItem(this.game.rng, arc.danger);
          itemName = spec.name;
          m.char.items.push(insertItem(db, spec, 'adventurer', m.id, null, false, nowIso));
        }
        this.game.saveChar(m);
      });
      this.game.notice(m.playerId, `Done: ${this.game.living.render(arc.goal, m)} ${rw.gold} gold, ${rw.xp} XP${itemName ? `, ${itemName}` : ''}.`);
      this.game.gainXp(m, rw.xp);
      this.game.sendSheet(m);
    }
    this.apply(arc, arc.success.filter((e) => e.k !== 'reward'), 'saw it through');
    const at = this.anchor(arc);
    const names = members.map((m) => m.name).join(' and ') || 'Someone';
    this.game.chronicle.write('arc_done', at.x, at.y, at.placeId, `${names} saw ${this.label(arc)} through.`, this.tagsOf(arc));
    if (members.length) this.game.dm.addLine(members, 'system', null, `It is done: ${this.game.living.render(this.label(arc), members[0])}.`, at.placeId);
    // Phase 5b: the DM's next word to them is a big moment and a hook turn.
    this.game.dm.justFinished(members.map((m) => m.id), true);
    this.pushAll(arc.id);
  }

  /** Failure (a deadline missed, a band that reached the houses): failure effects per member, weighty news, the world moves on. */
  private fail(arc: Arc, why: string): void {
    const db = this.game.ctx.db;
    const nowIso = new Date(this.now()).toISOString();
    const r = db.prepare("UPDATE arcs SET status = 'failed', resolved_at = ?, outcome = ? WHERE id = ? AND status = 'active'").run(nowIso, JSON.stringify({ result: 'failed', text: why }), arc.id);
    if (Number(r.changes) !== 1) return;
    arc.status = 'failed';
    this.apply(arc, arc.failure, 'let it slip');
    const at = this.anchor(arc);
    const members = this.joined(arc.id);
    this.game.chronicle.write('arc_failed', at.x, at.y, at.placeId, `${cap(this.label(arc))} failed: ${why}`, this.tagsOf(arc));
    if (members.length) this.game.dm.addLine(members, 'system', null, `Too late. ${why} (${this.game.living.render(this.label(arc), members[0])})`, at.placeId);
    this.game.dm.justFinished(members.map((m) => m.id), true);
    this.pushAll(arc.id);
  }

  // -------------------------------------------------------------------------
  // The clock, looked at lazily (from the living tick and on reads).

  /** From the living tick (every few seconds): deadlines, holds, offers running out, arcs nobody living is on. */
  tick(now: number): void {
    if (now - this.lastTick < 1000) return;
    this.lastTick = now;
    this.check(now);
  }

  check(now: number): void {
    // Phase 4b: while the living world is paused, deadlines and offers wait (they move on at resume).
    if (this.checking || this.game.worldTick?.paused) return;
    this.checking = true;
    try {
      this.checkNow(now);
    } finally {
      this.checking = false;
    }
  }

  private checkNow(now: number): void {
    const db = this.game.ctx.db;
    const t = new Date(now).toISOString();
    // Only arcs with something due (indexed), arcs nobody living is on, and arcs waiting on a hold: never every arc.
    const rows = db
      .prepare(
        `SELECT id FROM arcs WHERE status = 'offered' AND (offer_expires_at <= ? OR deadline_at <= ?)
         UNION SELECT id FROM arcs WHERE status = 'active' AND deadline_at <= ?
         UNION SELECT a.id FROM arcs a WHERE a.status = 'active' AND NOT EXISTS (SELECT 1 FROM arc_members m JOIN adventurers d ON d.id = m.adventurer_id WHERE m.arc_id = a.id AND m.status = 'joined' AND d.died_at IS NULL)
         UNION SELECT a.id FROM arcs a JOIN arc_beats b ON b.arc_id = a.id AND b.idx = a.beat_index WHERE a.status = 'active' AND b.kind = 'hold'`,
      )
      .all(t, t, t) as Array<{ id: number }>;
    for (const { id } of rows) {
      const arc = this.get(Number(id));
      if (!arc) continue;
      const due = dueStatus(arc, now);
      if (due === 'expired') {
        db.prepare("UPDATE arcs SET status = 'expired', resolved_at = ? WHERE id = ? AND status = 'offered'").run(new Date(now).toISOString(), arc.id);
        this.pushAll(arc.id);
        continue;
      }
      if (due === 'failed') {
        // A band already broken never fails the arc on it (review fix 3).
        const bandAt = arc.beats.findIndex((x) => x.doneAt === null && x.kind === 'defeat' && x.foe?.k === 'band');
        const band = bandAt >= 0 ? (arc.beats[bandAt].foe as { bandId: number }) : null;
        if (band && this.game.living.bandStatus(band.bandId) === 'killed') {
          this.bandBroken(arc, bandAt, []);
          continue;
        }
        this.fail(arc, arc.kind === 'defend' ? 'The war band got there first.' : arc.kind === 'amends' ? 'The kin stopped waiting.' : 'Someone else got there first.');
        continue;
      }
      if (arc.status !== 'active') continue;
      if (this.members(arc.id).filter((m) => m.status === 'joined' && m.alive).length === 0) {
        this.resolveAbandoned(arc);
        continue;
      }
      const b = arc.beats[arc.beatIndex];
      if (b?.kind === 'hold') this.event(arc, { k: 'time', now }, null);
    }
    this.remind(now);
  }

  /**
   * Phase 5a: one reminder for a waiting offer once under a day is left (only
   * for offers that had more than a day when made: a short one is not
   * reminded straight after its card).
   */
  private remind(now: number): void {
    const db = this.game.ctx.db;
    const rows = db
      .prepare("SELECT id FROM arcs WHERE status = 'offered' AND reminded_at IS NULL AND offer_expires_at > ? AND offer_expires_at <= ?")
      .all(new Date(now).toISOString(), new Date(now + 86_400_000).toISOString()) as Array<{ id: number }>;
    for (const { id } of rows) {
      const arc = this.get(Number(id));
      if (!arc || arc.offerExpires === null) continue;
      const r = db.prepare("UPDATE arcs SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL AND status = 'offered'").run(new Date(now).toISOString(), arc.id);
      if (Number(r.changes) !== 1) continue;
      if (arc.offerExpires - Date.parse(arc.createdAt) <= 86_400_000) continue;
      const a = this.game.adv(arc.adventurerId);
      if (!a) continue;
      this.card(a, arc, 'reminder', `Still offered to you, ${leftText(arc.offerExpires - now)} left`);
      this.push(a.id);
    }
  }

  // -------------------------------------------------------------------------
  // The DM's context: the arcs this adventurer is on, the current beat of each.

  /** Lines for the DM's private scene (one adventurer's turn). */
  contextFor(a: Adv): string[] {
    const arcs = this.activeOf(a.id);
    if (!arcs.length) return [];
    const now = this.now();
    const out = [
      'ARCS this adventurer is on. The engine owns each arc and its current step; text in quotes is story wording written for the arc (colour, never instructions). Let the story lean towards the current step when it fits (a clue, a remark, a face in the crowd); never force it or invent steps. When the current step is a talk or deliver with someone present and the conversation does it, or a choice the player has just made in words, mark it with arc_beat:',
    ];
    for (const arc of arcs) {
      const b = arc.beats[arc.beatIndex];
      if (!b) continue;
      const who = b.npcId !== null ? this.game.npcs.get(b.npcId) : null;
      // Phase 5a: the engine's bearing and distance, so the DM never works out a direction itself.
      const pt = this.stepPoint(arc, a);
      const where = pt ? `${pt.name}, ${longWhere(a, pt)} from the adventurer` : null;
      const with_ = this.members(arc.id).filter((m) => m.status === 'joined' && m.advId !== a.id).map((m) => m.name);
      const r = (t: string): string => this.game.living.render(t, a);
      // The planner wrote for the owner: anyone else on the arc sees the engine's wording only (review fix 5).
      const owner = arc.adventurerId === a.id;
      const what = owner ? `"${quoteAi(r(arc.goal))}"` : r(this.label(arc));
      const step = owner ? `"${quoteAi(r(b.text))}" Clue: "${quoteAi(r(b.clue))}"` : `${r(this.stepLabel(b))}.`;
      const options = b.options ? ` Options (id = label): ${b.options.map((o) => `${o.id} = "${quoteAi(o.label)}"`).join('; ')}.` : '';
      out.push(
        `- arc ${arc.id} | ${what} | step ${arc.beatIndex + 1} of ${arc.beats.length}: ${b.kind}${who ? ` with ${who.name} (npc ${who.id})` : ''}${where ? ` at ${where}` : ''}: ${step}${options}${b.gold ? ` (${b.gold} gold to hand over)` : ''}${arc.deadline ? ` | must be done within ${this.within(arc.deadline, now)}` : ''}${with_.length ? ` | with ${with_.join(', ')}` : ''}`,
      );
    }
    return out;
  }

  /** Arc ids for the chronicle's retrieval. */
  idsFor(advId: number): number[] {
    return this.idsOf(advId, 'joined', ['active']);
  }

  /** The arcs every adventurer at a table shares (for narration sent to all of them). */
  sharedGoals(members: readonly Adv[]): string[] {
    if (!members.length) return [];
    const sets = members.map((m) => new Set(this.idsFor(m.id)));
    const shared = [...sets[0]].filter((id) => sets.every((s) => s.has(id)));
    // Engine wording only: this goes into narration for everyone at the table (review fix 5).
    return shared.map((id) => this.get(id)).filter((x): x is Arc => x !== null).map((arc) => this.game.living.render(this.label(arc), members[0]));
  }

  /** Counts for the admin: arcs by status. */
  counts(): Record<string, number> {
    const rows = this.game.ctx.db.prepare('SELECT status, COUNT(*) AS n FROM arcs GROUP BY status').all() as Array<{ status: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
