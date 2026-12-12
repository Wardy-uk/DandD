// Settlement NPCs (phase 3): who runs each service, the locals and guards,
// what each remembers about each adventurer, killing them, wanted adventurers
// and bounties, and talked-down prices. Everything time-based is evaluated
// lazily from the injected clock (on entry, on read): no cron.
import { BOUNTY_ATTACK, BOUNTY_KILL, BOUNTY_PER_LEVEL, NPC_REPLACE_MS, WANTED_MS } from '../rules/tuning.ts';
import { STANDING_EVENTS } from '../rules/factions.ts';
import type { FightState } from '../rules/fight.ts';
import { npcName } from '../world/names.ts';
import { LANE_LENGTH, SQUARE_HALF, regionPlan } from '../world/regions.ts';
import type { PlacePlan, SiteKind } from '../world/regions.ts';
import { INHABITED, SITE_RADIUS, regionSites } from '../world/sites.ts';
import { isWalkable, regionOfTile } from '../world/tiles.ts';
import type { Entity } from '../rules/life.ts';
import type { DatabaseSync } from 'node:sqlite';
import { tx } from './db.ts';
import type { Adv, Game } from './game.ts';

export type Role = 'smith' | 'healer' | 'shopkeeper' | 'board_keeper' | 'innkeeper' | 'local' | 'guard';
export const KEY_ROLES: readonly Role[] = ['smith', 'healer', 'shopkeeper', 'board_keeper'];
export type ServiceName = 'shop' | 'healer' | 'forge' | 'board' | 'courier';
/** Which NPC runs each service. The courier has no counter of its own. */
export const SERVICE_ROLE: Record<Exclude<ServiceName, 'courier'>, Role> = { shop: 'shopkeeper', healer: 'healer', forge: 'smith', board: 'board_keeper' };
export const ROLE_LABEL: Record<Role, string> = { smith: 'smith', healer: 'healer', shopkeeper: 'shopkeeper', board_keeper: 'board-keeper', innkeeper: 'innkeeper', local: 'local', guard: 'guard' };

/** Whether an offered or active arc still has a step with this NPC. */
export function arcNeedsNpc(db: DatabaseSync, npcId: number): boolean {
  return !!db
    .prepare("SELECT 1 FROM arc_beats b JOIN arcs a ON a.id = b.arc_id WHERE a.status IN ('offered', 'active') AND b.done_at IS NULL AND json_extract(b.spec, '$.npcId') = ? LIMIT 1")
    .get(npcId);
}

/**
 * The ABSOLUTE guardrails (phase 4b's world tick, phase 5c's mysteries):
 * never the start town's people, never a smith, healer, shopkeeper or board
 * keeper anywhere, never an NPC an open arc still needs. One function, used
 * by the world tick and by mysteries (their validator and at apply time).
 */
export function npcProtected(db: DatabaseSync, npcId: number): boolean {
  const n = db.prepare('SELECT n.role, p.is_start FROM npcs n LEFT JOIN places p ON p.id = n.place_id WHERE n.id = ?').get(npcId) as { role: Role; is_start: number | null } | undefined;
  if (!n) return true;
  return Number(n.is_start) === 1 || KEY_ROLES.includes(n.role) || arcNeedsNpc(db, npcId);
}

const MANNERS = ['gruff', 'nervous', 'cheerful', 'pious', 'greedy', 'weary', 'sly', 'kind', 'bitter', 'nosy', 'proud', 'drunk'];
const WANTS = ['coin', 'news from the road', 'a quiet life', 'revenge on a neighbour', 'a cure for a sick child', 'to leave this place', 'respect', 'a good knife', 'someone to blame', 'a drink'];

export interface Npc {
  id: number;
  /** The settlement or site they belong to; null for road folk out in the world (phase 3b). */
  placeId: string | null;
  slot: number;
  role: Role;
  name: string;
  namedBy: 'template' | 'dm';
  /** title: what they are, when the role says too little ("farmer", "headman", "pilgrim"). */
  traits: { manner?: string; wants?: string; title?: string };
  x: number;
  y: number;
  alive: boolean;
  diedAt: string | null;
  killedBy: number | null;
  replacedBy: number | null;
  /** Phase 5c: gone missing (a mystery's harm): never present, never in a payload as present. */
  missing: boolean;
}

