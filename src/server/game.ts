// The live world: lazy chunk generation, adventurers, server-authoritative
// movement and shared exploration (phase 1), plus characters, encounters,
// rest, dungeons, loot, death and graves (phase 2). Pure rules live in
// src/rules and src/world; this module adds the database and the clock.
// Fights themselves are run by FightManager (fights.ts).
import { randomInt } from 'node:crypto';
import type { BattleMap } from '../rules/battlemap.ts';
import { lineOfSight } from '../rules/battlemap.ts';
import { applyLevelChoice, derive, effectiveStats, layPoolMax, levelForXp, maxHp, pendingLevel, grantsStatPoint, startingGear, trainedSkills } from '../rules/character.ts';
import type { CreationInput } from '../rules/character.ts';
import { makeRng, pick } from '../rules/dice.ts';
import type { Rng } from '../rules/dice.ts';
import { restInterruption } from '../rules/encounters.ts';
import { canRestMode, healedSoFar, potionHeal, restCheck, restPlan } from '../rules/healing.ts';
import type { RestMode, RestPlan } from '../rules/healing.ts';
import { BASES, SHOP_STOCK, commonItem, itemValue, lootItem, makeItem, rollRarity, slotFor } from '../rules/items.ts';
import { ABILITIES, CALLING_DEFS, TALENTS, talentChoices } from '../rules/talents.ts';
import {
  DISCOVERY_XP,
  DISCOVERY_XP_PER_DANGER,
  DUNGEON_DANGER_BONUS,
  GROUP_SIGHT,
  HEALER_HEAL_PRICE,
  LORE_DISCOVERY_MULT,
  PERSUADE_DISCOUNT,
  SCAR_REMOVAL_PRICE,
  SELL_FRACTION,
  SHRINE_RANGE,
  SITE_DISCOVERY_XP,
  START_GOLD,
  XP_FOR_LEVEL,
} from '../rules/tuning.ts';
import { STATS } from '../rules/types.ts';
import { CLOCK_SPEED, CLOCK_START_MS, gameTime } from '../rules/clock.ts';
import type { ClockEpoch } from '../rules/clock.ts';
import type { Character, DeathMode, Item, Stat } from '../rules/types.ts';
import { ChunkProofError, generateChunk, patchSites } from '../world/generate.ts';
import { findPath } from '../world/pathfind.ts';
import { SETTLEMENT_RADIUS, isSiteKind, regionDanger, regionPlan } from '../world/regions.ts';
import type { SiteKind } from '../world/regions.ts';
import { INHABITED, SITE_RADIUS, regionPlaces, regionSites } from '../world/sites.ts';
import {
  BITMASK_BYTES,
  CHUNK,
  GEN_RING,
  T,
  VISION_OFFSETS,
  chunkKey,
  chunkOf,
  isWalkable,
  localOf,
  regionOfChunk,
  regionOfTile,
  setBit,
  tileKey,
} from '../world/tiles.ts';
import { CHAR_COLUMNS, NO_DEEDS, bankAll, characterFromRow, deathModeOf, deleteItem, insertItem, loadItems, moveItems, parseDeeds, setSlot } from './characters.ts';
import type { CharRow, Deeds } from './characters.ts';
import { tx } from './db.ts';
import type { Ctx } from './db.ts';
import { Dungeons, PLACE_ID_RE, dungeonPlane, placeOfPlane } from './dungeons.ts';
import { FightManager } from './fights.ts';
import { TradeManager } from './trades.ts';
import { Forge } from './forge.ts';
import { Gathering } from './gather.ts';
import { JobManager } from './jobs.ts';
import { isQuestItem } from '../rules/items.ts';
import type { FightState } from '../rules/fight.ts';
import { Ai } from '../ai/ai.ts';
import type { AiTransport } from '../ai/client.ts';
import { NpcManager } from './npcs.ts';
import type { ServiceName } from './npcs.ts';
import { DungeonMaster } from './dm.ts';
import { Naming } from './naming.ts';
import { HappeningManager } from './happenings.ts';
import { LifeManager } from './life.ts';
import { Living } from './living.ts';
import { SiteManager } from './sites.ts';
import { Chronicle } from './chronicle.ts';
import { Factions } from './factions.ts';
import { Arcs } from './arcs.ts';
import { WorldTick } from './worldtick.ts';
import { Recaps } from './recap.ts';
import { Walks } from './walks.ts';
import { WhatNow } from './whatnow.ts';
import { Knowledge } from './knowledge.ts';
import { Mysteries } from './mysteries.ts';
import { standingTier } from '../rules/factions.ts';

export const MAX_ADVENTURERS = 3;
/** Walking pace and "Travel to" pace, in tiles per second. */
export const WALK_SPEED = 4;
export const TRAVEL_SPEED = 16;
/** A trail point is kept every this many tiles (Chebyshev) and at every stop. */
export const TRAIL_SPACING = 6;
export const WORLD = 'world';
const MAX_STEPS_PER_TICK = 40;
const COORD_LIMIT = 2 ** 23;

export interface PublicAdventurer {
  id: number;
  name: string;
  playerId: number;
  player: string;
  x: number;
  y: number;
  plane: string;
  online: boolean;
  moving: boolean;
  lastSeenAt: string;
  /** False until character creation is finished. */
  created: boolean;
  calling: string | null;
  level: number | null;
  hp: number | null;
  maxHp: number | null;
  fightId: number | null;
  resting: boolean;
}

export interface PublicPlace {
  id: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  start: boolean;
  shrine: boolean;
  discoveredAt: string | null;
}

export type ServerMsg = Record<string, unknown> & { t: string };

export type GameEvent =
  | { to: 'all'; msg: ServerMsg }
  | { to: 'player'; playerId: number; msg: ServerMsg }
  | { to: 'kick'; playerId: number };

export interface RestState {
  mode: RestMode;
  passed: boolean;
  check: { rolls: number[]; total: number; dc: number } | null;
  startedAt: number;
  startHp: number;
  missing: number;
  plan: RestPlan;
  interruptAt: number | null;
}

/** @internal The in-memory adventurer. */
export interface Adv {
  id: number;
  playerId: number;
  player: string;
  name: string;
  x: number;
  y: number;
  plane: string;
  path: Array<[number, number]>;
  pathIndex: number;
  speed: number;
  lastStepAt: number;
  sockets: number;
  lastSeenAt: string;
  trailX: number;
  trailY: number;
  travelTo: string | null;
  moved: boolean;
  char: Character | null;
  deathMode: DeathMode | null;
  xp: number;
  hp: number | null;
  gold: number;
  goldUnbanked: number;
  safePlace: string | null;
  deeds: Deeds;
  fightId: number | null;
  rest: RestState | null;
  encounterSteps: number;
  /** The settlement the adventurer is standing in, so entering one can be told apart from staying. */
  inTown: string | null;
  /** The region the adventurer is in ("rx,ry"), so entering a new one is noticed. */
  regionKey: string | null;
  /** The non-settlement place the adventurer is standing at, so arriving is noticed once. */
  atPlace: string | null;
  /** Phase 3: tiles left of road encounters talked away (scare_off). */
  calmSteps: number;
  /** Phase 3: dungeon groups ("placeId:groupId") that ignore this adventurer until a time (ms). */
  calmGroups: Map<string, number>;
}

/** Hooks the DM and NPCs listen on. Called synchronously; listeners must not throw. */
export interface GameHooks {
  enterRegion: Array<(a: Adv, rx: number, ry: number) => void>;
  arrive: Array<(a: Adv, placeId: string) => void>;
  fightEnd: Array<(s: FightState, results: Array<{ advId: number; name: string; text: string }>) => void>;
}

/** A place within this many tiles counts as arrived at (non-settlements; settlements use their grounds). */
export const ARRIVE_RANGE = 2;
/** A hamlet's grounds: within this many tiles (straight line) of its yard. Banking, no encounters, its trader and notices. */
export const HAMLET_GROUNDS = SITE_RADIUS.hamlet + 2;
/** Services by kind of place. Hamlets (phase 3b) have a trader and the headman's notices, nothing else. */
export const SERVICES_BY_KIND: Record<string, readonly ServiceName[]> = {
  settlement: ['shop', 'healer', 'forge', 'board', 'courier'],
  hamlet: ['shop', 'board'],
};
const SERVICE_LABEL: Record<ServiceName, string> = { shop: 'trader', healer: 'healer', forge: 'forge', board: 'notice board', courier: 'courier' };

export interface Town {
  id: string;
  name: string;
  x: number;
  y: number;
  kind: 'settlement' | 'hamlet';
}

interface ChunkState {
  terrain: Uint8Array;
  feature: Uint8Array;
  height: Uint8Array;
  explored: Uint8Array;
}

interface PlaceRow {
  id: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  is_start: number;
  shrine: number;
  discovered_at: string | null;
}

export interface PublicGrave {
  id: number;
  adventurerId: number;
  plane: string;
  x: number;
  y: number;
  name: string;
  calling: string;
  level: number;
  deeds: Deeds;
  killedBy: string | null;
  diedAt: string;
  /** What is still on the body. */
  items: number;
  gold: number;
}

export interface PublicPile {
  id: number;
  ownerId: number;
  plane: string;
  x: number;
  y: number;
  gold: number;
  items: number;
}

export type MoveResult = { ok: true; path: Array<[number, number]> } | { ok: false; error: string };
export type Result<T = unknown> = ({ ok: true } & T) | { ok: false; error: string; message?: string; field?: string };

