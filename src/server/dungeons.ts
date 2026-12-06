// Dungeon interiors in the database: generated on first entry, then stored.
// Each lives on its own plane ("d:<place id>") with its own coordinates, so
// it can never overwrite overworld tiles.
import { lineOfSight } from '../rules/battlemap.ts';
import type { BattleMap } from '../rules/battlemap.ts';
import { DUNGEON_BOSS_RESTOCK_MS, DUNGEON_RESTOCK_MS } from '../rules/tuning.ts';
import { DUNGEON_SIZE, DungeonProofError, generateDungeon } from '../world/dungeon.ts';
import type { DungeonChest, DungeonGroup, Room } from '../world/dungeon.ts';
import { BITMASK_BYTES, CHUNK, T, setBit } from '../world/tiles.ts';
import type { Ctx } from './db.ts';

export const PLACE_ID_RE = /^-?[0-9]{1,7}_-?[0-9]{1,7}_[0-9]{1,3}$/;
const DUNGEON_VISION = 6;

export function dungeonPlane(placeId: string): string {
  return `d:${placeId}`;
}

/** The place id of a dungeon plane, or null for the overworld. */
export function placeOfPlane(plane: string): string | null {
  return plane.startsWith('d:') ? plane.slice(2) : null;
}

export interface StoredGroup extends DungeonGroup {
  clearedAt: string | null;
}

export interface StoredChest extends DungeonChest {
  openedAt: string | null;
  openedBy: number | null;
}

export interface DungeonState {
  placeId: string;
  size: number;
  danger: number;
  terrain: Uint8Array;
  feature: Uint8Array;
  height: Uint8Array;
  /** One bit per tile, stored as one 128-byte mask per 32 x 32 chunk. */
  explored: Uint8Array;
  exit: [number, number];
  entry: [number, number];
  rooms: Room[];
  bossRoom: number;
  groups: StoredGroup[];
  chests: StoredChest[];
}

function bytes(v: unknown): Uint8Array {
  return v instanceof Uint8Array ? new Uint8Array(v) : new Uint8Array(0);
}

const chunksPerSide = DUNGEON_SIZE / CHUNK;

/** Index into the explored masks: chunk-major, like the overworld's per-chunk masks. */
function exploredIndex(x: number, y: number): [number, number] {
  const cx = Math.floor(x / CHUNK);
  const cy = Math.floor(y / CHUNK);
  const chunk = cy * chunksPerSide + cx;
  return [chunk, (y % CHUNK) * CHUNK + (x % CHUNK)];
}

export class Dungeons {
  private ctx: Ctx;
  private seed: number;
  private cache = new Map<string, DungeonState>();
  private dirty = new Set<string>();
  /** Groups currently in a fight, so they are not set off twice. */
  engaged = new Set<string>();

  constructor(ctx: Ctx, seed: number) {
    this.ctx = ctx;
    this.seed = seed;
  }