export interface Relation {
  disposition: number;
  lastMet: string | null;
  rewardAt: string | null;
}

export interface WantedRow {
  id: number;
  adventurerId: number;
  placeId: string;
  placeName: string | null;
  bounty: number;
  since: string;
  clearsAt: string;
}

/** Phase 5b: a memory is never capped in storage; only this long. */
export const MAX_NOTE_CHARS = 160;

interface NpcRow {
  id: number;
  place_id: string | null;
  slot: number;
  role: Role;
  name: string;
  named_by: 'template' | 'dm';
  traits: string;
  x: number;
  y: number;
  alive: number;
  died_at: string | null;
  killed_by: number | null;
  replaced_by: number | null;
  missing_since?: string | null;
}

function fromRow(r: NpcRow): Npc {
  let traits: Npc['traits'] = {};
  try {
    traits = JSON.parse(r.traits) as Npc['traits'];
  } catch {
    traits = {};
  }
  return { id: Number(r.id), placeId: r.place_id, slot: r.slot, role: r.role, name: r.name, namedBy: r.named_by, traits, x: r.x, y: r.y, alive: r.alive === 1, diedAt: r.died_at, killedBy: r.killed_by, replacedBy: r.replaced_by, missing: r.missing_since !== null && r.missing_since !== undefined };
}

/** FNV-1a: a stable hash of a string. */
export function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

interface Slot {
  slot: number;
  role: Role;
  x: number;
  y: number;
}

/** NPCs stand within this distance (tiles, straight line) of the settlement's centre: in sight from the square. */
export const FOLK_RADIUS = 8;

/** What to call an NPC's job: their title when they have one, else their role. */
export function npcLabel(n: { role: Role; traits?: { title?: string } }): string {
  return n.traits?.title ?? ROLE_LABEL[n.role];
}

/** Who lives or works at each kind of inhabited site (phase 3b), with their titles. */
const SITE_FOLK: Record<string, Array<{ role: Role; title: string; chance?: number }>> = {
  hamlet: [
    { role: 'shopkeeper', title: 'trader' },
    { role: 'board_keeper', title: 'headman' },
    { role: 'local', title: 'villager' },
    { role: 'local', title: 'villager', chance: 0.7 },
    { role: 'local', title: 'villager', chance: 0.4 },
  ],
  farmstead: [{ role: 'local', title: 'farmer' }, { role: 'local', title: 'farmhand', chance: 0.5 }],
  mill: [{ role: 'local', title: 'miller' }, { role: 'local', title: 'miller’s boy', chance: 0.4 }],
  camp: [{ role: 'local', title: 'hunter' }, { role: 'local', title: 'charcoal burner', chance: 0.6 }],
  shrine: [{ role: 'local', title: 'shrine keeper' }],
  watchtower: [{ role: 'guard', title: 'warden' }, { role: 'guard', title: 'warden', chance: 0.5 }],
};

/**
 * Who is at an inhabited site (phase 3b), where they stand and their template
 * names. Pure and deterministic from (seed, place, the tiles), like
 * settlementFolk: walkable tiles of the site's own footprint, doors first,
 * never two on one tile, given names unique at the site.
 */
export function siteFolk(seed: number, place: PlacePlan, terrainAt: (x: number, y: number) => number): Array<Slot & { name: string; title: string }> {
  const kind = place.kind as SiteKind;
  const r = SITE_RADIUS[kind] ?? 2;
  const taken = new Set<string>([`${place.x},${place.y}`]);
  const ring: Array<[number, number]> = [];
  for (let d = 1; d <= r + 1; d++) {
    for (let dy = -d; dy <= d; dy++) for (let dx = -d; dx <= d; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === d) ring.push([place.x + dx, place.y + dy]);
  }
  const doors: Array<[number, number]> = place.buildings.map((b) => [b.doorX, b.doorY]);
  const free = (x: number, y: number): boolean => isWalkable(terrainAt(x, y)) && !taken.has(`${x},${y}`);
  const out: Array<Slot & { name: string; title: string }> = [];
  const given = new Set<string>();
  let roll = strHash(`${seed}:${place.id}:who`);
  for (const f of SITE_FOLK[kind] ?? []) {
    roll = Math.imul(roll ^ (roll >>> 13), 2654435761) >>> 0;
    if (f.chance !== undefined && (roll % 1000) / 1000 >= f.chance) continue;
    const spot = [...(out.length < doors.length ? [doors[out.length]] : []), ...ring].find(([x, y]) => free(x, y));
    if (!spot) continue;
    taken.add(`${spot[0]},${spot[1]}`);
    const slot = out.length;
    let name = npcName(strHash(`${seed}:${place.id}:${slot}:0`));
    for (let gen = 1; gen < 50 && given.has(givenName(name)); gen++) name = npcName(strHash(`${seed}:${place.id}:${slot}:${gen}`));
    given.add(givenName(name));
    out.push({ slot, role: f.role, x: spot[0], y: spot[1], name, title: f.title });
  }
  return out;
}

