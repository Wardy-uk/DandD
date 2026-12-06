// Test helpers for the world modules. Not a test file itself.
import { generateChunk } from './generate.ts';
import type { GeneratedChunk } from './generate.ts';
import { CHUNK, GEN_RING, T, chunkKey, chunkOf, localOf } from './tiles.ts';

/** Property-test sizes: moderate by default, QUEST_PROPERTY_RUNS for the long run. */
export function propertyRuns(fallback: number): number {
  const raw = process.env.QUEST_PROPERTY_RUNS;
  if (raw && /^[0-9]+$/.test(raw)) return Number(raw);
  return fallback;
}

/** An in-memory lazily generated world, like the server's but without a DB. */
export class MemoryWorld {
  seed: number;
  chunks = new Map<string, GeneratedChunk>();

  constructor(seed: number) {
    this.seed = seed;
  }

  ensure(cx: number, cy: number): GeneratedChunk {
    const k = chunkKey(cx, cy);
    let c = this.chunks.get(k);
    if (!c) {
      c = generateChunk(this.seed, cx, cy);
      this.chunks.set(k, c);
    }
    return c;
  }

  /** Generate the ring around tile (x, y), as the server does when an adventurer stands there. */
  ensureRing(x: number, y: number): void {
    const cx = chunkOf(x);
    const cy = chunkOf(y);
    for (let dy = -GEN_RING; dy <= GEN_RING; dy++) for (let dx = -GEN_RING; dx <= GEN_RING; dx++) this.ensure(cx + dx, cy + dy);
  }

  terrainAt = (x: number, y: number): number => {
    const c = this.chunks.get(chunkKey(chunkOf(x), chunkOf(y)));
    return c ? c.terrain[localOf(y) * CHUNK + localOf(x)] : T.VOID;
  };
}

/** Stitches a block of chunks into one grid (row-major, size w*32 by h*32). */
export function stitch(chunks: GeneratedChunk[][]): { terrain: Uint8Array; size: number } {
  const n = chunks.length;
  const size = n * CHUNK;
  const terrain = new Uint8Array(size * size);
  for (let by = 0; by < n; by++) {
    for (let bx = 0; bx < n; bx++) {
      const c = chunks[by][bx];
      for (let j = 0; j < CHUNK; j++) {
        terrain.set(c.terrain.subarray(j * CHUNK, j * CHUNK + CHUNK), (by * CHUNK + j) * size + bx * CHUNK);
      }
    }
  }
  return { terrain, size };
}
