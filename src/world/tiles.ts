// Shared by the server and the client: tile ids, walkability and coordinates.
// Pure: no DB, no DOM.

/** Tiles per chunk side. A chunk is CHUNK x CHUNK tiles. */
export const CHUNK = 32;
export const CHUNK_AREA = CHUNK * CHUNK;
/** Chunks per region side. Region rx covers chunks [rx*8-4, rx*8+4), so region (0,0) is centred on tile (0,0). */
export const REGION_CHUNKS = 8;
export const REGION_TILES = CHUNK * REGION_CHUNKS;
/** Chunks are generated within this Chebyshev distance (in chunks) of any adventurer. */
export const GEN_RING = 2;
/** Tiles within this radius of an adventurer become explored. */
export const VISION = 8;

// Terrain ids (one byte per tile). 0 means "not generated" and is never stored.
export const T = {
  VOID: 0,
  GRASS: 1,
  FOREST: 2,
  WATER: 3,
  RIVER: 4,
  SHALLOWS: 5,
  FORD: 6,
  SAND: 7,
  ROCK: 8,
  STONY: 9,
  ROAD: 10,
  BRIDGE: 11,
  FLOOR: 12,
  WALL: 13,
  MARSH: 14,
  PASS: 15,
} as const;
export type Terrain = (typeof T)[keyof typeof T];
export const TERRAIN_COUNT = 16;

/** Plain words for ground: the DM's scene, the templated look and the side panel all use these. */
export const TERRAIN_WORDS: Record<number, string> = { [T.FLOOR]: 'paving and floors', [T.WALL]: 'building walls', [T.GRASS]: 'open grass', [T.FOREST]: 'woodland', [T.WATER]: 'deep water', [T.SHALLOWS]: 'shallows', [T.FORD]: 'a ford', [T.SAND]: 'sand', [T.ROCK]: 'bare rock', [T.STONY]: 'stony ground', [T.MARSH]: 'marsh', [T.RIVER]: 'a river', [T.ROAD]: 'a road', [T.BRIDGE]: 'a bridge', [T.PASS]: 'a mountain pass' };

export const TERRAIN_NAMES: readonly string[] = [
  'void', 'grass', 'forest', 'water', 'river', 'shallows', 'ford', 'sand',
  'rock', 'stony', 'road', 'bridge', 'floor', 'wall', 'marsh', 'pass',
];

// Feature ids (one byte per tile). Features never change walkability.
export const F = {
  NONE: 0,
  SETTLEMENT: 1,
  DUNGEON: 2,
  RUIN: 3,
  LANDMARK: 4,
  DOOR: 5,
  // Phase 3b: the smaller places (sites). One feature per kind, on the entrance tile.
  HAMLET: 6,
  FARM: 7,
  MILL: 8,
  CAMP: 9,
  SHRINE: 10,
  TOWER: 11,
  CAVE: 12,
  WRECK: 13,
  GALLOWS: 14,
  STONES: 15,
} as const;
export type Feature = (typeof F)[keyof typeof F];

const WALKABLE = new Uint8Array(TERRAIN_COUNT);
for (const t of [T.GRASS, T.FOREST, T.SHALLOWS, T.FORD, T.SAND, T.STONY, T.ROAD, T.BRIDGE, T.FLOOR, T.MARSH, T.PASS]) {
  WALKABLE[t] = 1;
}

export function isWalkable(t: number): boolean {
  return WALKABLE[t] === 1;
}

/** Path cost of entering a tile (orthogonal step). Roads are cheapest so routes follow them. */
export const STEP_COST: readonly number[] = (() => {
  const c = new Array<number>(TERRAIN_COUNT).fill(Infinity);
  c[T.GRASS] = 1;
  c[T.FOREST] = 1.5;
  c[T.SHALLOWS] = 2;
  c[T.FORD] = 2;
  c[T.SAND] = 1.1;
  c[T.STONY] = 1.4;
  c[T.ROAD] = 0.5;
  c[T.BRIDGE] = 0.5;
  c[T.FLOOR] = 0.8;
  c[T.MARSH] = 1.8;
  c[T.PASS] = 1.5;
  return c;
})();
export const MIN_STEP_COST = 0.5;

/** What carving turns an unwalkable tile into. */
export function carvedTerrain(t: number): number {
  if (t === T.WATER || t === T.RIVER) return T.FORD;
  if (t === T.WALL) return T.FLOOR;
  return T.PASS; // rock, and anything else unwalkable
}

export function isWaterish(t: number): boolean {
  return t === T.WATER || t === T.RIVER || t === T.SHALLOWS || t === T.FORD;
}

// ---------------------------------------------------------------------------
// Coordinates. Tile (x, y): x grows east, y grows south.

export function chunkOf(v: number): number {
  return Math.floor(v / CHUNK);
}

export function localOf(v: number): number {
  return v - Math.floor(v / CHUNK) * CHUNK;
}

export function regionOfChunk(c: number): number {
  return Math.floor((c + REGION_CHUNKS / 2) / REGION_CHUNKS);
}

export function regionOfTile(v: number): number {
  return Math.floor((v + REGION_TILES / 2) / REGION_TILES);
}

/** First tile (west or north edge) of region r on one axis. */
export function regionStart(r: number): number {
  return r * REGION_TILES - REGION_TILES / 2;
}

const KEY_OFFSET = 2 ** 24;
const KEY_MUL = 2 ** 25;

/** One safe integer per (x, y) for |x|, |y| < 2^24. */
export function tileKey(x: number, y: number): number {
  return (x + KEY_OFFSET) * KEY_MUL + (y + KEY_OFFSET);
}

export function keyX(k: number): number {
  return Math.floor(k / KEY_MUL) - KEY_OFFSET;
}

export function keyY(k: number): number {
  return (k % KEY_MUL) - KEY_OFFSET;
}

export function chunkKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

export interface ChunkData {
  cx: number;
  cy: number;
  terrain: Uint8Array;
  feature: Uint8Array;
  height: Uint8Array;
}

// ---------------------------------------------------------------------------
// Explored bitmasks: one bit per tile, 128 bytes per chunk.

export const BITMASK_BYTES = CHUNK_AREA / 8;

export function getBit(bits: Uint8Array, i: number): boolean {
  return (bits[i >> 3] & (1 << (i & 7))) !== 0;
}

/** Sets the bit; returns true if it was newly set. */
export function setBit(bits: Uint8Array, i: number): boolean {
  const mask = 1 << (i & 7);
  if (bits[i >> 3] & mask) return false;
  bits[i >> 3] |= mask;
  return true;
}

/** Tile offsets within the vision radius, nearest first. */
export const VISION_OFFSETS: ReadonlyArray<readonly [number, number]> = (() => {
  const out: Array<[number, number]> = [];
  for (let dy = -VISION; dy <= VISION; dy++) {
    for (let dx = -VISION; dx <= VISION; dx++) {
      if (dx * dx + dy * dy <= VISION * VISION + VISION) out.push([dx, dy]);
    }
  }
  out.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]));
  return out;
})();