/** The given name of "First Last". */
export function givenName(name: string): string {
  return name.split(' ')[0];
}

/**
 * Where each NPC of a settlement stands, and their template names. Pure and
 * deterministic from (seed, place, the tiles). Every NPC stands on a walkable
 * tile of the settlement's own footprint (the square, the lanes, doorways),
 * within FOLK_RADIUS of the centre so they are in sight from the square, never
 * two on one tile; given names are unique within the settlement.
 */
export function settlementFolk(seed: number, placeId: string, sx: number, sy: number, terrainAt: (x: number, y: number) => number): Array<Slot & { name: string }> {
  const plan = regionPlan(seed, regionOfTile(sx), regionOfTile(sy));
  const place = plan.places.find((p) => p.id === placeId);
  const buildings = place?.buildings ?? [];
  const h = strHash(`${seed}:${placeId}:folk`);
  const locals = 2 + (h % 3);
  const guards = 1 + ((h >>> 4) % 2);
  const taken = new Set<string>();
  const near = (x: number, y: number): boolean => (x - sx) ** 2 + (y - sy) ** 2 <= FOLK_RADIUS * FOLK_RADIUS;
  const free = (x: number, y: number): boolean => near(x, y) && isWalkable(terrainAt(x, y)) && !taken.has(`${x},${y}`);
  // The fallback pool: the square, then the lanes outwards, in a fixed order.
  const pool: Array<[number, number]> = [];
  for (let dy = -SQUARE_HALF; dy <= SQUARE_HALF; dy++) for (let dx = -SQUARE_HALF; dx <= SQUARE_HALF; dx++) if (dx || dy) pool.push([sx + dx, sy + dy]);
  const lanes: Array<[number, number]> = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  for (let d = SQUARE_HALF + 1; d <= Math.min(LANE_LENGTH, FOLK_RADIUS); d++) for (const [lx, ly] of lanes) pool.push([sx + lx * d, sy + ly * d]);
  // A stable shuffle of the pool, so folk do not all bunch in one corner.
  const order = pool.map((t, i) => ({ t, k: strHash(`${seed}:${placeId}:${i}`) })).sort((a, b) => a.k - b.k).map((x) => x.t);
  const pick = (prefer: Array<[number, number]>): [number, number] => {
    for (const [x, y] of [...prefer, ...order]) if (free(x, y)) return [x, y];
    return [sx, sy]; // the centre is always floor
  };
  const out: Array<Slot & { name: string }> = [];
  const given = new Set<string>();
  const add = (role: Role, prefer: Array<[number, number]>): void => {
    const [x, y] = pick(prefer);
    taken.add(`${x},${y}`);
    const slot = out.length;
    let name = npcName(strHash(`${seed}:${placeId}:${slot}:0`));
    for (let gen = 1; gen < 50 && given.has(givenName(name)); gen++) name = npcName(strHash(`${seed}:${placeId}:${slot}:${gen}`));
    given.add(givenName(name));
    out.push({ slot, role, x, y, name });
  };
  const door = (i: number): Array<[number, number]> => (buildings[i] ? [[buildings[i].doorX, buildings[i].doorY]] : []);
  add('smith', door(0));
  add('healer', door(1));
  add('shopkeeper', door(2));
  add('board_keeper', [[sx + 1, sy], [sx - 1, sy]]);
  add('innkeeper', door(3));
  for (let i = 0; i < locals; i++) add('local', []);
  for (let i = 0; i < guards; i++) {
    const [lx, ly] = lanes[(i * 2 + (h % 2)) % 4];
    add('guard', [[sx + lx * FOLK_RADIUS, sy + ly * FOLK_RADIUS], [sx + lx * (FOLK_RADIUS - 1), sy + ly * (FOLK_RADIUS - 1)]]);
  }
  return out;
}

