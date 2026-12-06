// Chunk generation (spec 5.2 steps 1 to 4) and the connectivity proof.
//
// generateChunk(seed, cx, cy) is pure: the same inputs give byte-identical
// output, whatever was generated before.
//
// Why nobody can be trapped (the proof each chunk must pass before it is kept):
//  1. Every seam between two chunks has a GATE: one position along the seam,
//     chosen from the seam's own hash and the pre-carve tiles on both sides,
//     so both chunks pick the same position without talking to each other.
//     Each chunk makes its side of every gate walkable.
//  2. Inside a chunk, every walkable tile, every gate and every place entrance
//     must be one 4-connected component. If not, the generator carves (a ford
//     through water, a pass through rock, a gap in a wall) and checks again.
//  3. So each chunk is connected inside, and to all four neighbours through
//     its gates: the whole world is one connected walkable area, at any size.
// A chunk that still fails after carving throws ChunkProofError and is never saved.
import { SETTLEMENT_RADIUS, LANE_LENGTH, SQUARE_HALF, baseTile, regionPlan, roadsNear } from './regions.ts';
import type { PlacePlan, Road } from './regions.ts';
import { MinHeap } from './heap.ts';
import { regionPlaces, regionSites, stampSite } from './sites.ts';
import { hash4 } from './noise.ts';
import { CHUNK, CHUNK_AREA, F, T, carvedTerrain, isWalkable, localOf, regionOfTile, tileKey } from './tiles.ts';
import type { ChunkData } from './tiles.ts';

export class ChunkProofError extends Error {}

/** A rectangle of pre-carve tiles (base terrain plus places, roads and fords). */
export interface Area {
  x0: number;
  y0: number;
  w: number;
  h: number;
  terrain: Uint8Array;
  feature: Uint8Array;
  height: Uint8Array;
}

/** Fords sit where a river crosses these lines (local x or y == 16 in every chunk). */
export const FORD_LINE = 16;

/**
 * Rasterises an area. Every tile's value depends only on (seed, x, y): the
 * set of stamps that can touch a tile is always included, applied in a
 * fixed order, so overlapping areas agree tile for tile.
 */
export function rasterise(seed: number, x0: number, y0: number, w: number, h: number, opts: { sites?: boolean } = {}): Area {
  const terrain = new Uint8Array(w * h);
  const feature = new Uint8Array(w * h);
  const height = new Uint8Array(w * h);
  const tmp = new Uint8Array(2);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      baseTile(seed, x0 + i, y0 + j, tmp);
      terrain[j * w + i] = tmp[0];
      height[j * w + i] = tmp[1];
    }
  }
  const inside = (x: number, y: number): boolean => x >= x0 && y >= y0 && x < x0 + w && y < y0 + h;
  const idx = (x: number, y: number): number => (y - y0) * w + (x - x0);
  const set = (x: number, y: number, t: number, f?: number): void => {
    if (!inside(x, y)) return;
    terrain[idx(x, y)] = t;
    if (f !== undefined) feature[idx(x, y)] = f;
  };

  const rxa = regionOfTile(x0);
  const rxb = regionOfTile(x0 + w - 1);
  const rya = regionOfTile(y0);
  const ryb = regionOfTile(y0 + h - 1);

  // Roads first (bridges where they meet water), in id order.
  const roads = new Map<string, Road>();
  for (let ry = rya; ry <= ryb; ry++) {
    for (let rx = rxa; rx <= rxb; rx++) for (const r of roadsNear(seed, rx, ry)) roads.set(r.id, r);
  }
  const roadTiles = new Set<number>();
  for (const id of [...roads.keys()].sort()) {
    for (const [x, y] of (roads.get(id) as Road).tiles) {
      roadTiles.add(tileKey(x, y));
      if (!inside(x, y)) continue;
      const t = terrain[idx(x, y)];
      set(x, y, t === T.WATER || t === T.RIVER || t === T.SHALLOWS || t === T.FORD || t === T.BRIDGE ? T.BRIDGE : T.ROAD);
    }
  }

  // Fords: every river tile on a ford line. A river that avoids every ford
  // line is trapped inside one 31 x 31 box, so fords come at least every
  // two chunks of river.
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (terrain[j * w + i] === T.RIVER && (localOf(x0 + i) === FORD_LINE || localOf(y0 + j) === FORD_LINE)) {
        terrain[j * w + i] = T.FORD;
      }
    }
  }

  // Places, from every region the area touches.
  for (let ry = rya; ry <= ryb; ry++) {
    for (let rx = rxa; rx <= rxb; rx++) {
      for (const p of regionPlan(seed, rx, ry).places) stampPlace(seed, p, inside, idx, terrain, feature, roadTiles);
    }
  }
  // Phase 3b sites, last. Each lies inside one chunk, clear of its edges, so it
  // never changes a seam (see sites.ts). `sites: false` draws the pre-3b world.
  if (opts.sites !== false) {
    const get = (x: number, y: number): number => (inside(x, y) ? terrain[idx(x, y)] : T.VOID);
    for (let ry = rya; ry <= ryb; ry++) {
      for (let rx = rxa; rx <= rxb; rx++) for (const p of regionSites(seed, rx, ry)) stampSite(seed, p, set, get);
    }
  }
  return { x0, y0, w, h, terrain, feature, height };
}