const NAME_CHARS = /^[\p{L} '’-]+$/u;

/** Adventurer names: 2 to 24 characters of letters, spaces, apostrophes and hyphens; no edge spaces. */
export function validAdventurerName(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const n = [...raw].length;
  if (n < 2 || n > 24) return false;
  if (!NAME_CHARS.test(raw) || !/\p{L}/u.test(raw)) return false;
  return raw.trim() === raw;
}

function b64(a: Uint8Array): string {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
}

function bytes(v: unknown): Uint8Array {
  return v instanceof Uint8Array ? new Uint8Array(v) : new Uint8Array(0);
}

const SHRINE_NAME = /Shrine$/;

export class Game {
  ctx: Ctx;
  seed: number;
  worldCreatedAt: string;
  /** Phase 5c: the world clock's two epochs (fixed: a restart never shifts the clock). */
  clockEpoch: ClockEpoch;
  rng: Rng;
  dungeons: Dungeons;
  fights: FightManager;
  trades: TradeManager;
  forge: Forge;
  /** Searching the ground for materials (11 Dec 2026). */
  gathering: Gathering;
  jobs: JobManager;
  ai: Ai;
  npcs: NpcManager;
  dm: DungeonMaster;
  naming: Naming;
  /** Phase 3b: bands, raids, world events and news. */
  living: Living;
  /** Phase 3b: roamers on the map. */
  life: LifeManager;
  /** Phase 3b: happenings on the road. */
  happenings: HappeningManager;
  /** Phase 3b: what sites hold. */
  sites: SiteManager;
  /** Phase 4a: the chronicle (world_events with weights and tags), factions and standing, arcs. */
  chronicle: Chronicle;
  factions: Factions;
  arcs: Arcs;
  /** Phase 4b: the nightly world tick, pause, snapshots and rollback; "while you were away". */
  worldTick: WorldTick;
  recaps: Recaps;
  /** Phase 5a: Go walks the whole way (stopping for trouble), and the "What now?" list. */
  walks: Walks;
  whatNow: WhatNow;
  /** Phase 5b: world truth (facts) and what each adventurer believes (knowledge). */
  knowledge: Knowledge;
  /** Phase 5c: regional mysteries (seeded, gated by stage, escalating on the world clock). */
  mysteries: Mysteries;
  hooks: GameHooks = { enterRegion: [], arrive: [], fightEnd: [] };
  private generated = new Set<string>();
  private chunks = new Map<string, ChunkState>();
  private advs = new Map<number, Adv>();
  private places = new Map<string, PlaceRow>();
  private placeAt = new Map<number, string>();
  private seen = new Map<string, Uint8Array>();
  private dirtyExplored = new Set<string>();
  private dirtySeen = new Set<string>();
  private trailQueue: Array<[number, number, number, string]> = [];
  private listeners = new Set<(e: GameEvent) => void>();
  /** Live sockets per player, and when the last one closed. Everyone counts as just seen at boot. */
  private playerSockets = new Map<number, { count: number; lostAt: number }>();
  private bootAt: number;

  /** Phase 3b: a brand-new adventurer gets an opening scene (tests of other DM paths turn it off to keep their script). */
  openingScenes: boolean;

  constructor(ctx: Ctx, options: { seed?: number; rngSeed?: number; aiTransport?: AiTransport | null; openingScenes?: boolean } = {}) {
    this.ctx = ctx;
    this.openingScenes = options.openingScenes ?? true;
    const db = ctx.db;
    this.bootAt = ctx.clock().getTime();
    this.rng = makeRng(options.rngSeed ?? randomInt(1, 2 ** 31 - 1));
    let world = db.prepare('SELECT seed, created_at FROM world WHERE id = 1').get() as { seed: number; created_at: string } | undefined;
    if (!world) {
      const seed = options.seed ?? randomInt(1, 2 ** 31 - 1);
      db.prepare('INSERT INTO world (id, seed, created_at) VALUES (1, ?, ?)').run(seed, ctx.clock().toISOString());
      world = { seed, created_at: ctx.clock().toISOString() };
    }
    this.seed = Number(world.seed);
    this.worldCreatedAt = world.created_at;
    // Phase 5c: the world clock's epochs (set by migration 11 for an old world, here for a new one).
    const ep = db.prepare('SELECT clock_epoch_at, clock_game_ms FROM world WHERE id = 1').get() as { clock_epoch_at: string | null; clock_game_ms: number | null };
    if (ep.clock_epoch_at === null || ep.clock_game_ms === null) {
      db.prepare('UPDATE world SET clock_epoch_at = ?, clock_game_ms = ? WHERE id = 1').run(ctx.clock().toISOString(), CLOCK_START_MS);
      this.clockEpoch = { epochAt: ctx.clock().getTime(), gameMs: CLOCK_START_MS };
    } else this.clockEpoch = { epochAt: Date.parse(ep.clock_epoch_at), gameMs: Number(ep.clock_game_ms) };
    this.dungeons = new Dungeons(ctx, this.seed);
    for (const r of db.prepare('SELECT cx, cy FROM chunks').all() as Array<{ cx: number; cy: number }>) {
      this.generated.add(chunkKey(r.cx, r.cy));
    }
    this.backfillSites();
    for (const p of db.prepare('SELECT id, kind, name, x, y, is_start, shrine, discovered_at FROM places').all() as unknown as PlaceRow[]) {
      this.places.set(p.id, p);
      this.placeAt.set(tileKey(p.x, p.y), p.id);
    }
    const rows = db
      .prepare(
        `SELECT a.id, a.player_id, a.name, a.x, a.y, a.last_seen_at, p.username, ${CHAR_COLUMNS.split(', ').map((c) => `a.${c}`).join(', ')}
         FROM adventurers a JOIN players p ON p.id = a.player_id WHERE p.removed_at IS NULL AND a.died_at IS NULL`,
      )
      .all() as unknown as Array<CharRow & { id: number; player_id: number; name: string; x: number; y: number; last_seen_at: string; username: string }>;
    for (const r of rows) {
      const a = this.makeAdv(r.id, r.player_id, r.username, r.name, r.x, r.y, r.last_seen_at);
      this.applyRow(a, r);
      this.advs.set(r.id, a);
    }
    this.fights = new FightManager(this);
    this.trades = new TradeManager(this);
    this.forge = new Forge(this);
    this.gathering = new Gathering(this);
    this.jobs = new JobManager(this);
    this.walks = new Walks(this);
    this.whatNow = new WhatNow(this);
    this.knowledge = new Knowledge(this);
    this.mysteries = new Mysteries(this);
    this.ai = new Ai(ctx, options.aiTransport ?? null);
    this.chronicle = new Chronicle(this);
    this.factions = new Factions(this);
    this.npcs = new NpcManager(this);
    this.naming = new Naming(this);
    this.dm = new DungeonMaster(this);
    this.living = new Living(this);
    this.life = new LifeManager(this);
    this.happenings = new HappeningManager(this);
    this.sites = new SiteManager(this);
    this.arcs = new Arcs(this);
    this.worldTick = new WorldTick(this);
    this.recaps = new Recaps(this);
    this.hooks.fightEnd.push((s) => this.npcs.onFightEnd(s));
    this.fights.resume();
    // Standing in a settlement (or a region, or at a place) at boot is not entering it.
    for (const a of this.advs.values()) this.settleWhere(a);
    // Settlements found before NPCs existed (or before this boot) get theirs now.
    this.npcs.ensureDiscovered();
  }

  /**
   * Phase 3b: a world made before sites existed gets them now, once. Each
   * stored chunk holding a site is patched in place and proved again
   * (patchSites); a site whose chunk is not made yet is simply listed, and
   * the chunk is born with it. A site whose patch failed its proof is left
   * out (logged), so the places table never lists something the tiles lack.
   */
  private backfillSites(): void {
    const db = this.ctx.db;
    const regions = db.prepare('SELECT rx, ry FROM regions WHERE sites = 0').all() as Array<{ rx: number; ry: number }>;
    if (regions.length === 0) {
      db.prepare('UPDATE chunks SET sites = 1 WHERE sites = 0').run();
      return;
    }
    const flags = new Map<string, number>();
    for (const r of db.prepare('SELECT cx, cy, sites FROM chunks').all() as Array<{ cx: number; cy: number; sites: number }>) flags.set(chunkKey(r.cx, r.cy), r.sites);
    const patched = new Map<string, Set<string> | null>();
    const nowIso = this.ctx.clock().toISOString();
    let chunks = 0;
    let added = 0;
    let skipped = 0;
    // Never wall over a grave, a dropped pile or item, or where an adventurer was left standing.
    const avoid = new Set<number>();
    const marks = db
      .prepare(
        `SELECT x, y FROM graves WHERE plane = 'world'
         UNION SELECT x, y FROM piles WHERE plane = 'world' AND taken_at IS NULL
         UNION SELECT x, y FROM ground WHERE plane = 'world'
         UNION SELECT x, y FROM adventurers WHERE plane = 'world'`,
      )
      .all() as Array<{ x: number; y: number }>;
    for (const m of marks) avoid.add(tileKey(m.x, m.y));
    const started = Date.now();
    tx(db, () => {
      const ins = db.prepare(
        "INSERT OR IGNORE INTO places (id, rx, ry, kind, name, named_by, x, y, is_start, shrine, created_at) VALUES (?, ?, ?, ?, ?, 'template', ?, ?, 0, ?, ?)",
      );
      for (const { rx, ry } of regions) {
        for (const p of regionSites(this.seed, rx, ry)) {
          const cx = chunkOf(p.x);
          const cy = chunkOf(p.y);
          const k = chunkKey(cx, cy);
          if (flags.get(k) === 0) {
            if (!patched.has(k)) {
              const row = db.prepare('SELECT terrain, feature FROM chunks WHERE cx = ? AND cy = ?').get(cx, cy) as { terrain: unknown; feature: unknown };
              const terrain = bytes(row.terrain);
              const feature = bytes(row.feature);
              const res = patchSites(this.seed, cx, cy, terrain, feature, (x, y) => avoid.has(tileKey(x, y)));
              skipped += res?.skipped.length ?? 0;
              if (res) {
                db.prepare('UPDATE chunks SET terrain = ?, feature = ?, sites = 1 WHERE cx = ? AND cy = ?').run(terrain, feature, cx, cy);
                chunks++;
              } else console.error(`[quest] sites for chunk ${k} failed the connectivity proof; left out`);
              patched.set(k, res ? new Set(res.ids) : null);
            }
            if (!patched.get(k)?.has(p.id)) continue;
          }
          ins.run(p.id, rx, ry, p.kind, p.name, p.x, p.y, p.kind === 'shrine' ? 1 : 0, nowIso);
          added++;
        }
        db.prepare('UPDATE regions SET sites = 1 WHERE rx = ? AND ry = ?').run(rx, ry);
      }
      db.prepare('UPDATE chunks SET sites = 1 WHERE sites = 0').run();
    });
    console.log(`[quest] phase 3b sites: ${added} added in ${regions.length} regions, ${chunks} stored chunks patched, ${skipped} left out (graves, things or adventurers in the way) (${Date.now() - started} ms)`);
  }

  /** Records where an adventurer already is, so nothing counts as an arrival. */
  private settleWhere(a: Adv): void {
    a.inTown = this.settlementAt(a)?.id ?? null;
    a.regionKey = a.plane === WORLD ? `${regionOfTile(a.x)},${regionOfTile(a.y)}` : null;
    a.atPlace = this.placeNear(a)?.id ?? null;
  }

  private makeAdv(id: number, playerId: number, player: string, name: string, x: number, y: number, lastSeenAt: string): Adv {
    return {
      id, playerId, player, name, x, y, plane: WORLD, path: [], pathIndex: 0, speed: WALK_SPEED, lastStepAt: 0, sockets: 0, lastSeenAt,
      trailX: x, trailY: y, travelTo: null, moved: false,
      char: null, deathMode: null, xp: 0, hp: null, gold: 0, goldUnbanked: 0, safePlace: null, deeds: { ...NO_DEEDS }, fightId: null, rest: null, encounterSteps: 0, inTown: null,
      regionKey: null, atPlace: null, calmSteps: 0, calmGroups: new Map(),
    };
  }

  private applyRow(a: Adv, r: CharRow): void {
    a.plane = r.plane || WORLD;
    a.char = characterFromRow(r, r.created === 1 ? loadItems(this.ctx.db, 'adventurer', a.id) : []);
    a.deathMode = deathModeOf(r);
    a.xp = Number(r.xp ?? 0);
    a.hp = r.hp === null ? null : Number(r.hp);
    a.gold = Number(r.gold);
    a.goldUnbanked = Number(r.gold_unbanked);
    a.safePlace = r.safe_place;
    a.deeds = parseDeeds(r.deeds);
  }

  onEvent(fn: (e: GameEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** @internal */
  emit(e: GameEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  notice(playerId: number, text: string): void {
    this.emit({ to: 'player', playerId, msg: { t: 'notice', text } });
  }

  // -------------------------------------------------------------------------
  // Chunks and planes.

  isGenerated(cx: number, cy: number): boolean {
    return this.generated.has(chunkKey(cx, cy));
  }

  generatedChunks(): Array<[number, number]> {
    return [...this.generated].map((k) => k.split(',').map(Number) as [number, number]);
  }

  private chunk(cx: number, cy: number): ChunkState | null {
    const k = chunkKey(cx, cy);
    const hit = this.chunks.get(k);
    if (hit) return hit;
    if (!this.generated.has(k)) return null;
    const row = this.ctx.db.prepare('SELECT terrain, feature, height, explored FROM chunks WHERE cx = ? AND cy = ?').get(cx, cy) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const state = { terrain: bytes(row.terrain), feature: bytes(row.feature), height: bytes(row.height), explored: bytes(row.explored) };
    this.chunks.set(k, state);
    return state;
  }

  terrainAt = (x: number, y: number): number => {
    const c = this.chunk(chunkOf(x), chunkOf(y));
    return c ? c.terrain[localOf(y) * CHUNK + localOf(x)] : T.VOID;
  };

  heightAt = (x: number, y: number): number => {
    const c = this.chunk(chunkOf(x), chunkOf(y));
    return c ? c.height[localOf(y) * CHUNK + localOf(x)] : 4;
  };

  /** The tiles of a plane (overworld or a dungeon) as a battle map. */
  mapOn(plane: string): BattleMap {
    const placeId = placeOfPlane(plane);
    if (placeId === null) return { terrainAt: this.terrainAt, heightAt: this.heightAt };
    const d = this.dungeons.get(placeId);
    if (!d) return { terrainAt: () => T.VOID, heightAt: () => 4 };
    return this.dungeons.map(d);
  }

  /** Generates one chunk if it does not exist yet. Only ever called for the ring around an adventurer. */
  private ensureChunk(cx: number, cy: number): void {
    const k = chunkKey(cx, cy);
    if (this.generated.has(k)) return;
    let c;
    try {
      c = generateChunk(this.seed, cx, cy);
    } catch (err) {
      // Never saved. Nobody can step into an ungenerated chunk, so play goes on.
      if (err instanceof ChunkProofError) console.error(`[quest] ${err.message}`);
      else console.error('[quest] chunk generation failed:', err);
      return;
    }
    const nowIso = this.ctx.clock().toISOString();
    const explored = new Uint8Array(BITMASK_BYTES);
    tx(this.ctx.db, () => {
      this.ensureRegion(regionOfChunk(cx), regionOfChunk(cy), nowIso);
      this.ctx.db
        .prepare('INSERT INTO chunks (cx, cy, terrain, feature, height, explored, generated_at, sites) VALUES (?, ?, ?, ?, ?, ?, ?, 1)')
        .run(cx, cy, c.terrain, c.feature, c.height, explored, nowIso);
    });
    this.generated.add(k);
    this.chunks.set(k, { terrain: c.terrain, feature: c.feature, height: c.height, explored });
    this.emit({ to: 'all', msg: { t: 'chunk', cx, cy } });
  }

  private ensureRegion(rx: number, ry: number, nowIso: string): void {
    const db = this.ctx.db;
    if (db.prepare('SELECT 1 FROM regions WHERE rx = ? AND ry = ?').get(rx, ry)) return;
    const plan = regionPlan(this.seed, rx, ry);
    db.prepare("INSERT INTO regions (rx, ry, name, theme, danger, named_by, created_at, sites) VALUES (?, ?, ?, ?, ?, 'template', ?, 1)").run(
      rx, ry, plan.name, plan.theme, plan.danger, nowIso,
    );
    const ins = db.prepare(
      "INSERT OR IGNORE INTO places (id, rx, ry, kind, name, named_by, x, y, is_start, shrine, created_at) VALUES (?, ?, ?, ?, ?, 'template', ?, ?, ?, ?, ?)",
    );
    for (const p of regionPlaces(this.seed, rx, ry)) {
      const shrine = (p.kind === 'landmark' && SHRINE_NAME.test(p.name)) || p.kind === 'shrine' ? 1 : 0;
      ins.run(p.id, rx, ry, p.kind, p.name, p.x, p.y, p.start ? 1 : 0, shrine, nowIso);
      const row: PlaceRow = { id: p.id, kind: p.kind, name: p.name, x: p.x, y: p.y, is_start: p.start ? 1 : 0, shrine, discovered_at: null };
      this.places.set(p.id, row);
      this.placeAt.set(tileKey(p.x, p.y), p.id);
    }
  }

  /** The ring rule: every chunk within GEN_RING chunks of tile (x, y) exists afterwards. */
  ensureRing(x: number, y: number): void {
    const cx = chunkOf(x);
    const cy = chunkOf(y);
    for (let dy = -GEN_RING; dy <= GEN_RING; dy++) for (let dx = -GEN_RING; dx <= GEN_RING; dx++) this.ensureChunk(cx + dx, cy + dy);
  }

  chunkPayload(cx: number, cy: number, seenBy?: number): Record<string, unknown> | null {
    const c = this.chunk(cx, cy);
    if (!c) return null;
    const out: Record<string, unknown> = { cx, cy, terrain: b64(c.terrain), feature: b64(c.feature), height: b64(c.height), explored: b64(c.explored) };
    if (seenBy !== undefined) out.seen = b64(this.seenBits(seenBy, cx, cy));
    return out;
  }

  // -------------------------------------------------------------------------
  // Exploration.

  private seenBits(advId: number, cx: number, cy: number): Uint8Array {
    const k = `${advId}:${cx},${cy}`;
    let bits = this.seen.get(k);
    if (!bits) {
      const row = this.ctx.db.prepare('SELECT bits FROM adventurer_seen WHERE adventurer_id = ? AND cx = ? AND cy = ?').get(advId, cx, cy) as
        | { bits: unknown }
        | undefined;
      bits = row ? bytes(row.bits) : new Uint8Array(BITMASK_BYTES);
      this.seen.set(k, bits);
    }
    return bits;
  }

  /** Marks everything within VISION of the adventurer as explored (for the world) and seen (by it). */
  private reveal(a: Adv): void {
    const placeId = placeOfPlane(a.plane);
    if (placeId !== null) {
      const d = this.dungeons.get(placeId);
      if (!d) return;
      for (const [cx, cy] of this.dungeons.reveal(d, a.x, a.y)) {
        this.emit({ to: 'all', msg: { t: 'explored', plane: a.plane, cx, cy, bits: b64(this.dungeons.chunkMask(d, cx, cy)) } });
      }
      return;
    }
    for (const [dx, dy] of VISION_OFFSETS) {
      const x = a.x + dx;
      const y = a.y + dy;
      const cx = chunkOf(x);
      const cy = chunkOf(y);
      const c = this.chunk(cx, cy);
      if (!c) continue;
      const i = localOf(y) * CHUNK + localOf(x);
      if (setBit(c.explored, i)) this.dirtyExplored.add(chunkKey(cx, cy));
      // Every place in sight, even on ground explored before it existed (3b sites).
      const placeId = this.placeAt.get(tileKey(x, y));
      if (placeId) this.discover(placeId, a);
      if (setBit(this.seenBits(a.id, cx, cy), i)) {
        this.dirtySeen.add(`${a.id}:${cx},${cy}`);
        // Phase 5a: a place in this adventurer's sight for the first time stops a Go.
        if (placeId) this.walks.onSight(a, placeId);
      }
    }
  }

  private discover(placeId: string, a: Adv): void {
    const p = this.places.get(placeId);
    if (!p || p.discovered_at !== null) return;
    p.discovered_at = this.ctx.clock().toISOString();
    this.ctx.db.prepare('UPDATE places SET discovered_at = ?, discovered_by = ? WHERE id = ? AND discovered_at IS NULL').run(p.discovered_at, a.id, p.id);
    this.emit({ to: 'all', msg: { t: 'place', place: this.publicPlace(p) } });
    // A settlement (or an inhabited site) is peopled as soon as anyone sees it, not when the DM first needs them.
    if (p.kind === 'settlement' || (isSiteKind(p.kind) && INHABITED.has(p.kind))) this.npcs.ensure(p.id);
    // First to find it: XP (created adventurers only).
    if (!isSiteKind(p.kind) || p.kind === 'hamlet') this.living.record('found', p.x, p.y, p.id, `${a.name} found ${p.name}.`, {}, undefined, [{ kind: 'adv', ref: String(a.id) }]);
    if (a.char) {
      const danger = regionDanger(regionOfTile(p.x), regionOfTile(p.y));
      let xp = (DISCOVERY_XP[p.kind] ?? SITE_DISCOVERY_XP[p.kind] ?? 0) + DISCOVERY_XP_PER_DANGER * danger;
      if (trainedSkills(a.char).includes('lore')) xp = Math.round(xp * LORE_DISCOVERY_MULT);
      a.deeds.discovered += 1;
      this.notice(a.playerId, `First to find ${p.name}: +${xp} XP.`);
      this.gainXp(a, xp);
    }
  }

  isExplored(x: number, y: number): boolean {
    const c = this.chunk(chunkOf(x), chunkOf(y));
    if (!c) return false;
    const i = localOf(y) * CHUNK + localOf(x);
    return (c.explored[i >> 3] & (1 << (i & 7))) !== 0;
  }

  hasSeen(advId: number, x: number, y: number): boolean {
    const bits = this.seenBits(advId, chunkOf(x), chunkOf(y));
    const i = localOf(y) * CHUNK + localOf(x);
    return (bits[i >> 3] & (1 << (i & 7))) !== 0;
  }

  // -------------------------------------------------------------------------
  // Adventurers.

  /** @internal */
  adv(id: number): Adv | null {
    return this.advs.get(id) ?? null;
  }

  /** @internal */
  /** Phase 4b: where an adventurer is on the world map (a dungeon's entrance while inside one). */
  worldPos(a: Adv): { x: number; y: number } {
    const place = a.plane === WORLD ? null : placeOfPlane(a.plane);
    const p = place ? this.placeInfo(place) : null;
    return p ? { x: p.x, y: p.y } : { x: a.x, y: a.y };
  }

  allAdvs(): Adv[] {
    return [...this.advs.values()];
  }

  private publicAdv(a: Adv): PublicAdventurer {
    return {
      id: a.id,
      name: a.name,
      playerId: a.playerId,
      player: a.player,
      x: a.x,
      y: a.y,
      plane: a.plane,
      online: a.sockets > 0,
      moving: a.pathIndex < a.path.length,
      lastSeenAt: a.lastSeenAt,
      created: a.char !== null,
      calling: a.char?.calling ?? null,
      level: a.char?.level ?? null,
      hp: a.char ? a.hp : null,
      maxHp: a.char ? maxHp(a.char) : null,
      fightId: a.fightId,
      resting: a.rest !== null,
    };
  }

  /** @internal Tells everyone an adventurer changed (presence, HP, plane). */
  announce(a: Adv): void {
    this.emit({ to: 'all', msg: { t: 'adventurer', adventurer: this.publicAdv(a) } });
  }

  private publicPlace(p: PlaceRow): PublicPlace {
    return { id: p.id, kind: p.kind, name: p.name, x: p.x, y: p.y, start: p.is_start === 1, shrine: p.shrine === 1, discoveredAt: p.discovered_at };
  }

  adventurer(id: number): PublicAdventurer | null {
    const a = this.advs.get(id);
    return a ? this.publicAdv(a) : null;
  }

  adventurers(): PublicAdventurer[] {
    return [...this.advs.values()].map((a) => this.publicAdv(a));
  }

  adventurersOf(playerId: number): PublicAdventurer[] {
    return this.adventurers().filter((a) => a.playerId === playerId);
  }

  /** A player's fallen hardcore adventurers: readable as history, not playable. */
  fallenOf(playerId: number): Array<{ id: number; name: string; calling: string | null; level: number | null; diedAt: string; graveId: number | null }> {
    const rows = this.ctx.db
      .prepare('SELECT a.id, a.name, a.calling, a.level, a.died_at, g.id AS grave_id FROM adventurers a LEFT JOIN graves g ON g.adventurer_id = a.id WHERE a.player_id = ? AND a.died_at IS NOT NULL ORDER BY a.died_at DESC')
      .all(playerId) as Array<{ id: number; name: string; calling: string | null; level: number | null; died_at: string; grave_id: number | null }>;
    return rows.map((r) => ({ id: r.id, name: r.name, calling: r.calling, level: r.level, diedAt: r.died_at, graveId: r.grave_id }));
  }

  ownedBy(advId: number, playerId: number): boolean {
    return this.advs.get(advId)?.playerId === playerId;
  }

  startTile(): [number, number] {
    for (const p of this.places.values()) if (p.is_start === 1) return [p.x, p.y];
    return [0, 0];
  }

  private startPlaceId(): string | null {
    for (const p of this.places.values()) if (p.is_start === 1) return p.id;
    return null;
  }

  createAdventurer(playerId: number, username: string, name: string): { ok: true; adventurer: PublicAdventurer } | { ok: false; error: 'limit_reached' } {
    const db = this.ctx.db;
    // Fallen (hardcore dead) adventurers stay as history but free their slot.
    const count = (db.prepare('SELECT COUNT(*) AS n FROM adventurers WHERE player_id = ? AND died_at IS NULL').get(playerId) as { n: number }).n;
    if (Number(count) >= MAX_ADVENTURERS) return { ok: false, error: 'limit_reached' };
    this.ensureRing(0, 0);
    const [x, y] = this.startTile();
    const nowIso = this.ctx.clock().toISOString();
    const r = db.prepare('INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)').run(playerId, name, x, y, nowIso, nowIso);
    const a = this.makeAdv(Number(r.lastInsertRowid), playerId, username, name, x, y, nowIso);
    this.advs.set(a.id, a);
    this.ensureRing(x, y);
    this.settleWhere(a);
    this.reveal(a);
    this.trailQueue.push([a.id, x, y, nowIso]);
    this.flush();
    this.announce(a);
    return { ok: true, adventurer: this.publicAdv(a) };
  }

  /** Character creation on top of a name-only adventurer. Validated input only (see rules/character.ts). */
  createCharacter(advId: number, input: CreationInput): Result {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (a.char) return { ok: false, error: 'already_created', message: 'This adventurer has already been created.' };
    const nowIso = this.ctx.clock().toISOString();
    tx(this.ctx.db, () => {
      const items: Item[] = startingGear(input.calling).map((g) => insertItem(this.ctx.db, g, 'adventurer', a.id, g.slot, true, nowIso));
      a.char = { calling: input.calling, stats: input.stats, scars: [], skills: input.skills, talents: [input.talent], level: 1, items, pool: 0 };
      a.deathMode = input.deathMode;
      a.xp = 0;
      a.hp = maxHp(a.char);
      a.gold = START_GOLD;
      a.goldUnbanked = 0;
      a.safePlace = a.safePlace ?? this.settlementAt(a)?.id ?? this.startPlaceId();
      a.deeds = { ...NO_DEEDS };
      this.ctx.db
        .prepare("UPDATE adventurers SET created = 1, calling = ?, skills = ?, death_mode = ? WHERE id = ? AND created = 0")
        .run(input.calling, JSON.stringify(input.skills), input.deathMode, a.id);
      this.saveChar(a);
    });
    // Phase 4a: whoever holds the town they start in is on their sheet from the first moment.
    const home = this.settlementAt(a);
    const holder = home ? this.factions.ownerOf(home.id) : null;
    if (holder) this.factions.meet(a.id, holder.id);
    this.announce(a);
    this.sendSheet(a);
    // Phase 3b: a brand-new adventurer starts with a scene, not an empty story.
    if (this.openingScenes) this.dm.opening(a);
    return { ok: true };
  }

  /** @internal Writes the character's changing fields. */
  saveChar(a: Adv): void {
    if (!a.char) return;
    this.ctx.db
      .prepare('UPDATE adventurers SET stats = ?, talents = ?, level = ?, xp = ?, hp = ?, scars = ?, gold = ?, gold_unbanked = ?, pool = ?, safe_place = ?, deeds = ?, plane = ?, x = ?, y = ? WHERE id = ?')
      .run(JSON.stringify(a.char.stats), JSON.stringify(a.char.talents), a.char.level, a.xp, a.hp, JSON.stringify(a.char.scars), a.gold, a.goldUnbanked, a.char.pool ?? 0, a.safePlace, JSON.stringify(a.deeds), a.plane, a.x, a.y, a.id);
  }

  /** @internal Adds XP; levels go up at once, the talent choice waits (never forced mid-fight). */
  gainXp(a: Adv, n: number): void {
    if (!a.char || n <= 0) return;
    a.xp += n;
    const level = levelForXp(a.xp);
    if (level > a.char.level) {
      const before = maxHp(a.char);
      a.char.level = level;
      a.hp = Math.max(1, (a.hp ?? before) + (maxHp(a.char) - before));
      this.notice(a.playerId, `${a.name} is now level ${level}. A talent choice is waiting on the sheet.`);
      this.announce(a);
    }
    this.saveChar(a);
    this.sendSheet(a);
  }

  /** The full character sheet: for the owner only. */
  sheet(advId: number): Record<string, unknown> | null {
    const a = this.advs.get(advId);
    if (!a) return null;
    const now = this.ctx.clock().getTime();
    const base = { id: a.id, name: a.name, created: a.char !== null, plane: a.plane, fightId: a.fightId };
    if (!a.char) return base;
    const d = derive(a.char);
    const pending = pendingLevel(a.char);
    const settlement = this.settlementAt(a);
    return {
      ...base,
      calling: a.char.calling,
      callingName: CALLING_DEFS[a.char.calling].name,
      deathMode: a.deathMode,
      level: a.char.level,
      xp: a.xp,
      xpForLevel: XP_FOR_LEVEL[a.char.level],
      xpForNext: a.char.level < 10 ? XP_FOR_LEVEL[a.char.level + 1] : null,
      hp: a.hp,
      baseStats: a.char.stats,
      scars: a.char.scars,
      skillsChosen: a.char.skills,
      talents: a.char.talents.map((id) => ({ id, name: TALENTS[id]?.name ?? id, text: TALENTS[id]?.text ?? '', level: TALENTS[id]?.level ?? null })),
      derived: d,
      items: a.char.items,
      gold: a.gold,
      goldUnbanked: a.goldUnbanked,
      deeds: a.deeds,
      pending:
        pending === null
          ? null
          : {
              level: pending,
              stat: grantsStatPoint(pending),
              choices: (talentChoices(a.char.calling, pending) ?? []).map((id) => ({ id, name: TALENTS[id].name, text: TALENTS[id].text })),
            },
      rest: a.rest
        ? {
            mode: a.rest.mode,
            passed: a.rest.passed,
            check: a.rest.check,
            startedAt: new Date(a.rest.startedAt).toISOString(),
            endsAt: new Date(a.rest.startedAt + a.rest.plan.ms).toISOString(),
            ms: a.rest.plan.ms,
            elapsed: now - a.rest.startedAt,
            startHp: a.rest.startHp,
            missing: a.rest.missing,
          }
        : null,
      settlement: settlement
        ? {
            id: settlement.id,
            name: settlement.name,
            kind: settlement.kind,
            x: settlement.x,
            y: settlement.y,
            r: settlement.kind === 'hamlet' ? HAMLET_GROUNDS : SETTLEMENT_RADIUS,
            services: this.living.shutReason(settlement.id) ? [] : this.servicesAt(settlement),
          }
        : null,
      safePlace: a.safePlace ? (this.places.get(a.safePlace)?.name ?? null) : null,
      abilities: d.abilities.map((ab) => ({ ...ab, target: ABILITIES[ab.id].target, range: ABILITIES[ab.id].range })),
      jobs: this.jobs.list(a.id),
      wanted: this.npcs.wanted(a.id),
      // Phase 4a: standing with every faction this adventurer has met, and who holds the place they stand in.
      standing: this.factions.standingsOf(a.id),
      heldBy: (() => {
        const here = this.localPlace(a) ?? this.placeNear(a);
        const s = here ? this.factions.standingAt(a.id, here.id) : null;
        return s ? { id: s.faction.id, name: s.faction.name, kind: s.faction.kind, placeName: here?.name ?? null, value: s.value, tier: standingTier(s.value) } : null;
      })(),
    };
  }

  /** @internal */
  sendSheet(a: Adv): void {
    this.emit({ to: 'player', playerId: a.playerId, msg: { t: 'sheet', sheet: this.sheet(a.id) } });
  }

  /** A socket started (+1) or stopped (-1) playing this adventurer. */
  attach(advId: number, delta: 1 | -1): void {
    const a = this.advs.get(advId);
    if (!a) return;
    const wasOnline = a.sockets > 0;
    a.sockets = Math.max(0, a.sockets + delta);
    if (a.sockets === 0 && wasOnline) {
      this.stopAdv(a);
      a.lastSeenAt = this.ctx.clock().toISOString();
      a.moved = true;
      this.flush();
    }
    if (a.sockets > 0 && !wasOnline) {
      if (a.plane === WORLD) this.ensureRing(a.x, a.y);
      this.reveal(a);
      this.flush();
      // Phase 4b: back after a while, "while you were away".
      this.recaps.onReturn(a.id, a.lastSeenAt);
    }
    if (wasOnline !== a.sockets > 0) this.announce(a);
  }

  /** A player's connection opened (+1) or closed (-1). Used to tell who has left a fight. */
  playerConnection(playerId: number, delta: 1 | -1): void {
    const now = this.ctx.clock().getTime();
    const s = this.playerSockets.get(playerId) ?? { count: 0, lostAt: now };
    s.count = Math.max(0, s.count + delta);
    if (s.count === 0) s.lostAt = now;
    this.playerSockets.set(playerId, s);
  }

  /** "Left": no live connection for LEFT_AFTER_MS. Everyone gets that grace after a restart too. */
  playerAbsent(playerId: number, leftAfterMs: number): boolean {
    const now = this.ctx.clock().getTime();
    const s = this.playerSockets.get(playerId);
    if (s && s.count > 0) return false;
    const lostAt = s ? s.lostAt : this.bootAt;
    return now - lostAt >= leftAfterMs;
  }

  /** @internal Stops walking (and announces the stop). */
  stopAdv(a: Adv): void {
    // Phase 5a: a Go under way ends too (a fight, a rest, Stop, a lost connection); it can be carried on.
    this.walks.interrupted(a);
    const wasMoving = a.pathIndex < a.path.length;
    a.path = [];
    a.pathIndex = 0;
    a.travelTo = null;
    if (wasMoving) {
      if (a.plane === WORLD) {
        this.trailQueue.push([a.id, a.x, a.y, this.ctx.clock().toISOString()]);
        a.trailX = a.x;
        a.trailY = a.y;
      }
      this.emit({ to: 'all', msg: { t: 'pos', id: a.id, x: a.x, y: a.y, plane: a.plane, moving: false, speed: a.speed } });
    }
  }

  stop(advId: number): void {
    const a = this.advs.get(advId);
    if (a) this.stopAdv(a);
  }

  private startPath(a: Adv, path: Array<[number, number]>, speed: number, travelTo: string | null): void {
    const idle = a.pathIndex >= a.path.length;
    // Moving already: keep the step timer, so a new target never speeds you up.
    if (idle) a.lastStepAt = this.ctx.clock().getTime();
    a.path = path;
    a.pathIndex = 0;
    a.speed = speed;
    a.travelTo = travelTo;
    this.emit({ to: 'player', playerId: a.playerId, msg: { t: 'path', id: a.id, path, speed } });
  }

  /** @internal Phase 5a: one leg of a Go (walks.ts), without ending the Go it belongs to. */
  walkPath(a: Adv, path: Array<[number, number]>, speed: number, travelTo: string | null): void {
    this.endRest(a, 'You stop resting.');
    this.startPath(a, path, speed, travelTo);
  }

  requestMove(advId: number, tx_: number, ty: number): MoveResult {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (!Number.isInteger(tx_) || !Number.isInteger(ty) || Math.abs(tx_) > COORD_LIMIT || Math.abs(ty) > COORD_LIMIT) {
      return { ok: false, error: 'invalid_target' };
    }
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    const terrainAt = this.mapOn(a.plane).terrainAt;
    const t = terrainAt(tx_, ty);
    if (t === T.VOID) return { ok: false, error: 'not_generated' };
    if (!isWalkable(t)) return { ok: false, error: 'blocked' };
    const path = findPath(terrainAt, a.x, a.y, tx_, ty, { maxNodes: 40000 });
    if (!path) return { ok: false, error: 'unreachable' };
    this.walks.cancel(a);
    this.endRest(a, 'You stop resting.');
    this.startPath(a, path, WALK_SPEED, null);
    return { ok: true, path };
  }

  requestTravel(advId: number, placeId: string): MoveResult {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (a.plane !== WORLD) return { ok: false, error: 'in_dungeon' };
    const p = this.places.get(placeId);
    if (!p || p.discovered_at === null) return { ok: false, error: 'unknown_place' };
    const path = findPath(this.terrainAt, a.x, a.y, p.x, p.y, { maxNodes: 400000, greed: 2 });
    if (!path) return { ok: false, error: 'unreachable' };
    this.walks.cancel(a);
    this.endRest(a, 'You stop resting.');
    this.startPath(a, path, TRAVEL_SPEED, p.id);
    return { ok: true, path };
  }

  /** Advances every moving adventurer, then rests and fights. */
  tick(): void {
    const now = this.ctx.clock().getTime();
    for (const a of this.advs.values()) {
      if (a.pathIndex >= a.path.length) continue;
      const stepMs = 1000 / a.speed;
      let n = Math.floor((now - a.lastStepAt) / stepMs);
      if (n <= 0) continue;
      if (n > MAX_STEPS_PER_TICK) {
        n = MAX_STEPS_PER_TICK;
        a.lastStepAt = now - stepMs * n;
      }
      const terrainAt = this.mapOn(a.plane).terrainAt;
      let taken = 0;
      while (taken < n && a.pathIndex < a.path.length) {
        const [nx, ny] = a.path[a.pathIndex];
        const legal = Math.max(Math.abs(nx - a.x), Math.abs(ny - a.y)) === 1 && isWalkable(terrainAt(nx, ny));
        if (!legal) {
          a.path = [];
          a.pathIndex = 0;
          break;
        }
        a.pathIndex++;
        const changedChunk = chunkOf(nx) !== chunkOf(a.x) || chunkOf(ny) !== chunkOf(a.y);
        a.x = nx;
        a.y = ny;
        taken++;
        if (changedChunk && a.plane === WORLD) this.ensureRing(a.x, a.y);
        this.reveal(a);
        if (a.plane === WORLD && Math.max(Math.abs(a.x - a.trailX), Math.abs(a.y - a.trailY)) >= TRAIL_SPACING) {
          this.trailQueue.push([a.id, a.x, a.y, new Date(now).toISOString()]);
          a.trailX = a.x;
          a.trailY = a.y;
        }
        if (this.afterStep(a)) break;
      }
      a.lastStepAt += taken * stepMs;
      a.lastSeenAt = new Date(now).toISOString();
      a.moved = true;
      let moving = a.pathIndex < a.path.length;
      if (!moving) {
        a.path = [];
        a.pathIndex = 0;
        a.travelTo = null;
        if (a.plane === WORLD && (a.x !== a.trailX || a.y !== a.trailY)) {
          this.trailQueue.push([a.id, a.x, a.y, new Date(now).toISOString()]);
          a.trailX = a.x;
          a.trailY = a.y;
        }
        // Phase 5a: a leg of a Go walked out: arrived, or on to the next leg.
        if (this.walks.walking(a.id)) {
          this.walks.onPathEnd(a);
          moving = a.pathIndex < a.path.length;
        }
      }
      this.emit({ to: 'all', msg: { t: 'pos', id: a.id, x: a.x, y: a.y, plane: a.plane, moving, speed: a.speed } });
      this.checkRegion(a);
    }
    this.tickRests(now);
    this.flush();
    this.fights.tick(now);
    this.trades.tick();
    // Phase 3b: roamers (and the fights they start), happenings, bands and raids.
    this.life.tick(now);
    this.happenings.tick(now);
    this.living.tick(now);
    this.worldTick.tick(now);
    this.whatNow.tick(now);
    // Phase 5c: escalation and the stage routes, at most once a real minute (never in the What now tick).
    this.mysteries.tick(now);
  }

  /**
   * After each step: banking and shrines, dungeon groups noticing you, and
   * the road's own encounters. Returns true when the walk was interrupted.
   */
  private afterStep(a: Adv): boolean {
    if (!a.char || a.fightId !== null) return false;
    const placeId = placeOfPlane(a.plane);
    if (placeId !== null) {
      const d = this.dungeons.get(placeId);
      if (!d) return false;
      const map = this.dungeons.map(d);
      const now = this.ctx.clock().getTime();
      for (const g of this.dungeons.liveGroups(d, now)) {
        if (this.dungeons.engaged.has(`${placeId}:${g.id}`)) continue;
        if ((a.calmGroups.get(`${placeId}:${g.id}`) ?? 0) > now) continue;
        if (Math.max(Math.abs(g.x - a.x), Math.abs(g.y - a.y)) <= GROUP_SIGHT && lineOfSight(map, a.x, a.y, g.x, g.y)) {
          return this.fights.startDungeonFight(a, d, g);
        }
      }
      return false;
    }
    if (this.checkTown(a)) {
      a.encounterSteps = 0;
      this.happenings.resetSteps(a);
      return a.fightId !== null;
    }
    this.visitShrines(a);
    this.checkPlace(a);
    // Phase 3b: no invisible encounter roll in the open world any more. Trouble
    // comes from roamers you can see (life.ts); encounterSteps and calmSteps
    // still give the grace after a fight or a town, and talked-down peace.
    a.encounterSteps += 1;
    if (a.calmSteps > 0) a.calmSteps -= 1;
    // Phase 5a: a Go stops for something hostile coming at you.
    this.walks.onStep(a);
    this.happenings.onStep(a);
    return a.fightId !== null;
  }

  /**
   * The settlement or hamlet whose grounds the adventurer stands in (overworld
   * only). Hamlets (3b) count once they are in the places table.
   */
  settlementAt(a: { x: number; y: number; plane: string }): Town | null {
    if (a.plane !== WORLD) return null;
    const rx = regionOfTile(a.x);
    const ry = regionOfTile(a.y);
    for (const p of regionPlan(this.seed, rx, ry).places) {
      if (p.kind === 'settlement' && Math.hypot(p.x - a.x, p.y - a.y) <= SETTLEMENT_RADIUS) return { id: p.id, name: this.places.get(p.id)?.name ?? p.name, x: p.x, y: p.y, kind: 'settlement' };
    }
    for (const p of regionSites(this.seed, rx, ry)) {
      if (p.kind !== 'hamlet' || Math.hypot(p.x - a.x, p.y - a.y) > HAMLET_GROUNDS) continue;
      const row = this.places.get(p.id);
      if (row) return { id: p.id, name: row.name, x: p.x, y: p.y, kind: 'hamlet' };
    }
    return null;
  }

  /** A non-settlement place within ARRIVE_RANGE (overworld only). Hamlets are settlements for this. */
  placeNear(a: { x: number; y: number; plane: string }): { id: string; name: string; kind: string } | null {
    if (a.plane !== WORLD) return null;
    for (const p of regionPlaces(this.seed, regionOfTile(a.x), regionOfTile(a.y))) {
      if (p.kind === 'settlement' || p.kind === 'hamlet') continue;
      if (Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y)) > ARRIVE_RANGE) continue;
      const row = this.places.get(p.id);
      if (row) return { id: p.id, name: row.name, kind: p.kind };
    }
    return null;
  }

  /**
   * Where the people an adventurer can talk to are: the settlement or hamlet
   * grounds they stand in, or an inhabited site (a farmstead, a camp...) they
   * are at. Null out in the open.
   */
  localPlace(a: { x: number; y: number; plane: string }): { id: string; name: string; kind: string } | null {
    const town = this.settlementAt(a);
    if (town) return town;
    if (a.plane !== WORLD) return null;
    for (const p of regionSites(this.seed, regionOfTile(a.x), regionOfTile(a.y))) {
      const kind = p.kind as SiteKind;
      if (!INHABITED.has(kind) || Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y)) > SITE_RADIUS[kind] + 2) continue;
      const row = this.places.get(p.id);
      if (row) return { id: p.id, name: row.name, kind: p.kind };
    }
    return null;
  }

  /** A place's kind and name from the places table (null if it is not there). */
  placeInfo(id: string): { id: string; name: string; kind: string; x: number; y: number; discovered: boolean } | null {
    const p = this.places.get(id);
    return p ? { id: p.id, name: p.name, kind: p.kind, x: p.x, y: p.y, discovered: p.discovered_at !== null } : null;
  }

  /** The services a settlement or hamlet offers by its kind (raids can shut them: see townCheck). */
  servicesAt(town: { kind: string }): readonly ServiceName[] {
    return SERVICES_BY_KIND[town.kind] ?? [];
  }

  /** Arriving at a landmark, ruin or dungeon mouth: noticed once per visit. */
  private checkPlace(a: Adv): void {
    const p = this.placeNear(a);
    if ((p?.id ?? null) === a.atPlace) return;
    a.atPlace = p?.id ?? null;
    if (p) for (const fn of this.hooks.arrive) this.runHooks('arrive', () => fn(a, p.id));
  }

  /** A listener's failure is logged and never stops the tick. */
  private runHooks(what: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      console.error(`[quest] ${what} hook failed:`, err instanceof Error ? err.stack : err);
    }
  }

  /** Crossing into another region: noticed for the DM (a line, and the naming pass). */
  private checkRegion(a: Adv): void {
    if (a.plane !== WORLD) return;
    const rx = regionOfTile(a.x);
    const ry = regionOfTile(a.y);
    const key = `${rx},${ry}`;
    if (a.regionKey === key) return;
    const first = a.regionKey === null;
    a.regionKey = key;
    if (!first) for (const fn of this.hooks.enterRegion) this.runHooks('enterRegion', () => fn(a, rx, ry));
  }

  /** Notices entering (and leaving) a settlement or hamlet. Returns true while the adventurer is in one. */
  private checkTown(a: Adv): boolean {
    const town = this.settlementAt(a);
    if (!town) {
      if (a.inTown !== null) {
        a.inTown = null;
        // The sheet says where you are (the Town button reads it): say you left.
        this.sendSheet(a);
      }
      return false;
    }
    if (a.inTown !== town.id) {
      a.inTown = town.id;
      this.enterSettlement(a, town);
    }
    return true;
  }

  /**
   * Entering any settlement banks everything carried, makes it the place you
   * wake if you fall, and brings the courier's parcels.
   */
  private enterSettlement(a: Adv, town: Town): void {
    const placeId = town.id;
    const npcs = this.npcs.ensure(placeId);
    // The courier works between settlements; hamlets have none.
    if (a.char && town.kind === 'settlement') this.trades.deliver(a);
    for (const fn of this.hooks.arrive) this.runHooks('arrive', () => fn(a, placeId));
    // Wanted here: the guards come for you, and nobody will deal with you.
    const wanted = a.char ? this.npcs.wantedAt(a.id, placeId) : null;
    if (wanted && a.fightId === null) {
      const guards = npcs.filter((n) => n.role === 'guard' && n.alive && !n.missing);
      this.notice(a.playerId, `You are wanted in ${wanted.placeName ?? 'this place'} (${wanted.bounty} gold).${guards.length ? ' The guards have seen you.' : ''}`);
      const danger = regionDanger(regionOfTile(a.x), regionOfTile(a.y));
      if (guards.length) this.fights.startNpcFight(a, placeId, guards, danger, 'hero');
    }
    // Phase 4a: you have met whoever holds this place; hunted by them, their guards come for you on sight.
    const holder = a.char ? this.factions.ownerOf(placeId) : null;
    if (holder && a.char) {
      this.factions.meet(a.id, holder.id);
      if (!wanted && a.fightId === null && this.factions.hunted(a.id, placeId)) {
        const guards = npcs.filter((n) => n.role === 'guard' && n.alive && !n.missing);
        this.notice(a.playerId, `${holder.name} hold ${town.name}, and they are hunting you.${guards.length ? ' The guards have seen you.' : ''}`);
        if (guards.length) this.fights.startNpcFight(a, placeId, guards, regionDanger(regionOfTile(a.x), regionOfTile(a.y)), 'hero');
      }
    }
    // No safe bed (and no bank) among people who want you hanged.
    if (wanted) {
      this.sendSheet(a);
      return;
    }
    const unbanked = a.goldUnbanked > 0 || (a.char?.items.some((i) => !i.banked) ?? false);
    if (a.safePlace === placeId && !unbanked) {
      this.sendSheet(a);
      return;
    }
    a.safePlace = placeId;
    if (unbanked && a.char) {
      a.gold += a.goldUnbanked;
      a.goldUnbanked = 0;
      for (const i of a.char.items) i.banked = true;
      bankAll(this.ctx.db, a.id);
      this.notice(a.playerId, 'Safe in town: everything you carry is banked.');
    }
    this.saveChar(a);
    this.sendSheet(a);
  }

  private visitShrines(a: Adv): void {
    for (const p of this.places.values()) {
      if (p.shrine !== 1 || a.safePlace === p.id) continue;
      if (Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y)) <= SHRINE_RANGE) {
        a.safePlace = p.id;
        this.notice(a.playerId, `You pray at ${p.name}. If you fall, you will wake here.`);
        this.saveChar(a);
      }
    }
  }

  /** The tile a fallen adventurer wakes on: their last settlement or shrine, else the start. */
  respawnTile(a: Adv): [number, number] {
    const p = a.safePlace ? this.places.get(a.safePlace) : null;
    return p ? [p.x, p.y] : this.startTile();
  }

  // -------------------------------------------------------------------------
  // Rest.

  startRest(advId: number, mode: RestMode): Result {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (!a.char || a.hp === null) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (a.rest) return { ok: false, error: 'already_resting' };
    if (!canRestMode(a.char, mode)) return { ok: false, error: 'cannot_pray' };
    const max = maxHp(a.char);
    const poolFull = (a.char.pool ?? 0) === 0;
    if (a.hp >= max && poolFull) return { ok: false, error: 'already_full' };
    this.stopAdv(a);
    const now = this.ctx.clock().getTime();
    const check = mode === 'plain' ? null : restCheck(this.rng, a.char);
    const missing = max - a.hp;
    // A full rest refills a Paladin's pool even at full HP: give it a minimum length.
    const plan = restPlan(Math.max(missing, poolFull ? 0 : 1), a.char, mode, check?.passed ?? false);
    const danger = a.plane === WORLD ? regionDanger(regionOfTile(a.x), regionOfTile(a.y)) : (this.dungeons.get(placeOfPlane(a.plane) as string)?.danger ?? 1);
    const off = restInterruption(this.rng, danger, plan.ms, this.settlementAt(a) !== null);
    a.rest = { mode, passed: check?.passed ?? false, check, startedAt: now, startHp: a.hp, missing, plan, interruptAt: off === null ? null : now + off };
    const how = mode === 'plain' ? 'You rest.' : `${mode === 'pray' ? 'You pray' : 'You meditate'}: ${check?.total} against ${check?.dc}, ${check?.passed ? `the rest goes ${plan.mult}x faster` : 'an ordinary rest'}.`;
    this.notice(a.playerId, `${how} About ${Math.ceil(plan.ms / 1000)} seconds to full health.`);
    this.announce(a);
    this.sendSheet(a);
    return { ok: true };
  }

  /** Stops a rest early, keeping what was healed. */
  endRest(a: Adv, text?: string): void {
    if (!a.rest) return;
    const now = this.ctx.clock().getTime();
    a.hp = a.rest.startHp + healedSoFar(a.rest.plan, a.rest.missing, now - a.rest.startedAt);
    a.rest = null;
    this.saveChar(a);
    if (text) this.notice(a.playerId, `${text} ${a.hp} HP now.`);
    this.announce(a);
    this.sendSheet(a);
  }

  stopRest(advId: number): Result {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (!a.rest) return { ok: false, error: 'not_resting' };
    this.endRest(a, 'You stop resting.');
    return { ok: true };
  }

  private tickRests(now: number): void {
    for (const a of this.advs.values()) {
      const r = a.rest;
      if (!r || !a.char) continue;
      const elapsed = now - r.startedAt;
      if (r.interruptAt !== null && now >= r.interruptAt && a.sockets === 0) {
        // Nobody is playing them: nothing is pulled into a fight while their player is away.
        r.interruptAt = null;
      }
      if (r.interruptAt !== null && now >= r.interruptAt) {
        this.endRest(a, 'Something finds you while you rest.');
        if (!this.fights.startWildFight(a, { kind: 'rest' })) this.notice(a.playerId, 'It moved on.');
        continue;
      }
      const hp = r.startHp + healedSoFar(r.plan, r.missing, elapsed);
      if (elapsed >= r.plan.ms) {
        a.hp = maxHp(a.char);
        a.char.pool = 0;
        a.rest = null;
        this.saveChar(a);
        this.notice(a.playerId, `${a.name} is fully rested.`);
        this.announce(a);
        this.sendSheet(a);
      } else if (hp !== a.hp) {
        a.hp = hp;
        this.saveChar(a);
        this.announce(a);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Character choices, gear, potions.

  chooseLevel(advId: number, talent: unknown, stat: unknown): Result {
    const a = this.advs.get(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight', message: 'Finish the fight first.' };
    const r = applyLevelChoice(a.char, talent, stat);
    if (!r.ok) return r;
    const before = maxHp(a.char);
    a.char = r.character;
    a.hp = Math.max(1, (a.hp ?? 0) + (maxHp(a.char) - before));
    this.saveChar(a);
    this.announce(a);
    this.sendSheet(a);
    return { ok: true };
  }

  equip(advId: number, itemId: unknown, equipIt: boolean): Result {
    const a = this.advs.get(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight', message: 'In a fight, swapping a weapon is an action from the fight bar.' };
    if (typeof itemId !== 'number' || !Number.isInteger(itemId)) return { ok: false, error: 'invalid_item' };
    const item = a.char.items.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: 'not_your_item' };
    const slot = slotFor(item.base);
    if (!slot) return { ok: false, error: 'not_equippable' };
    const before = maxHp(a.char);
    if (!equipIt) {
      if (item.slot === null) return { ok: false, error: 'not_equipped' };
      item.slot = null;
      setSlot(this.ctx.db, item.id, null);
    } else {
      if (item.slot === slot) return { ok: false, error: 'already_equipped' };
      const twoHanded = (b: string): boolean => {
        const w = BASES[b];
        return w.kind === 'weapon' && w.twoHanded;
      };
      for (const other of a.char.items) {
        if (other.id === item.id || other.slot === null) continue;
        const clash = other.slot === slot || (slot === 'shield' && other.slot === 'weapon' && twoHanded(other.base)) || (slot === 'weapon' && twoHanded(item.base) && other.slot === 'shield');
        if (clash) {
          other.slot = null;
          setSlot(this.ctx.db, other.id, null);
        }
      }
      item.slot = slot;
      setSlot(this.ctx.db, item.id, slot);
    }
    // Losing a Hardy item can lower max HP: never above the new maximum.
    const after = maxHp(a.char);
    if (a.hp !== null && after < before) a.hp = Math.min(a.hp, after);
    this.saveChar(a);
    this.announce(a);
    this.sendSheet(a);
    return { ok: true };
  }

  /** A potion outside a fight: instant healing. */
  drink(advId: number, itemId: unknown): Result<{ healed: number }> {
    const a = this.advs.get(advId);
    if (!a || !a.char || a.hp === null) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight', message: 'In a fight, a potion is an action from the fight bar.' };
    if (typeof itemId !== 'number' || !Number.isInteger(itemId)) return { ok: false, error: 'invalid_item' };
    const item = a.char.items.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: 'not_your_item' };
    if (item.base !== 'potion') return { ok: false, error: 'not_a_potion' };
    const max = maxHp(a.char);
    if (a.hp >= max) return { ok: false, error: 'already_full' };
    this.endRest(a);
    const r = potionHeal(this.rng, item.rarity);
    const healed = Math.min(max - a.hp, r.total);
    a.hp += healed;
    a.char.items = a.char.items.filter((i) => i.id !== item.id);
    deleteItem(this.ctx.db, item.id);
    this.saveChar(a);
    this.notice(a.playerId, `${item.name}: ${r.label} = ${r.total}, ${healed} HP back.`);
    this.announce(a);
    this.sendSheet(a);
    return { ok: true, healed };
  }

  // -------------------------------------------------------------------------
  // Settlements: shop and healer.

  /**
   * Can this adventurer use a settlement service here? Not in a fight, in a
   * settlement, not wanted here, and (phase 3) the NPC who runs it alive.
   */
  townCheck(advId: number, service: ServiceName | null = null): { ok: true; a: Adv; char: Character; town: Town } | { ok: false; error: string; message?: string } {
    const a = this.advs.get(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    const town = this.settlementAt(a);
    if (!town) return { ok: false, error: 'not_in_settlement', message: 'There is no shop or healer out here. Find a settlement.' };
    const wanted = this.npcs.wantedAt(a.id, town.id);
    if (wanted) return { ok: false, error: 'wanted', message: `Nobody here will deal with you: you are wanted (${wanted.bounty} gold). Pay the bounty at another settlement's board, or wait it out.` };
    if (service && !this.servicesAt(town).includes(service)) {
      const hint = town.kind === 'hamlet' ? ' A hamlet has a trader and the headman’s notices; find a settlement for the rest.' : '';
      return { ok: false, error: 'no_service', message: `There is no ${SERVICE_LABEL[service]} in ${town.name}.${hint}` };
    }
    const shut = service ? this.living.shutReason(town.id) : null;
    if (shut) return { ok: false, error: 'service_shut', message: shut };
    // Phase 4a: hostile (or hunted) with the faction that holds this place: its people refuse you.
    const refusal = this.factions.refusal(a.id, town.id);
    if (refusal) return { ok: false, error: 'faction_hostile', message: refusal };
    if (service && service !== 'courier') {
      const open = this.npcs.service(town.id, service);
      if (!open.ok) return { ok: false, error: open.error, message: open.message };
    }
    return { ok: true, a, char: a.char, town };
  }

  /** A talked-down price (percent off) at this settlement's service. */
  discountPct(a: Adv, town: { id: string; x: number; y: number }, service: 'shop' | 'healer' | 'forge'): number {
    // Phase 4a: a talked-down discount and standing with the place's holder stack, capped (negative: a surcharge).
    // Phase 4b: the region's prices (dearer after raids) come off the talked-down part.
    const region = this.worldTick.regionWorld(regionOfTile(town.x), regionOfTile(town.y));
    return this.factions.pricePct(a.id, town.id, this.npcs.discount(a.id, town.id, service) - region.prices);
  }

  /** A price after a talked-down discount (or a wary surcharge, a negative pct), never below 1. */
  discounted(price: number, pct: number): number {
    return pct !== 0 ? Math.max(1, Math.round(price * (1 - pct / 100))) : price;
  }

  private persuades(c: Character): boolean {
    return trainedSkills(c).includes('persuade');
  }

  buyPrice(base: string, c: Character, pct = 0): number {
    const p = BASES[base].price;
    return this.discounted(Math.max(1, Math.round(p * (this.persuades(c) ? 1 - PERSUADE_DISCOUNT : 1))), pct);
  }

  sellPrice(item: Item, c: Character): number {
    return Math.max(1, Math.floor(itemValue(item) * SELL_FRACTION * (this.persuades(c) ? 1 + PERSUADE_DISCOUNT : 1)));
  }

  shop(advId: number): Result<{ shop: Record<string, unknown> }> {
    const t = this.townCheck(advId);
    if (!t.ok) return t;
    const shopPct = this.discountPct(t.a, t.town, 'shop');
    const healPct = this.discountPct(t.a, t.town, 'healer');
    // Who runs each counter (phase 3), and whether it is open.
    const counters: Record<string, unknown> = {};
    const services = this.servicesAt(t.town);
    const shut = this.living.shutReason(t.town.id);
    for (const svc of ['shop', 'healer', 'forge', 'board'] as const) {
      if (!services.includes(svc)) {
        counters[svc] = { open: false, message: `No ${SERVICE_LABEL[svc]} in ${t.town.name}.`, npc: null, none: true };
        continue;
      }
      const r = this.npcs.service(t.town.id, svc);
      const npc = r.npc ? { id: r.npc.id, name: r.npc.name, role: r.npc.role } : null;
      counters[svc] = shut ? { open: false, message: shut, npc } : r.ok ? { open: true, npc } : { open: false, message: r.message, npc };
    }
    return {
      ok: true,
      shop: {
        settlement: t.town.name,
        placeId: t.town.id,
        kind: t.town.kind,
        services: shut ? [] : services,
        gold: t.a.gold + t.a.goldUnbanked,
        stock: SHOP_STOCK.map((base) => ({ base, name: BASES[base].name, kind: BASES[base].kind, price: this.buyPrice(base, t.char, shopPct) })),
        sell: t.char.items.filter((i) => i.slot === null).map((i) => ({ id: i.id, name: i.name, rarity: i.rarity, price: this.sellPrice(i, t.char) })),
        healer: { healPrice: this.discounted(HEALER_HEAL_PRICE, healPct), scarPrice: this.discounted(SCAR_REMOVAL_PRICE, healPct), scars: t.char.scars, hp: t.a.hp, maxHp: maxHp(t.char) },
        counters,
        faction: (() => {
          const s = this.factions.standingAt(t.a.id, t.town.id);
          return s ? { id: s.faction.id, name: s.faction.name, kind: s.faction.kind, value: s.value, tier: standingTier(s.value) } : null;
        })(),
        discounts: { shop: shopPct, healer: healPct, forge: this.discountPct(t.a, t.town, 'forge') },
      },
    };
  }

  private spend(a: Adv, n: number): boolean {
    if (a.gold + a.goldUnbanked < n) return false;
    const fromBank = Math.min(a.gold, n);
    a.gold -= fromBank;
    a.goldUnbanked -= n - fromBank;
    return true;
  }

  buy(advId: number, base: unknown): Result {
    const t = this.townCheck(advId, 'shop');
    if (!t.ok) return t;
    if (typeof base !== 'string' || !SHOP_STOCK.includes(base)) return { ok: false, error: 'not_for_sale' };
    const price = this.buyPrice(base, t.char, this.discountPct(t.a, t.town, 'shop'));
    if (!this.spend(t.a, price)) return { ok: false, error: 'not_enough_gold', message: `That costs ${price} gold.` };
    tx(this.ctx.db, () => {
      t.char.items.push(insertItem(this.ctx.db, base === 'potion' ? makeItem(this.rng, 'potion', 1, 'common') : commonItem(base), 'adventurer', t.a.id, null, true, this.ctx.clock().toISOString()));
      this.saveChar(t.a);
    });
    this.sendSheet(t.a);
    return { ok: true };
  }

  sell(advId: number, itemId: unknown): Result {
    const t = this.townCheck(advId, 'shop');
    if (!t.ok) return t;
    if (typeof itemId !== 'number' || !Number.isInteger(itemId)) return { ok: false, error: 'invalid_item' };
    const item = t.char.items.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: 'not_your_item' };
    if (item.slot !== null) return { ok: false, error: 'equipped', message: 'Take it off first.' };
    if (isQuestItem(item.base)) return { ok: false, error: 'quest_item', message: 'That belongs to a job.' };
    const price = this.sellPrice(item, t.char);
    tx(this.ctx.db, () => {
      t.char.items = t.char.items.filter((i) => i.id !== item.id);
      deleteItem(this.ctx.db, item.id);
      t.a.gold += price;
      this.saveChar(t.a);
    });
    this.sendSheet(t.a);
    return { ok: true };
  }

  /** The healer: full HP (and a full Lay on Hands pool) at once, safely, for a small fee. */
  heal(advId: number): Result {
    const t = this.townCheck(advId, 'healer');
    if (!t.ok) return t;
    const max = maxHp(t.char);
    if ((t.a.hp ?? 0) >= max && (t.char.pool ?? 0) === 0) return { ok: false, error: 'already_full' };
    const price = this.discounted(HEALER_HEAL_PRICE, this.discountPct(t.a, t.town, 'healer'));
    if (!this.spend(t.a, price)) return { ok: false, error: 'not_enough_gold', message: `The healer asks ${price} gold.` };
    this.endRest(t.a);
    t.a.hp = max;
    t.char.pool = 0;
    this.saveChar(t.a);
    this.announce(t.a);
    this.sendSheet(t.a);
    return { ok: true };
  }

  removeScar(advId: number, stat: unknown): Result {
    const t = this.townCheck(advId, 'healer');
    if (!t.ok) return t;
    if (typeof stat !== 'string' || !(STATS as readonly string[]).includes(stat)) return { ok: false, error: 'invalid_stat' };
    const i = t.char.scars.indexOf(stat as Stat);
    if (i < 0) return { ok: false, error: 'no_such_scar' };
    const price = this.discounted(SCAR_REMOVAL_PRICE, this.discountPct(t.a, t.town, 'healer'));
    if (!this.spend(t.a, price)) return { ok: false, error: 'not_enough_gold', message: `Removing a scar costs ${price} gold.` };
    const before = maxHp(t.char);
    t.char.scars.splice(i, 1);
    t.a.hp = (t.a.hp ?? 0) + Math.max(0, maxHp(t.char) - before);
    this.saveChar(t.a);
    this.announce(t.a);
    this.sendSheet(t.a);
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // Dungeons.

  enterDungeon(advId: number): Result {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (!a.char) return { ok: false, error: 'create_first', message: 'Finish creating your adventurer first.' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (a.plane !== WORLD) return { ok: false, error: 'in_dungeon' };
    const place = [...this.places.values()].find((p) => p.kind === 'dungeon' && Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y)) <= 1);
    if (!place) return { ok: false, error: 'no_entrance', message: 'Stand at a dungeon entrance to go in.' };
    if (!PLACE_ID_RE.test(place.id)) return { ok: false, error: 'no_entrance' };
    const d = this.dungeons.ensure(place.id, regionDanger(regionOfTile(place.x), regionOfTile(place.y)) + DUNGEON_DANGER_BONUS);
    if (!d) return { ok: false, error: 'dungeon_unavailable', message: 'The way in has collapsed. Try another day.' };
    this.endRest(a);
    this.stopAdv(a);
    a.plane = dungeonPlane(place.id);
    [a.x, a.y] = d.entry;
    a.moved = true;
    this.saveChar(a);
    this.reveal(a);
    this.dungeons.flush();
    this.announce(a);
    this.sendSheet(a);
    return { ok: true };
  }

  leaveDungeon(advId: number): Result {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    const placeId = placeOfPlane(a.plane);
    if (placeId === null) return { ok: false, error: 'not_in_dungeon' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    const d = this.dungeons.get(placeId);
    const place = this.places.get(placeId);
    if (!d || !place) return { ok: false, error: 'not_in_dungeon' };
    if (Math.max(Math.abs(d.exit[0] - a.x), Math.abs(d.exit[1] - a.y)) > 1) return { ok: false, error: 'not_at_exit', message: 'Walk back to the way out first.' };
    this.endRest(a);
    this.stopAdv(a);
    this.leaveTo(a, WORLD, place.x, place.y);
    return { ok: true };
  }

  /** @internal Moves an adventurer to another plane and tile. */
  leaveTo(a: Adv, plane: string, x: number, y: number): void {
    a.plane = plane;
    a.x = x;
    a.y = y;
    a.trailX = x;
    a.trailY = y;
    a.moved = true;
    if (plane === WORLD) this.ensureRing(x, y);
    this.saveChar(a);
    this.reveal(a);
    a.regionKey = plane === WORLD ? `${regionOfTile(x)},${regionOfTile(y)}` : null;
    a.atPlace = this.placeNear(a)?.id ?? null;
    if (a.char && a.fightId === null) this.checkTown(a);
    this.flush();
    this.announce(a);
    this.sendSheet(a);
  }

  /** What a player may see of a dungeon one of their adventurers is in. */
  dungeonPayload(placeId: string, playerId: number): Record<string, unknown> | null {
    const inside = [...this.advs.values()].some((a) => a.playerId === playerId && a.plane === dungeonPlane(placeId));
    if (!inside) return null;
    const d = this.dungeons.get(placeId);
    if (!d) return null;
    const now = this.ctx.clock().getTime();
    const chunks = [];
    for (let cy = 0; cy < d.size / CHUNK; cy++) {
      for (let cx = 0; cx < d.size / CHUNK; cx++) {
        chunks.push({
          cx,
          cy,
          terrain: b64(this.dungeons.slice(d, d.terrain, cx, cy)),
          feature: b64(this.dungeons.slice(d, d.feature, cx, cy)),
          height: b64(this.dungeons.slice(d, d.height, cx, cy)),
          explored: b64(this.dungeons.chunkMask(d, cx, cy)),
        });
      }
    }
    const seen = (x: number, y: number): boolean => this.dungeons.isExplored(d, x, y);
    return {
      placeId,
      name: this.places.get(placeId)?.name ?? null,
      size: d.size,
      danger: d.danger,
      exit: d.exit,
      chunks,
      groups: this.dungeons.liveGroups(d, now).filter((g) => seen(g.x, g.y)).map((g) => ({ id: g.id, x: g.x, y: g.y, boss: g.boss, count: g.foes.length })),
      chests: d.chests.filter((c) => seen(c.x, c.y)).map((c) => ({ id: c.id, x: c.x, y: c.y, boss: c.boss, opened: c.openedAt !== null })),
    };
  }

  openChest(advId: number, chestId: unknown): Result {
    const a = this.advs.get(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    const placeId = placeOfPlane(a.plane);
    const d = placeId ? this.dungeons.get(placeId) : null;
    if (!d) return { ok: false, error: 'not_in_dungeon' };
    const chest = typeof chestId === 'string' ? d.chests.find((c) => c.id === chestId) : undefined;
    if (!chest) return { ok: false, error: 'no_such_chest' };
    if (Math.max(Math.abs(chest.x - a.x), Math.abs(chest.y - a.y)) > 1) return { ok: false, error: 'too_far' };
    if (chest.openedAt !== null) return { ok: false, error: 'already_open' };
    const nowIso = this.ctx.clock().toISOString();
    chest.openedAt = nowIso;
    chest.openedBy = a.id;
    const gold = 5 * d.danger + Math.floor(this.rng.next() * 10 * d.danger);
    const specs = [lootItem(this.rng, d.danger, chest.boss ? 'rare' : 'common')];
    if (this.rng.next() < 0.5) specs.push(makeItem(this.rng, 'potion', d.danger, rollRarity(this.rng, d.danger)));
    tx(this.ctx.db, () => {
      for (const s of specs) (a.char as Character).items.push(insertItem(this.ctx.db, s, 'adventurer', a.id, null, false, nowIso));
      a.goldUnbanked += gold;
      this.dungeons.saveChests(d);
      this.saveChar(a);
    });
    this.notice(a.playerId, `The chest holds ${gold} gold and ${specs.map((s) => s.name).join(', ')}.`);
    this.emit({ to: 'all', msg: { t: 'dungeon', placeId: d.placeId } });
    this.sendSheet(a);
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // Loot piles and graves.

  piles(ownerPlayerId: number): PublicPile[] {
    const rows = this.ctx.db
      .prepare(
        `SELECT p.id, p.owner_id, p.plane, p.x, p.y, p.gold, (SELECT COUNT(*) FROM items i WHERE i.holder = 'pile' AND i.holder_id = p.id) AS items
         FROM piles p JOIN adventurers a ON a.id = p.owner_id WHERE p.taken_at IS NULL AND a.player_id = ?`,
      )
      .all(ownerPlayerId) as Array<{ id: number; owner_id: number; plane: string; x: number; y: number; gold: number; items: number }>;
    return rows.map((r) => ({ id: r.id, ownerId: r.owner_id, plane: r.plane, x: r.x, y: r.y, gold: r.gold, items: Number(r.items) }));
  }

  graves(): PublicGrave[] {
    const rows = this.ctx.db
      .prepare(
        `SELECT g.*, (SELECT COUNT(*) FROM items i WHERE i.holder = 'grave' AND i.holder_id = g.id) AS items FROM graves g ORDER BY g.id`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      adventurerId: Number(r.adventurer_id),
      plane: String(r.plane),
      x: Number(r.x),
      y: Number(r.y),
      name: String(r.name),
      calling: String(r.calling),
      level: Number(r.level),
      deeds: parseDeeds(r.deeds as string),
      killedBy: r.killed_by === null ? null : String(r.killed_by),
      diedAt: String(r.died_at),
      items: Number(r.items),
      gold: Number(r.gold),
    }));
  }

  /** Takes everything from your own pile (owner only) or from any grave (anyone), standing next to it. */
  loot(advId: number, kind: unknown, id: unknown): Result<{ gold: number; items: string[] }> {
    const a = this.advs.get(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if ((kind !== 'pile' && kind !== 'grave') || typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return { ok: false, error: 'invalid_loot' };
    const db = this.ctx.db;
    const row = (kind === 'pile'
      ? db.prepare('SELECT id, owner_id, plane, x, y, gold, taken_at FROM piles WHERE id = ?').get(id)
      : db.prepare('SELECT id, adventurer_id AS owner_id, plane, x, y, gold, NULL AS taken_at FROM graves WHERE id = ?').get(id)) as
      | { id: number; owner_id: number; plane: string; x: number; y: number; gold: number; taken_at: string | null }
      | undefined;
    if (!row || row.taken_at !== null) return { ok: false, error: 'nothing_there' };
    if (kind === 'pile' && row.owner_id !== a.id) return { ok: false, error: 'not_yours', message: 'Only the one who dropped it can pick it up.' };
    if (row.plane !== a.plane || Math.max(Math.abs(row.x - a.x), Math.abs(row.y - a.y)) > 1) return { ok: false, error: 'too_far' };
    const items = loadItems(db, kind, row.id);
    if (items.length === 0 && row.gold === 0) return { ok: false, error: 'nothing_there' };
    tx(db, () => {
      moveItems(db, items.map((i) => i.id), 'adventurer', a.id, false);
      for (const i of items) (a.char as Character).items.push({ ...i, slot: null, banked: false });
      a.goldUnbanked += row.gold;
      if (kind === 'pile') db.prepare('UPDATE piles SET taken_at = ?, gold = 0 WHERE id = ?').run(this.ctx.clock().toISOString(), row.id);
      else db.prepare('UPDATE graves SET gold = 0 WHERE id = ?').run(row.id);
      this.saveChar(a);
    });
    if (kind === 'pile') this.emit({ to: 'player', playerId: a.playerId, msg: { t: 'piles', piles: this.piles(a.playerId) } });
    else this.emit({ to: 'all', msg: { t: 'graves', graves: this.graves() } });
    this.sendSheet(a);
    return { ok: true, gold: row.gold, items: items.map((i) => i.name) };
  }

  /**
   * @internal A normal adventurer still down when a fight ends: wakes at
   * their last settlement or shrine at half HP with one scar, and drops
   * everything unbanked where they fell (only they can pick it up).
   */
  fallNormal(a: Adv, fellAt: { plane: string; x: number; y: number }): string {
    const c = a.char as Character;
    const db = this.ctx.db;
    const st = effectiveStats(c);
    const scarable = STATS.filter((s) => st[s] > 0);
    const scar = scarable.length ? pick(this.rng, scarable) : null;
    if (scar) c.scars.push(scar);
    // Unbanked loot, and any job parcel (it never stays with a fallen carrier).
    const unbanked = c.items.filter((i) => !i.banked || isQuestItem(i.base));
    let pileNote = '';
    if (unbanked.length > 0 || a.goldUnbanked > 0) {
      const nowIso = this.ctx.clock().toISOString();
      const r = db.prepare('INSERT INTO piles (owner_id, plane, x, y, gold, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(a.id, fellAt.plane, fellAt.x, fellAt.y, a.goldUnbanked, nowIso);
      moveItems(db, unbanked.map((i) => i.id), 'pile', Number(r.lastInsertRowid), false);
      c.items = c.items.filter((i) => i.banked && !isQuestItem(i.base));
      pileNote = ` Dropped where you fell: ${a.goldUnbanked} gold and ${unbanked.length} item${unbanked.length === 1 ? '' : 's'}.`;
      a.goldUnbanked = 0;
    }
    a.hp = Math.max(1, Math.floor(maxHp(c) / 2));
    a.rest = null;
    a.encounterSteps = 0;
    const [x, y] = this.respawnTile(a);
    this.leaveTo(a, WORLD, x, y);
    const where = a.safePlace ? (this.places.get(a.safePlace)?.name ?? 'the start') : 'the start';
    const text = `${a.name} fell and woke at ${where} with ${a.hp} HP${scar ? ` and a scar (-1 ${scar[0].toUpperCase()}${scar.slice(1)})` : ''}.${pileNote}`;
    this.emit({ to: 'player', playerId: a.playerId, msg: { t: 'piles', piles: this.piles(a.playerId) } });
    this.notice(a.playerId, text);
    return text;
  }

  /**
   * @internal A hardcore adventurer still down when a fight ends is dead:
   * a grave with their deeds appears where they fell, and all their gear
   * and gold stay on the body for anyone to take.
   */
  fallHardcore(a: Adv, fellAt: { plane: string; x: number; y: number }, killedBy: string | null): string {
    const c = a.char as Character;
    const db = this.ctx.db;
    const nowIso = this.ctx.clock().toISOString();
    tx(db, () => {
      const r = db
        .prepare('INSERT INTO graves (adventurer_id, plane, x, y, name, calling, level, deeds, killed_by, gold, died_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(a.id, fellAt.plane, fellAt.x, fellAt.y, a.name, CALLING_DEFS[c.calling].name, c.level, JSON.stringify(a.deeds), killedBy, a.gold + a.goldUnbanked, nowIso);
      moveItems(db, c.items.map((i) => i.id), 'grave', Number(r.lastInsertRowid), false);
      a.gold = 0;
      a.goldUnbanked = 0;
      a.hp = 0;
      c.items = [];
      this.saveChar(a);
      db.prepare('UPDATE adventurers SET died_at = ?, plane = ?, x = ?, y = ? WHERE id = ?').run(nowIso, fellAt.plane, fellAt.x, fellAt.y, a.id);
    });
    this.advs.delete(a.id);
    if (fellAt.plane === WORLD) this.living.record('death', fellAt.x, fellAt.y, null, `${a.name} the ${CALLING_DEFS[c.calling].name} died out on the road${killedBy ? `, killed by ${killedBy}` : ''}. There is a grave.`, {}, undefined, [{ kind: 'adv', ref: String(a.id) }]);
    this.emit({ to: 'all', msg: { t: 'gone', id: a.id } });
    this.emit({ to: 'all', msg: { t: 'graves', graves: this.graves() } });
    const text = `${a.name} is dead. ${killedBy ? `${killedBy} did it. ` : ''}A grave marks the spot.`;
    this.notice(a.playerId, text);
    return text;
  }

  // -------------------------------------------------------------------------
  // Persistence.

  /** Writes positions, exploration and trails; tells clients what was explored. */
  flush(): void {
    const db = this.ctx.db;
    const moved = [...this.advs.values()].filter((a) => a.moved);
    this.dungeons.flush();
    if (moved.length === 0 && this.dirtyExplored.size === 0 && this.dirtySeen.size === 0 && this.trailQueue.length === 0) return;
    const explored = [...this.dirtyExplored];
    tx(db, () => {
      const pos = db.prepare('UPDATE adventurers SET x = ?, y = ?, plane = ?, last_seen_at = ? WHERE id = ?');
      for (const a of moved) {
        pos.run(a.x, a.y, a.plane, a.lastSeenAt, a.id);
        a.moved = false;
      }
      const ex = db.prepare('UPDATE chunks SET explored = ? WHERE cx = ? AND cy = ?');
      for (const k of explored) {
        const [cx, cy] = k.split(',').map(Number);
        const c = this.chunk(cx, cy);
        if (c) ex.run(c.explored, cx, cy);
      }
      const seen = db.prepare('INSERT OR REPLACE INTO adventurer_seen (adventurer_id, cx, cy, bits) VALUES (?, ?, ?, ?)');
      for (const k of this.dirtySeen) {
        const [id, rest] = k.split(':');
        const [cx, cy] = rest.split(',').map(Number);
        seen.run(Number(id), cx, cy, this.seen.get(k) as Uint8Array);
      }
      const trail = db.prepare('INSERT INTO adventurer_trail (adventurer_id, x, y, at) VALUES (?, ?, ?, ?)');
      for (const [id, x, y, at] of this.trailQueue) trail.run(id, x, y, at);
    });
    this.dirtyExplored.clear();
    this.dirtySeen.clear();
    this.trailQueue = [];
    for (const k of explored) {
      const [cx, cy] = k.split(',').map(Number);
      const c = this.chunk(cx, cy);
      if (c) this.emit({ to: 'all', msg: { t: 'explored', cx, cy, bits: b64(c.explored) } });
    }
  }

  /**
   * The naming pass renamed places (and maybe the region and its NPCs): the
   * in-memory place names follow, and clients reload what they show.
   */
  renamed(placeIds: string[]): void {
    for (const id of placeIds) {
      const row = this.ctx.db.prepare('SELECT name FROM places WHERE id = ?').get(id) as { name: string } | undefined;
      const p = this.places.get(id);
      if (row && p) p.name = row.name;
    }
    this.emit({ to: 'all', msg: { t: 'renamed' } });
  }

  // -------------------------------------------------------------------------
  // Read models.

  discoveredPlaces(): PublicPlace[] {
    return [...this.places.values()].filter((p) => p.discovered_at !== null).map((p) => this.publicPlace(p));
  }

  trails(): Array<{ id: number; points: Array<[number, number]> }> {
    const rows = this.ctx.db.prepare('SELECT adventurer_id, x, y FROM adventurer_trail ORDER BY adventurer_id, id').all() as Array<{
      adventurer_id: number;
      x: number;
      y: number;
    }>;
    const by = new Map<number, Array<[number, number]>>();
    for (const r of rows) {
      if (!this.advs.has(r.adventurer_id)) continue;
      const list = by.get(r.adventurer_id) ?? [];
      list.push([r.x, r.y]);
      by.set(r.adventurer_id, list);
    }
    return [...by].map(([id, points]) => ({ id, points }));
  }

  /** Phase 5c: game time now (ms from day 1, 00:00), from the fixed epochs and the real clock. */
  gameNow(realNow: number = this.ctx.clock().getTime()): number {
    return gameTime(this.clockEpoch, realNow);
  }

  /** What a client needs to run the clock itself: the epochs and the speed, sent once. */
  clockView(): { epochAt: string; gameMs: number; speed: number } {
    return { epochAt: new Date(this.clockEpoch.epochAt).toISOString(), gameMs: this.clockEpoch.gameMs, speed: CLOCK_SPEED };
  }

  regions(): Array<{ rx: number; ry: number; name: string; theme: string; danger: number; namedBy: string }> {
    const rows = this.ctx.db.prepare('SELECT rx, ry, name, theme, danger, named_by FROM regions ORDER BY rx, ry').all() as Array<{
      rx: number;
      ry: number;
      name: string;
      theme: string;
      danger: number;
      named_by: string;
    }>;
    return rows.map((r) => ({ rx: r.rx, ry: r.ry, name: r.name, theme: r.theme, danger: r.danger, namedBy: r.named_by }));
  }

  /** Every adventurer, alive or fallen, for the admin. Unknown is null, never zero. */
  adminAdventurers(): Array<Record<string, unknown>> {
    const rows = this.ctx.db
      .prepare('SELECT a.id, a.name, a.x, a.y, a.plane, a.last_seen_at, a.created, a.calling, a.level, a.death_mode, a.died_at, p.username FROM adventurers a JOIN players p ON p.id = a.player_id WHERE p.removed_at IS NULL ORDER BY a.id')
      .all() as Array<{ id: number; name: string; x: number; y: number; plane: string; last_seen_at: string; created: number; calling: string | null; level: number | null; death_mode: string | null; died_at: string | null; username: string }>;
    return rows.map((r) => {
      const live = this.advs.get(r.id);
      return {
        id: r.id,
        name: r.name,
        player: r.username,
        x: live?.x ?? r.x,
        y: live?.y ?? r.y,
        plane: live?.plane ?? r.plane,
        online: live ? live.sockets > 0 : false,
        lastSeenAt: live?.lastSeenAt ?? r.last_seen_at,
        created: r.created === 1,
        calling: r.calling,
        level: r.created === 1 ? (live?.char?.level ?? r.level) : null,
        alive: r.died_at === null,
        deathMode: r.death_mode,
      };
    });
  }

  /** A removed player's adventurers leave the world and their sockets are closed. */
  removePlayer(playerId: number): void {
    for (const a of [...this.advs.values()]) {
      if (a.playerId !== playerId) continue;
      this.stopAdv(a);
      this.fights.removeHero(a);
      this.advs.delete(a.id);
      this.emit({ to: 'all', msg: { t: 'gone', id: a.id } });
    }
    this.emit({ to: 'kick', playerId });
    this.flush();
  }
}

export { layPoolMax };