export class NpcManager {
  private game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  private now(): Date {
    return this.game.ctx.clock();
  }

  private nameFor(placeId: string, slot: number, gen: number): string {
    return npcName(strHash(`${this.game.seed}:${placeId}:${slot}:${gen}`));
  }

  /** Makes NPCs for every settlement and inhabited site someone has found (cheap: a few rows each). For boot and old saves. */
  ensureDiscovered(): void {
    const kinds = ['settlement', ...INHABITED].map((k) => `'${k}'`).join(', ');
    const rows = this.game.ctx.db.prepare(`SELECT id FROM places WHERE kind IN (${kinds}) AND discovered_at IS NOT NULL`).all() as Array<{ id: string }>;
    for (const r of rows) this.ensure(r.id);
  }

  /** Whether any road folk gave this adventurer a reward since `sinceMs`. */
  roadRewardSince(advId: number, sinceMs: number): boolean {
    return (
      this.game.ctx.db
        .prepare('SELECT 1 FROM npc_relations r JOIN npcs n ON n.id = r.npc_id WHERE r.adventurer_id = ? AND n.place_id IS NULL AND r.reward_at IS NOT NULL AND r.reward_at > ? LIMIT 1')
        .get(advId, new Date(sinceMs).toISOString()) !== undefined
    );
  }

  /**
   * Road folk rows nobody has a relation with (hailed and walked off without
   * a word, a note or a reward) are removed once their roamer is gone; `npcId`
   * null removes every such row (boot: roamers never survive a restart).
   */
  pruneRoadFolk(npcId: number | null = null): number {
    const where = npcId === null ? '' : ' AND id = ?';
    const r = this.game.ctx.db
      .prepare(
        `DELETE FROM npcs WHERE place_id IS NULL${where} AND NOT EXISTS (SELECT 1 FROM npc_relations WHERE npc_id = npcs.id) AND NOT EXISTS (SELECT 1 FROM discounts WHERE npc_id = npcs.id)
         AND NOT EXISTS (SELECT 1 FROM knowledge WHERE source_npc_id = npcs.id) AND NOT EXISTS (SELECT 1 FROM facts WHERE subject_kind = 'npc' AND subject_ref = CAST(npcs.id AS TEXT))`,
      )
      .run(...(npcId === null ? [] : [npcId]));
    return Number(r.changes);
  }

