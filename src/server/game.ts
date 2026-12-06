// The live world: lazy chunk generation, adventurers, server-authoritative
// movement and shared exploration. Pure world rules live in src/world; this
// module adds the database and the clock.
import { randomInt } from 'node:crypto';
import { ChunkProofError, generateChunk } from '../world/generate.ts';
import { findPath } from '../world/pathfind.ts';
import { regionPlan } from '../world/regions.ts';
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
  setBit,
  tileKey,
} from '../world/tiles.ts';
import { tx } from './db.ts';
import type { Ctx } from './db.ts';

export const MAX_ADVENTURERS = 3;
/** Walking pace and "Travel to" pace, in tiles per second. */
export const WALK_SPEED = 4;
export const TRAVEL_SPEED = 16;
/** A trail point is kept every this many tiles (Chebyshev) and at every stop. */
export const TRAIL_SPACING = 6;
const MAX_STEPS_PER_TICK = 40;
const COORD_LIMIT = 2 ** 23;

export interface PublicAdventurer {
  id: number;
  name: string;
  playerId: number;
  player: string;
  x: number;
  y: number;
  online: boolean;
  moving: boolean;
  lastSeenAt: string;
}

export interface PublicPlace {
  id: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  start: boolean;
  discoveredAt: string | null;
}

export type ServerMsg = Record<string, unknown> & { t: string };

export type GameEvent =
  | { to: 'all'; msg: ServerMsg }
  | { to: 'player'; playerId: number; msg: ServerMsg }
  | { to: 'kick'; playerId: number };

interface Adv {
  id: number;
  playerId: number;
  player: string;
  name: string;
  x: number;
  y: number;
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
  discovered_at: string | null;
}

export type MoveResult = { ok: true; path: Array<[number, number]> } | { ok: false; error: string };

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

export class Game {
  ctx: Ctx;
  seed: number;
  worldCreatedAt: string;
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

  constructor(ctx: Ctx, options: { seed?: number } = {}) {
    this.ctx = ctx;
    const db = ctx.db;
    let world = db.prepare('SELECT seed, created_at FROM world WHERE id = 1').get() as { seed: number; created_at: string } | undefined;
    if (!world) {
      const seed = options.seed ?? randomInt(1, 2 ** 31 - 1);
      db.prepare('INSERT INTO world (id, seed, created_at) VALUES (1, ?, ?)').run(seed, ctx.clock().toISOString());
      world = { seed, created_at: ctx.clock().toISOString() };
    }
    this.seed = Number(world.seed);
    this.worldCreatedAt = world.created_at;
    for (const r of db.prepare('SELECT cx, cy FROM chunks').all() as Array<{ cx: number; cy: number }>) {
      this.generated.add(chunkKey(r.cx, r.cy));
    }
    for (const p of db.prepare('SELECT id, kind, name, x, y, is_start, discovered_at FROM places').all() as unknown as PlaceRow[]) {
      this.places.set(p.id, p);
      this.placeAt.set(tileKey(p.x, p.y), p.id);
    }
    const rows = db
      .prepare(
        `SELECT a.id, a.player_id, a.name, a.x, a.y, a.last_seen_at, p.username
         FROM adventurers a JOIN players p ON p.id = a.player_id WHERE p.removed_at IS NULL`,
      )
      .all() as Array<{ id: number; player_id: number; name: string; x: number; y: number; last_seen_at: string; username: string }>;
    for (const r of rows) this.advs.set(r.id, this.makeAdv(r.id, r.player_id, r.username, r.name, r.x, r.y, r.last_seen_at));
  }

  private makeAdv(id: number, playerId: number, player: string, name: string, x: number, y: number, lastSeenAt: string): Adv {
    return { id, playerId, player, name, x, y, path: [], pathIndex: 0, speed: WALK_SPEED, lastStepAt: 0, sockets: 0, lastSeenAt, trailX: x, trailY: y, travelTo: null, moved: false };
  }