function stampPlace(
  seed: number,
  p: PlacePlan,
  inside: (x: number, y: number) => boolean,
  idx: (x: number, y: number) => number,
  terrain: Uint8Array,
  feature: Uint8Array,
  roadTiles: Set<number>,
): void {
  const set = (x: number, y: number, t: number, f?: number): void => {
    if (!inside(x, y)) return;
    terrain[idx(x, y)] = t;
    if (f !== undefined) feature[idx(x, y)] = f;
  };
  const get = (x: number, y: number): number => (inside(x, y) ? terrain[idx(x, y)] : T.VOID);
  const isRoad = (x: number, y: number): boolean => {
    const t = get(x, y);
    return t === T.ROAD || t === T.BRIDGE;
  };
  // Judged from the road paths themselves, not from the area's tiles, so the
  // answer is the same whichever area is being drawn.
  const hasRoad = (x0: number, y0: number, x1: number, y1: number): boolean => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (roadTiles.has(tileKey(x, y))) return true;
    return false;
  };
  // Small places keep any road under them (the road stays continuous).
  const setOffRoad = (x: number, y: number, t: number, f?: number): void => {
    if (isRoad(x, y)) {
      if (f !== undefined && inside(x, y)) feature[idx(x, y)] = f;
      return;
    }
    set(x, y, t, f);
  };

  if (p.kind === 'settlement') {
    const r = SETTLEMENT_RADIUS;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const t = get(p.x + dx, p.y + dy);
        if (t === T.VOID) continue;
        if (t === T.ROAD) continue;
        set(p.x + dx, p.y + dy, t === T.BRIDGE ? T.ROAD : T.GRASS, F.NONE);
      }
    }
    for (let dy = -SQUARE_HALF; dy <= SQUARE_HALF; dy++) {
      for (let dx = -SQUARE_HALF; dx <= SQUARE_HALF; dx++) set(p.x + dx, p.y + dy, T.FLOOR);
    }
    for (let d = SQUARE_HALF + 1; d <= LANE_LENGTH; d++) {
      set(p.x + d, p.y, T.ROAD);
      set(p.x - d, p.y, T.ROAD);
      set(p.x, p.y + d, T.ROAD);
      set(p.x, p.y - d, T.ROAD);
    }
    for (const b of p.buildings) {
      // A building never sits on a road passing through: skip it instead.
      if (hasRoad(b.x0, b.y0, b.x1, b.y1)) continue;
      for (let y = b.y0; y <= b.y1; y++) {
        for (let x = b.x0; x <= b.x1; x++) {
          const edge = x === b.x0 || x === b.x1 || y === b.y0 || y === b.y1;
          set(x, y, edge ? T.WALL : T.FLOOR, F.NONE);
        }
      }
      set(b.doorX, b.doorY, T.FLOOR, F.DOOR);
    }
    set(p.x, p.y, T.FLOOR, F.SETTLEMENT);
    return;
  }

  if (p.kind === 'ruin') {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy)) === 2;
        if (!ring) {
          setOffRoad(p.x + dx, p.y + dy, T.FLOOR);
          continue;
        }
        const gap = (dx === 0 || dy === 0) && hash4(seed, p.x, p.y, 71) % 4 === (dx === 0 ? (dy > 0 ? 0 : 1) : dx > 0 ? 2 : 3);
        const broken = hash4(seed, p.x + dx, p.y + dy, 72) % 3 === 0;
        setOffRoad(p.x + dx, p.y + dy, gap || broken ? T.STONY : T.WALL);
      }
    }
    setOffRoad(p.x, p.y, T.FLOOR, F.RUIN);
    return;
  }

  const t = get(p.x, p.y);
  const walkableHere = t !== T.VOID && isWalkable(t) && t !== T.SHALLOWS && t !== T.FORD;
  if (p.kind === 'dungeon') setOffRoad(p.x, p.y, T.STONY, F.DUNGEON);
  else setOffRoad(p.x, p.y, walkableHere ? t : T.GRASS, F.LANDMARK);
}