  /** Road folk someone hailed (phase 3b): an NPC row with no place, standing where the roamer is. */
  makeRoadFolk(e: Entity, title: string): number {
    const h = strHash(`${this.game.seed}:road:${e.id}:${e.bornAt}`);
    const role: Role = e.kind === 'patrol' ? 'guard' : 'local';
    const name = e.name.split(',')[0];
    const traits = JSON.stringify({ manner: MANNERS[h % MANNERS.length], wants: WANTS[(h >>> 8) % WANTS.length], title });
    return Number(
      this.game.ctx.db
        .prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, traits, x, y, created_at) VALUES (NULL, 0, ?, ?, 'template', ?, ?, ?, ?)")
        .run(role, name, traits, e.x, e.y, this.now().toISOString()).lastInsertRowid,
    );
  }

  /**
   * The settlement's NPCs, made the first time anyone needs them (first
   * entry), and dead key-role NPCs replaced once their time is up. Returns
   * everyone, living and dead, so the dead are remembered.
   */
  ensure(placeId: string): Npc[] {
    const db = this.game.ctx.db;
    const place = db.prepare('SELECT id, kind, x, y FROM places WHERE id = ?').get(placeId) as { id: string; kind: string; x: number; y: number } | undefined;
    if (!place || (place.kind !== 'settlement' && !INHABITED.has(place.kind as SiteKind))) return [];
    let rows = this.rows(placeId);
    const nowIso = this.now().toISOString();
    if (rows.length === 0) {
      let slots: Array<Slot & { name: string; title?: string }>;
      if (place.kind === 'settlement') slots = settlementFolk(this.game.seed, placeId, place.x, place.y, this.game.terrainAt);
      else {
        const plan = regionSites(this.game.seed, regionOfTile(place.x), regionOfTile(place.y)).find((p) => p.id === placeId);
        slots = plan ? siteFolk(this.game.seed, plan, this.game.terrainAt) : [];
      }
      tx(db, () => {
        const ins = db.prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, traits, x, y, created_at) VALUES (?, ?, ?, ?, 'template', ?, ?, ?, ?)");
        for (const s of slots) {
          const h = strHash(`${this.game.seed}:${placeId}:${s.slot}:traits`);
          ins.run(placeId, s.slot, s.role, s.name, JSON.stringify({ manner: MANNERS[h % MANNERS.length], wants: WANTS[(h >>> 8) % WANTS.length], ...(s.title ? { title: s.title } : {}) }), s.x, s.y, nowIso);
        }
      });
      rows = this.rows(placeId);
      this.game.emit({ to: 'all', msg: { t: 'npcs', placeId, npcs: this.publicAt(placeId) } });
    }
    this.replaceDue(placeId, rows);
    return this.rows(placeId).map(fromRow);
  }

  private rows(placeId: string): NpcRow[] {
    return this.game.ctx.db.prepare('SELECT * FROM npcs WHERE place_id = ? ORDER BY slot, id').all(placeId) as unknown as NpcRow[];
  }

  /** Dead smiths, healers, shopkeepers and board-keepers get a successor (a new name) after NPC_REPLACE_MS. */
  private replaceDue(placeId: string, rows: NpcRow[]): void {
    const db = this.game.ctx.db;
    const now = this.now();
    let changed = false;
    for (const r of rows) {
      if (r.alive === 1 || r.replaced_by !== null || !KEY_ROLES.includes(r.role) || !r.died_at) continue;
      if (now.getTime() - Date.parse(r.died_at) < NPC_REPLACE_MS) continue;
      // A new name: neither the dead one's nor any living neighbour's given name.
      const taken = new Set(rows.filter((x) => x.alive === 1 || x.id === r.id).map((x) => givenName(x.name)));
      let gen = rows.filter((x) => x.slot === r.slot).length;
      let name = this.nameFor(placeId, r.slot, gen);
      for (let i = 0; i < 50 && taken.has(givenName(name)); i++) name = this.nameFor(placeId, r.slot, ++gen);
      tx(db, () => {
        const id = Number(
          db.prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, traits, x, y, created_at) VALUES (?, ?, ?, ?, 'template', ?, ?, ?, ?)").run(placeId, r.slot, r.role, name, r.traits, r.x, r.y, now.toISOString()).lastInsertRowid,
        );
        db.prepare('UPDATE npcs SET replaced_by = ? WHERE id = ?').run(id, r.id);
      });
      changed = true;
    }
    if (changed) this.game.emit({ to: 'all', msg: { t: 'npcs', placeId, npcs: this.publicAt(placeId) } });
  }

  get(id: number): Npc | null {
    const r = this.game.ctx.db.prepare('SELECT * FROM npcs WHERE id = ?').get(id) as NpcRow | undefined;
    return r ? fromRow(r) : null;
  }

  /** The settlement, hamlet or inhabited site an adventurer is at, with its NPCs ensured. */
  here(a: Adv): { placeId: string; name: string; kind: string; npcs: Npc[] } | null {
    const where = this.game.localPlace(a);
    if (!where) return null;
    return { placeId: where.id, name: where.name, kind: where.kind, npcs: this.ensure(where.id) };
  }

  private publicRow(r: NpcRow): { id: number; placeId: string | null; name: string; role: Role; title: string | null; x: number; y: number } {
    return { id: Number(r.id), placeId: r.place_id, name: r.name, role: r.role, title: fromRow(r).traits.title ?? null, x: r.x, y: r.y };
  }

  /** Living NPCs of a settlement or site for the map: what anyone can see (the missing are not there). */
  publicAt(placeId: string): Array<{ id: number; placeId: string | null; name: string; role: Role; title: string | null; x: number; y: number }> {
    return this.rows(placeId)
      .filter((r) => r.alive === 1 && (r.missing_since ?? null) === null)
      .map((r) => this.publicRow(r));
  }

  /** Every living NPC in every settlement and site that has been entered (road folk are drawn as roamers, not here). */
  publicAll(): Array<{ id: number; placeId: string | null; name: string; role: Role; title: string | null; x: number; y: number }> {
    return (this.game.ctx.db.prepare('SELECT * FROM npcs WHERE alive = 1 AND missing_since IS NULL AND place_id IS NOT NULL ORDER BY place_id, slot').all() as unknown as NpcRow[]).map((r) => this.publicRow(r));
  }

  /** The living NPC who runs a service here, or why it is shut. */
  service(placeId: string, service: Exclude<ServiceName, 'courier'>): { ok: true; npc: Npc } | { ok: false; error: string; message: string; npc: Npc | null } {
    const npcs = this.ensure(placeId);
    const role = SERVICE_ROLE[service];
    const living = npcs.find((n) => n.role === role && n.alive);
    if (living) return { ok: true, npc: living };
    const dead = [...npcs].reverse().find((n) => n.role === role) ?? null;
    return { ok: false, error: 'service_shut', message: dead ? `Shut. ${dead.name} the ${ROLE_LABEL[role]} is dead, and nobody has taken over yet.` : 'There is nobody here for that.', npc: dead };
  }

  // -------------------------------------------------------------------------
  // What each NPC remembers about each adventurer.

  relation(npcId: number, advId: number): Relation {
    const r = this.game.ctx.db.prepare('SELECT disposition, last_met, reward_at FROM npc_relations WHERE npc_id = ? AND adventurer_id = ?').get(npcId, advId) as
      | { disposition: number; last_met: string | null; reward_at: string | null }
      | undefined;
    if (!r) return { disposition: 0, lastMet: null, rewardAt: null };
    return { disposition: r.disposition, lastMet: r.last_met, rewardAt: r.reward_at };
  }

  private saveRelation(npcId: number, advId: number, rel: Relation): void {
    this.game.ctx.db
      .prepare(
        `INSERT INTO npc_relations (npc_id, adventurer_id, disposition, last_met, reward_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(npc_id, adventurer_id) DO UPDATE SET disposition = excluded.disposition, last_met = excluded.last_met, reward_at = excluded.reward_at`,
      )
      .run(npcId, advId, Math.max(-3, Math.min(3, rel.disposition)), rel.lastMet, rel.rewardAt);
  }

  /**
   * Something the NPC keeps about this adventurer (phase 5b: a memory fact,
   * appended, never capped or dropped; the old notes list is no longer used)
   * and a nudge to how they feel (one step at most). `source` says whose
   * words the memory is: the DM's, or the engine's own.
   */
  remember(npcId: number, advId: number, note: string, mood: 'warmer' | 'colder' | 'same', source: 'dm' | 'engine' = 'engine'): Relation {
    const rel = this.relation(npcId, advId);
    this.game.knowledge.remember(npcId, advId, note.slice(0, MAX_NOTE_CHARS), source);
    rel.disposition += mood === 'warmer' ? 1 : mood === 'colder' ? -1 : 0;
    rel.lastMet = this.now().toISOString();
    this.saveRelation(npcId, advId, rel);
    return this.relation(npcId, advId);
  }

  met(npcId: number, advId: number): void {
    const rel = this.relation(npcId, advId);
    rel.lastMet = this.now().toISOString();
    this.saveRelation(npcId, advId, rel);
  }

  /** Marks a reward given; false if this NPC already gave this adventurer one within the cooldown. */
  claimReward(npcId: number, advId: number, cooldownMs: number): boolean {
    const rel = this.relation(npcId, advId);
    const now = this.now();
    if (rel.rewardAt && now.getTime() - Date.parse(rel.rewardAt) < cooldownMs) return false;
    rel.rewardAt = now.toISOString();
    rel.lastMet = now.toISOString();
    this.saveRelation(npcId, advId, rel);
    return true;
  }

  // -------------------------------------------------------------------------
  // Talked-down prices.

  discount(advId: number, placeId: string, service: 'shop' | 'healer' | 'forge'): number {
    const r = this.game.ctx.db.prepare('SELECT pct, expires_at FROM discounts WHERE adventurer_id = ? AND place_id = ? AND service = ?').get(advId, placeId, service) as { pct: number; expires_at: string } | undefined;
    if (!r || Date.parse(r.expires_at) <= this.now().getTime()) return 0;
    return r.pct;
  }

  setDiscount(advId: number, placeId: string, service: 'shop' | 'healer' | 'forge', npcId: number, pct: number, ms: number): void {
    const expires = new Date(this.now().getTime() + ms).toISOString();
    this.game.ctx.db
      .prepare(
        `INSERT INTO discounts (adventurer_id, place_id, service, npc_id, pct, expires_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(adventurer_id, place_id, service) DO UPDATE SET npc_id = excluded.npc_id, pct = MAX(discounts.pct, excluded.pct), expires_at = excluded.expires_at`,
      )
      .run(advId, placeId, service, npcId, pct, expires);
  }

  // -------------------------------------------------------------------------
  // Wanted and bounties.

  /** Active wanted rows for an adventurer; expired ones are cleared on the way. */
  wanted(advId: number): WantedRow[] {
    const db = this.game.ctx.db;
    const nowIso = this.now().toISOString();
    db.prepare("UPDATE wanted SET cleared_at = ?, cleared_how = 'expired' WHERE adventurer_id = ? AND cleared_at IS NULL AND clears_at <= ?").run(nowIso, advId, nowIso);
    const rows = db
      .prepare('SELECT w.id, w.adventurer_id, w.place_id, w.bounty, w.since, w.clears_at, p.name AS place_name FROM wanted w LEFT JOIN places p ON p.id = w.place_id WHERE w.adventurer_id = ? AND w.cleared_at IS NULL ORDER BY w.id')
      .all(advId) as Array<{ id: number; adventurer_id: number; place_id: string; bounty: number; since: string; clears_at: string; place_name: string | null }>;
    return rows.map((r) => ({ id: Number(r.id), adventurerId: r.adventurer_id, placeId: r.place_id, placeName: r.place_name, bounty: r.bounty, since: r.since, clearsAt: r.clears_at }));
  }

  wantedAt(advId: number, placeId: string): WantedRow | null {
    return this.wanted(advId).find((w) => w.placeId === placeId) ?? null;
  }

  /** Attacking (or killing) someone makes the adventurer wanted in that settlement; repeat offences raise the bounty and restart the clock. */
  makeWanted(a: Adv, placeId: string, killed: number): WantedRow {
    const db = this.game.ctx.db;
    const now = this.now();
    const add = BOUNTY_ATTACK + BOUNTY_KILL * killed + BOUNTY_PER_LEVEL * (a.char?.level ?? 1);
    const clears = new Date(now.getTime() + WANTED_MS).toISOString();
    const cur = this.wantedAt(a.id, placeId);
    if (cur) db.prepare('UPDATE wanted SET bounty = bounty + ?, clears_at = ? WHERE id = ?').run(add, clears, cur.id);
    else db.prepare('INSERT INTO wanted (adventurer_id, place_id, bounty, since, clears_at) VALUES (?, ?, ?, ?, ?)').run(a.id, placeId, add, now.toISOString(), clears);
    return this.wantedAt(a.id, placeId) as WantedRow;
  }

  /** Paying a bounty at ANOTHER settlement's board clears it. */
  payBounty(a: Adv, wantedId: unknown): { ok: true; paid: number } | { ok: false; error: string; message?: string } {
    if (typeof wantedId !== 'number' || !Number.isInteger(wantedId)) return { ok: false, error: 'invalid_wanted' };
    if (!a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    const town = this.game.settlementAt(a);
    if (!town) return { ok: false, error: 'not_in_settlement', message: 'Bounties are paid at a quest board.' };
    const w = this.wanted(a.id).find((x) => x.id === wantedId);
    if (!w) return { ok: false, error: 'not_wanted' };
    if (w.placeId === town.id) return { ok: false, error: 'pay_elsewhere', message: 'They will not take your money here. Pay at another settlement’s board.' };
    if (this.wantedAt(a.id, town.id)) return { ok: false, error: 'wanted', message: 'You are wanted here too.' };
    const board = this.service(town.id, 'board');
    if (!board.ok) return board;
    if (a.gold + a.goldUnbanked < w.bounty) return { ok: false, error: 'not_enough_gold', message: `The bounty is ${w.bounty} gold.` };
    const fromBank = Math.min(a.gold, w.bounty);
    a.gold -= fromBank;
    a.goldUnbanked -= w.bounty - fromBank;
    tx(this.game.ctx.db, () => {
      this.game.ctx.db.prepare("UPDATE wanted SET cleared_at = ?, cleared_how = 'paid' WHERE id = ?").run(this.now().toISOString(), w.id);
      this.game.saveChar(a);
    });
    this.game.sendSheet(a);
    return { ok: true, paid: w.bounty };
  }

  // -------------------------------------------------------------------------
  // Death.

  /** A dead NPC stays dead for everyone. Key roles get a successor later (replaceDue). */
  kill(npcId: number, byAdvId: number | null): void {
    const n = this.get(npcId);
    if (!n || !n.alive) return;
    this.game.ctx.db.prepare('UPDATE npcs SET alive = 0, died_at = ?, killed_by = ? WHERE id = ?').run(this.now().toISOString(), byAdvId, npcId);
    // Phase 5b: a death is canon (engine words): the DM is shown it, and a claim that they live is refused citing it.
    this.game.knowledge.addFact({ kind: 'canon', subject: { kind: 'npc', ref: String(n.id) }, text: `${n.name} the ${npcLabel(n)} is dead.`, source: 'engine' });
    // Phase 3b: a killing is news.
    const killer = byAdvId === null ? null : this.game.adv(byAdvId);
    const place = n.placeId ? this.game.placeInfo(n.placeId) : null;
    const holder = n.placeId ? this.game.factions.ownerOf(n.placeId) : null;
    if (killer && place) {
      this.game.living.record('npc_death', place.x, place.y, place.id, `${n.name} the ${npcLabel(n)} of ${place.name} was killed by ${killer.name}.`, {}, undefined, [
        { kind: 'npc', ref: String(n.id) },
        { kind: 'adv', ref: String(killer.id) },
        ...(holder ? [{ kind: 'faction' as const, ref: holder.id }] : []),
      ]);
      // Phase 4a: their kin want amends (a deed offer, made first: it is the better way back than the
      // hostile faction's own offer, and deeds give one offer a day); killing a faction's people costs standing (and ripples).
      this.game.arcs.offerDeed(killer, { k: 'killed_npc', npcId: n.id, placeId: place.id, factionId: holder?.id ?? null });
      if (holder) this.game.factions.change(killer, holder.id, STANDING_EVENTS.killed, 'killed', `killed ${n.name}`);
    }
    if (n.placeId) this.game.emit({ to: 'all', msg: { t: 'npcs', placeId: n.placeId, npcs: this.publicAt(n.placeId) } });
  }

  /** After a fight with settlement folk: the dead stay dead, and everyone who fought them is wanted there. */
  onFightEnd(s: FightState): void {
    if (s.source.kind !== 'npc') return;
    const placeId = s.source.placeId;
    const foes = s.combatants.filter((c) => c.side === 'foe' && c.npcId !== undefined);
    const killed = foes.filter((c) => c.status === 'dead');
    for (const c of killed) {
      const killer = s.combatants.find((h) => h.side === 'hero' && h.id === c.killedBy);
      this.kill(c.npcId as number, killer?.advId ?? null);
    }
    for (const h of s.combatants) {
      if (h.side !== 'hero') continue;
      const a = this.game.adv(h.advId as number);
      if (!a) continue;
      const w = this.makeWanted(a, placeId, killed.filter((c) => c.killedBy === h.id).length);
      // Phase 4a: attacking a faction's people (killing is counted in kill()).
      const holder = this.game.factions.ownerOf(placeId);
      if (holder && !killed.some((c) => c.killedBy === h.id)) this.game.factions.change(a, holder.id, STANDING_EVENTS.attacked, 'attacked', 'a fight in the street');
      for (const c of foes) if (c.status !== 'dead') this.remember(c.npcId as number, a.id, 'Attacked me in the street.', 'colder');
      this.game.notice(a.playerId, `You are wanted in ${w.placeName ?? 'that settlement'}. Bounty: ${w.bounty} gold.`);
      this.game.sendSheet(a);
    }
  }
}