  onEvent(fn: (e: GameEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: GameEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  // -------------------------------------------------------------------------
  // Chunks.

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
        .prepare('INSERT INTO chunks (cx, cy, terrain, feature, height, explored, generated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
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
    db.prepare("INSERT INTO regions (rx, ry, name, theme, danger, named_by, created_at) VALUES (?, ?, ?, ?, ?, 'template', ?)").run(
      rx, ry, plan.name, plan.theme, plan.danger, nowIso,
    );
    const ins = db.prepare(
      "INSERT OR IGNORE INTO places (id, rx, ry, kind, name, named_by, x, y, is_start, created_at) VALUES (?, ?, ?, ?, ?, 'template', ?, ?, ?, ?)",
    );
    for (const p of plan.places) {
      ins.run(p.id, rx, ry, p.kind, p.name, p.x, p.y, p.start ? 1 : 0, nowIso);
      const row: PlaceRow = { id: p.id, kind: p.kind, name: p.name, x: p.x, y: p.y, is_start: p.start ? 1 : 0, discovered_at: null };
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
    for (const [dx, dy] of VISION_OFFSETS) {
      const x = a.x + dx;
      const y = a.y + dy;
      const cx = chunkOf(x);
      const cy = chunkOf(y);
      const c = this.chunk(cx, cy);
      if (!c) continue;
      const i = localOf(y) * CHUNK + localOf(x);
      if (setBit(c.explored, i)) {
        this.dirtyExplored.add(chunkKey(cx, cy));
        const placeId = this.placeAt.get(tileKey(x, y));
        if (placeId) this.discover(placeId, a);
      }
      if (setBit(this.seenBits(a.id, cx, cy), i)) this.dirtySeen.add(`${a.id}:${cx},${cy}`);
    }
  }

  private discover(placeId: string, a: Adv): void {
    const p = this.places.get(placeId);
    if (!p || p.discovered_at !== null) return;
    p.discovered_at = this.ctx.clock().toISOString();
    this.ctx.db.prepare('UPDATE places SET discovered_at = ?, discovered_by = ? WHERE id = ? AND discovered_at IS NULL').run(p.discovered_at, a.id, p.id);
    this.emit({ to: 'all', msg: { t: 'place', place: this.publicPlace(p) } });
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

  private publicAdv(a: Adv): PublicAdventurer {
    return {
      id: a.id,
      name: a.name,
      playerId: a.playerId,
      player: a.player,
      x: a.x,
      y: a.y,
      online: a.sockets > 0,
      moving: a.pathIndex < a.path.length,
      lastSeenAt: a.lastSeenAt,
    };
  }

  private publicPlace(p: PlaceRow): PublicPlace {
    return { id: p.id, kind: p.kind, name: p.name, x: p.x, y: p.y, start: p.is_start === 1, discoveredAt: p.discovered_at };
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

  ownedBy(advId: number, playerId: number): boolean {
    return this.advs.get(advId)?.playerId === playerId;
  }

  startTile(): [number, number] {
    for (const p of this.places.values()) if (p.is_start === 1) return [p.x, p.y];
    return [0, 0];
  }

  createAdventurer(playerId: number, username: string, name: string): { ok: true; adventurer: PublicAdventurer } | { ok: false; error: 'limit_reached' } {
    const db = this.ctx.db;
    const count = (db.prepare('SELECT COUNT(*) AS n FROM adventurers WHERE player_id = ?').get(playerId) as { n: number }).n;
    if (Number(count) >= MAX_ADVENTURERS) return { ok: false, error: 'limit_reached' };
    this.ensureRing(0, 0);
    const [x, y] = this.startTile();
    const nowIso = this.ctx.clock().toISOString();
    const r = db.prepare('INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)').run(playerId, name, x, y, nowIso, nowIso);
    const a = this.makeAdv(Number(r.lastInsertRowid), playerId, username, name, x, y, nowIso);
    this.advs.set(a.id, a);
    this.ensureRing(x, y);
    this.reveal(a);
    this.trailQueue.push([a.id, x, y, nowIso]);
    this.flush();
    this.emit({ to: 'all', msg: { t: 'adventurer', adventurer: this.publicAdv(a) } });
    return { ok: true, adventurer: this.publicAdv(a) };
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
      this.ensureRing(a.x, a.y);
      this.reveal(a);
      this.flush();
    }
    if (wasOnline !== a.sockets > 0) this.emit({ to: 'all', msg: { t: 'adventurer', adventurer: this.publicAdv(a) } });
  }

  private stopAdv(a: Adv): void {
    const wasMoving = a.pathIndex < a.path.length;
    a.path = [];
    a.pathIndex = 0;
    a.travelTo = null;
    if (wasMoving) {
      this.trailQueue.push([a.id, a.x, a.y, this.ctx.clock().toISOString()]);
      a.trailX = a.x;
      a.trailY = a.y;
      this.emit({ to: 'all', msg: { t: 'pos', id: a.id, x: a.x, y: a.y, moving: false, speed: a.speed } });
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

  requestMove(advId: number, tx: number, ty: number): MoveResult {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (!Number.isInteger(tx) || !Number.isInteger(ty) || Math.abs(tx) > COORD_LIMIT || Math.abs(ty) > COORD_LIMIT) {
      return { ok: false, error: 'invalid_target' };
    }
    const t = this.terrainAt(tx, ty);
    if (t === T.VOID) return { ok: false, error: 'not_generated' };
    if (!isWalkable(t)) return { ok: false, error: 'blocked' };
    const path = findPath(this.terrainAt, a.x, a.y, tx, ty, { maxNodes: 40000 });
    if (!path) return { ok: false, error: 'unreachable' };
    this.startPath(a, path, WALK_SPEED, null);
    return { ok: true, path };
  }

  requestTravel(advId: number, placeId: string): MoveResult {
    const a = this.advs.get(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    const p = this.places.get(placeId);
    if (!p || p.discovered_at === null) return { ok: false, error: 'unknown_place' };
    const path = findPath(this.terrainAt, a.x, a.y, p.x, p.y, { maxNodes: 400000, greed: 2 });
    if (!path) return { ok: false, error: 'unreachable' };
    this.startPath(a, path, TRAVEL_SPEED, p.id);
    return { ok: true, path };
  }

  /** Advances every moving adventurer by the steps its speed allows since its last step. */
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
      let taken = 0;
      while (taken < n && a.pathIndex < a.path.length) {
        const [nx, ny] = a.path[a.pathIndex];
        const legal = Math.max(Math.abs(nx - a.x), Math.abs(ny - a.y)) === 1 && isWalkable(this.terrainAt(nx, ny));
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
        if (changedChunk) this.ensureRing(a.x, a.y);
        this.reveal(a);
        if (Math.max(Math.abs(a.x - a.trailX), Math.abs(a.y - a.trailY)) >= TRAIL_SPACING) {
          this.trailQueue.push([a.id, a.x, a.y, new Date(now).toISOString()]);
          a.trailX = a.x;
          a.trailY = a.y;
        }
      }
      a.lastStepAt += taken * stepMs;
      a.lastSeenAt = new Date(now).toISOString();
      a.moved = true;
      const moving = a.pathIndex < a.path.length;
      if (!moving) {
        a.path = [];
        a.pathIndex = 0;
        a.travelTo = null;
        if (a.x !== a.trailX || a.y !== a.trailY) {
          this.trailQueue.push([a.id, a.x, a.y, new Date(now).toISOString()]);
          a.trailX = a.x;
          a.trailY = a.y;
        }
      }
      this.emit({ to: 'all', msg: { t: 'pos', id: a.id, x: a.x, y: a.y, moving, speed: a.speed } });
    }
    this.flush();
  }

  /** Writes positions, exploration and trails; tells clients what was explored. */
  private flush(): void {
    const db = this.ctx.db;
    const moved = [...this.advs.values()].filter((a) => a.moved);
    if (moved.length === 0 && this.dirtyExplored.size === 0 && this.dirtySeen.size === 0 && this.trailQueue.length === 0) return;
    const explored = [...this.dirtyExplored];
    tx(db, () => {
      const pos = db.prepare('UPDATE adventurers SET x = ?, y = ?, last_seen_at = ? WHERE id = ?');
      for (const a of moved) {
        pos.run(a.x, a.y, a.lastSeenAt, a.id);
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

  /** A removed player's adventurers leave the world and their sockets are closed. */
  removePlayer(playerId: number): void {
    for (const a of [...this.advs.values()]) {
      if (a.playerId !== playerId) continue;
      this.stopAdv(a);
      this.advs.delete(a.id);
      this.emit({ to: 'all', msg: { t: 'gone', id: a.id } });
    }
    this.emit({ to: 'kick', playerId });
    this.flush();
  }
}