// ---------------------------------------------------------------------------
// Gates.

export interface Gates {
  /** Local index (0..1023) of this chunk's side of each gate: north, east, south, west. */
  n: number;
  e: number;
  s: number;
  w: number;
}

/** Picks a seam position walkable on both sides if there is one, nearest the seam's hashed position. */
function seamPosition(h: number, walkableBoth: (p: number) => boolean): number {
  const start = 1 + (h % (CHUNK - 2));
  for (let k = 0; k < CHUNK; k++) {
    for (const p of k === 0 ? [start] : [start + k, start - k]) {
      if (p >= 1 && p <= CHUNK - 2 && walkableBoth(p)) return p;
    }
  }
  return start;
}

function computeGates(seed: number, cx: number, cy: number, ext: Area): Gates {
  // ext covers the chunk plus a one-tile ring: ext index (i+1, j+1) is local (i, j).
  const at = (i: number, j: number): number => ext.terrain[(j + 1) * ext.w + (i + 1)];
  const L = CHUNK - 1;
  const n = seamPosition(hash4(seed, 2, cx, cy - 1), (p) => isWalkable(at(p, 0)) && isWalkable(at(p, -1)));
  const s = seamPosition(hash4(seed, 2, cx, cy), (p) => isWalkable(at(p, L)) && isWalkable(at(p, L + 1)));
  const w = seamPosition(hash4(seed, 1, cx - 1, cy), (p) => isWalkable(at(0, p)) && isWalkable(at(-1, p)));
  const e = seamPosition(hash4(seed, 1, cx, cy), (p) => isWalkable(at(L, p)) && isWalkable(at(L + 1, p)));
  return { n: n, e: e * CHUNK + L, s: L * CHUNK + s, w: w * CHUNK };
}

// ---------------------------------------------------------------------------
// Components, carving, proof.

/** Labels 4-connected components of walkable tiles. Returns labels (0 = unwalkable) and the count. */
export function components(terrain: Uint8Array, size = CHUNK): { labels: Int32Array; count: number } {
  const labels = new Int32Array(size * size);
  const stack = new Int32Array(size * size);
  let count = 0;
  for (let start = 0; start < size * size; start++) {
    if (labels[start] !== 0 || !isWalkable(terrain[start])) continue;
    count++;
    let top = 0;
    stack[top++] = start;
    labels[start] = count;
    while (top > 0) {
      const i = stack[--top];
      const x = i % size;
      const y = (i - x) / size;
      const nbrs = [x > 0 ? i - 1 : -1, x < size - 1 ? i + 1 : -1, y > 0 ? i - size : -1, y < size - 1 ? i + size : -1];
      for (const j of nbrs) {
        if (j >= 0 && labels[j] === 0 && isWalkable(terrain[j])) {
          labels[j] = count;
          stack[top++] = j;
        }
      }
    }
  }
  return { labels, count };
}

function carveCost(t: number): number {
  if (isWalkable(t)) return 0;
  if (t === T.WALL) return 4; // prefer not to knock holes in buildings
  return 1;
}

/**
 * Joins every component to the main one (the one holding the first anchor),
 * carving the cheapest path each time. Returns the number of tiles carved.
 */