  get(placeId: string): DungeonState | null {
    const hit = this.cache.get(placeId);
    if (hit) return hit;
    const row = this.ctx.db.prepare('SELECT * FROM dungeons WHERE place_id = ?').get(placeId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const plan = JSON.parse(String(row.plan)) as { exit: [number, number]; entry: [number, number]; rooms: Room[]; bossRoom: number };
    const d: DungeonState = {
      placeId,
      size: Number(row.size),
      danger: Number(row.danger),
      terrain: bytes(row.terrain),
      feature: bytes(row.feature),
      height: bytes(row.height),
      explored: bytes(row.explored),
      ...plan,
      groups: JSON.parse(String(row.groups)) as StoredGroup[],
      chests: JSON.parse(String(row.chests)) as StoredChest[],
    };
    this.cache.set(placeId, d);
    return d;
  }

  /** The dungeon, generated and stored on first entry. Null if generation failed its proof (never saved). */
  ensure(placeId: string, danger: number): DungeonState | null {
    const have = this.get(placeId);
    if (have) return have;
    let plan;
    try {
      plan = generateDungeon(this.seed, placeId, danger);
    } catch (err) {
      if (err instanceof DungeonProofError) console.error(`[quest] ${err.message}`);
      else console.error('[quest] dungeon generation failed:', err);
      return null;
    }
    const explored = new Uint8Array(BITMASK_BYTES * chunksPerSide * chunksPerSide);
    const groups: StoredGroup[] = plan.groups.map((g) => ({ ...g, clearedAt: null }));
    const chests: StoredChest[] = plan.chests.map((c) => ({ ...c, openedAt: null, openedBy: null }));
    this.ctx.db
      .prepare('INSERT INTO dungeons (place_id, size, danger, terrain, feature, height, explored, plan, groups, chests, generated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(placeId, plan.size, danger, plan.terrain, plan.feature, plan.height, explored, JSON.stringify({ exit: plan.exit, entry: plan.entry, rooms: plan.rooms, bossRoom: plan.bossRoom }), JSON.stringify(groups), JSON.stringify(chests), this.ctx.clock().toISOString());
    return this.get(placeId);
  }

  terrainAt(d: DungeonState, x: number, y: number): number {
    if (x < 0 || y < 0 || x >= d.size || y >= d.size) return T.VOID;
    return d.terrain[y * d.size + x];
  }

  map(d: DungeonState): BattleMap {
    return {
      terrainAt: (x, y) => this.terrainAt(d, x, y),
      heightAt: (x, y) => (x < 0 || y < 0 || x >= d.size || y >= d.size ? 4 : d.height[y * d.size + x]),
    };
  }

  isExplored(d: DungeonState, x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= d.size || y >= d.size) return false;
    const [chunk, i] = exploredIndex(x, y);
    return (d.explored[chunk * BITMASK_BYTES + (i >> 3)] & (1 << (i & 7))) !== 0;
  }

  /** Marks what can be seen from (x, y): walls block the view. Returns the chunks that changed. */
  reveal(d: DungeonState, x: number, y: number): Array<[number, number]> {
    const map = this.map(d);
    const changed = new Set<number>();
    for (let dy = -DUNGEON_VISION; dy <= DUNGEON_VISION; dy++) {
      for (let dx = -DUNGEON_VISION; dx <= DUNGEON_VISION; dx++) {
        const tx = x + dx;
        const ty = y + dy;
        if (tx < 0 || ty < 0 || tx >= d.size || ty >= d.size || dx * dx + dy * dy > DUNGEON_VISION * DUNGEON_VISION + DUNGEON_VISION) continue;
        if (!lineOfSight(map, x, y, tx, ty)) continue;
        const [chunk, i] = exploredIndex(tx, ty);
        if (setBit(d.explored.subarray(chunk * BITMASK_BYTES, (chunk + 1) * BITMASK_BYTES), i)) changed.add(chunk);
      }
    }
    if (changed.size) this.dirty.add(d.placeId);
    return [...changed].map((c) => [c % chunksPerSide, Math.floor(c / chunksPerSide)] as [number, number]);
  }

  chunkMask(d: DungeonState, cx: number, cy: number): Uint8Array {
    const c = cy * chunksPerSide + cx;
    return d.explored.subarray(c * BITMASK_BYTES, (c + 1) * BITMASK_BYTES);
  }

  /** The 32 x 32 slices of a layer, chunk (cx, cy). */
  slice(d: DungeonState, layer: Uint8Array, cx: number, cy: number): Uint8Array {
    const out = new Uint8Array(CHUNK * CHUNK);
    for (let j = 0; j < CHUNK; j++) out.set(layer.subarray((cy * CHUNK + j) * d.size + cx * CHUNK, (cy * CHUNK + j) * d.size + cx * CHUNK + CHUNK), j * CHUNK);
    return out;
  }

  /** Groups that are waiting (not cleared, or restocked since). */
  liveGroups(d: DungeonState, now: number): StoredGroup[] {
    let changed = false;
    for (const g of d.groups) {
      if (g.clearedAt !== null && now - Date.parse(g.clearedAt) >= (g.boss ? DUNGEON_BOSS_RESTOCK_MS : DUNGEON_RESTOCK_MS)) {
        g.clearedAt = null;
        changed = true;
      }
    }
    if (changed) this.saveGroups(d);
    return d.groups.filter((g) => g.clearedAt === null);
  }

  setCleared(d: DungeonState, groupId: string, at: string | null): void {
    const g = d.groups.find((x) => x.id === groupId);
    if (g) g.clearedAt = at;
    this.saveGroups(d);
  }

  saveGroups(d: DungeonState): void {
    this.ctx.db.prepare('UPDATE dungeons SET groups = ? WHERE place_id = ?').run(JSON.stringify(d.groups), d.placeId);
  }

  saveChests(d: DungeonState): void {
    this.ctx.db.prepare('UPDATE dungeons SET chests = ? WHERE place_id = ?').run(JSON.stringify(d.chests), d.placeId);
  }

  flush(): void {
    for (const id of this.dirty) {
      const d = this.cache.get(id);
      if (d) this.ctx.db.prepare('UPDATE dungeons SET explored = ? WHERE place_id = ?').run(d.explored, id);
    }
    this.dirty.clear();
  }

  generatedCount(): number {
    return Number((this.ctx.db.prepare('SELECT COUNT(*) AS n FROM dungeons').get() as { n: number }).n);
  }
}