export function connect(terrain: Uint8Array, anchors: number[]): number {
  let carved = 0;
  for (const a of anchors) {
    if (!isWalkable(terrain[a])) {
      terrain[a] = carvedTerrain(terrain[a]);
      carved++;
    }
  }
  for (let guard = 0; guard < 400; guard++) {
    const { labels, count } = components(terrain);
    if (count <= 1) return carved;
    const main = labels[anchors[0]];
    let other = 0;
    for (let i = 0; i < CHUNK_AREA; i++) {
      if (labels[i] !== 0 && labels[i] !== main) {
        other = labels[i];
        break;
      }
    }
    // Dijkstra from the stray component to the main one.
    const dist = new Float64Array(CHUNK_AREA).fill(Infinity);
    const prev = new Int32Array(CHUNK_AREA).fill(-1);
    const heap = new MinHeap();
    for (let i = 0; i < CHUNK_AREA; i++) {
      if (labels[i] === other) {
        dist[i] = 0;
        heap.push(i, 0);
      }
    }
    let reached = -1;
    while (heap.size > 0) {
      const [i, d] = heap.pop();
      if (d > dist[i]) continue;
      if (labels[i] === main) {
        reached = i;
        break;
      }
      const x = i % CHUNK;
      const y = (i - x) / CHUNK;
      const nbrs = [x > 0 ? i - 1 : -1, x < CHUNK - 1 ? i + 1 : -1, y > 0 ? i - CHUNK : -1, y < CHUNK - 1 ? i + CHUNK : -1];
      for (const j of nbrs) {
        if (j < 0) continue;
        const nd = d + carveCost(terrain[j]) + 0.001;
        if (nd < dist[j]) {
          dist[j] = nd;
          prev[j] = i;
          heap.push(j, nd);
        }
      }
    }
    if (reached < 0) return carved; // cannot happen on a grid; the proof will catch it
    for (let i = reached; i >= 0; i = prev[i]) {
      if (!isWalkable(terrain[i])) {
        terrain[i] = carvedTerrain(terrain[i]);
        carved++;
      }
    }
  }
  return carved;
}

export interface ProofResult {
  ok: boolean;
  reason?: string;
}

/** The invariant itself: one component holding every walkable tile, every gate and every entrance. */
export function proveChunk(terrain: Uint8Array, gates: Gates, entrances: number[]): ProofResult {
  const { labels, count } = components(terrain);
  for (const [name, g] of Object.entries(gates)) {
    if (!isWalkable(terrain[g])) return { ok: false, reason: `gate ${name} is not walkable` };
  }
  if (count !== 1) return { ok: false, reason: `${count} separate walkable areas` };
  for (const e of entrances) {
    if (labels[e] !== 1) return { ok: false, reason: `entrance at ${e} is not reachable` };
  }
  return { ok: true };
}

export interface GeneratedChunk extends ChunkData {
  gates: Gates;
  carved: number;
  /** Place ids whose entrance tile lies in this chunk. */
  places: string[];
}

export function generateChunk(seed: number, cx: number, cy: number, opts: { sites?: boolean } = {}): GeneratedChunk {
  const x0 = cx * CHUNK;
  const y0 = cy * CHUNK;
  const ext = rasterise(seed, x0 - 1, y0 - 1, CHUNK + 2, CHUNK + 2, opts);
  const terrain = new Uint8Array(CHUNK_AREA);
  const feature = new Uint8Array(CHUNK_AREA);
  const height = new Uint8Array(CHUNK_AREA);
  for (let j = 0; j < CHUNK; j++) {
    for (let i = 0; i < CHUNK; i++) {
      const src = (j + 1) * ext.w + (i + 1);
      terrain[j * CHUNK + i] = ext.terrain[src];
      feature[j * CHUNK + i] = ext.feature[src];
      height[j * CHUNK + i] = ext.height[src];
    }
  }
  const gates = computeGates(seed, cx, cy, ext);

  const entrances: number[] = [];
  const places: string[] = [];
  const rx = regionOfTile(x0 + CHUNK / 2);
  const ry = regionOfTile(y0 + CHUNK / 2);
  for (const p of opts.sites === false ? regionPlan(seed, rx, ry).places : regionPlaces(seed, rx, ry)) {
    if (p.x >= x0 && p.x < x0 + CHUNK && p.y >= y0 && p.y < y0 + CHUNK) {
      entrances.push((p.y - y0) * CHUNK + (p.x - x0));
      places.push(p.id);
    }
  }

  const carved = connect(terrain, [gates.n, gates.e, gates.s, gates.w, ...entrances]);
  const proof = proveChunk(terrain, gates, entrances);
  if (!proof.ok) throw new ChunkProofError(`chunk ${cx},${cy} (seed ${seed}) failed the connectivity proof: ${proof.reason}`);
  return { cx, cy, terrain, feature, height, gates, carved, places };
}

/**
 * Phase 3b: adds the sites whose entrance lies in chunk (cx, cy) to a chunk
 * stored before sites existed, in place, and proves it again. A site's
 * footprint is inside the chunk and clear of its edges, so the edge rows (and
 * the gates both neighbours chose from them) are untouched: if the chunk is
 * one connected area again afterwards, the world-wide proof still holds.
 * Returns the site ids stamped, or null when the patched chunk fails the proof
 * (then the arrays are left as they were and the sites are not added).
 */
export function patchSites(
  seed: number,
  cx: number,
  cy: number,
  terrain: Uint8Array,
  feature: Uint8Array,
  /** Tiles a site's walls and rocks must not cover (graves, dropped things, where adventurers stand): such a site is left out. */
  avoid: (x: number, y: number) => boolean = () => false,
): { ids: string[]; carved: number; skipped: string[] } | null {
  const x0 = cx * CHUNK;
  const y0 = cy * CHUNK;
  const inside = (x: number, y: number): boolean => x >= x0 && y >= y0 && x < x0 + CHUNK && y < y0 + CHUNK;
  const all = regionSites(seed, regionOfTile(x0 + CHUNK / 2), regionOfTile(y0 + CHUNK / 2)).filter((p) => p.x >= x0 && p.x < x0 + CHUNK && p.y >= y0 && p.y < y0 + CHUNK);
  // A dry run of each site: which tiles would it make solid?
  const skipped: string[] = [];
  const sites = all.filter((p) => {
    let blocked = false;
    const probe = (x: number, y: number, tt: number): void => {
      if (inside(x, y) && !isWalkable(tt) && avoid(x, y)) blocked = true;
    };
    stampSite(seed, p, probe, (x, y) => (inside(x, y) ? terrain[(y - y0) * CHUNK + (x - x0)] : T.VOID));
    if (blocked) skipped.push(p.id);
    return !blocked;
  });
  if (sites.length === 0) return { ids: [], carved: 0, skipped };
  const t = terrain.slice();
  const f = feature.slice();
  const set = (x: number, y: number, tt: number, ff?: number): void => {
    if (!inside(x, y)) return;
    t[(y - y0) * CHUNK + (x - x0)] = tt;
    if (ff !== undefined) f[(y - y0) * CHUNK + (x - x0)] = ff;
  };
  const get = (x: number, y: number): number => (inside(x, y) ? t[(y - y0) * CHUNK + (x - x0)] : T.VOID);
  for (const p of sites) stampSite(seed, p, set, get);
  const entrances = sites.map((p) => (p.y - y0) * CHUNK + (p.x - x0));
  // Join everything to the largest walkable area (the one the edges were in).
  const { labels, count } = components(t);
  const sizes = new Map<number, number>();
  for (let i = 0; i < CHUNK_AREA; i++) if (labels[i]) sizes.set(labels[i], (sizes.get(labels[i]) ?? 0) + 1);
  let main = -1;
  let best = -1;
  for (let i = 0; i < CHUNK_AREA; i++) {
    const n = labels[i] ? (sizes.get(labels[i]) as number) : 0;
    if (n > best) {
      best = n;
      main = i;
    }
  }
  if (main < 0 || count === 0) return null;
  // Edge tiles that were walkable before must stay walkable (they can only gain).
  for (let i = 0; i < CHUNK; i++) {
    for (const k of [i, (CHUNK - 1) * CHUNK + i, i * CHUNK, i * CHUNK + CHUNK - 1]) if (isWalkable(terrain[k]) && !isWalkable(t[k])) return null;
  }
  const carved = connect(t, [main, ...entrances]);
  const after = components(t);
  if (after.count !== 1) return null;
  for (const e of entrances) if (after.labels[e] !== 1) return null;
  terrain.set(t);
  feature.set(f);
  return { ids: sites.map((p) => p.id), carved, skipped };
}
