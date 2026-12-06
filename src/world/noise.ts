// Deterministic hashing and 2D gradient noise. Pure integer hashing (no
// Math.random), so the same seed gives the same world on every machine.

/** 32-bit hash of up to four integers. */
export function hash4(a: number, b: number, c: number, d: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13) ^ Math.imul(b, 0xc2b2ae35), 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15) ^ Math.imul(c, 0x165667b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13) ^ Math.imul(d, 0xd3a2646c), 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Hash to [0, 1). */
export function rand4(a: number, b: number, c: number, d: number): number {
  return hash4(a, b, c, d) / 4294967296;
}

/** A small deterministic PRNG for planning (mulberry32). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 8 gradient directions, unit length.
const GX = [1, -1, 0, 0, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2];
const GY = [0, 0, 1, -1, Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, -Math.SQRT1_2];

function grad(seed: number, salt: number, ix: number, iy: number, dx: number, dy: number): number {
  const g = hash4(seed, salt, ix, iy) & 7;
  return GX[g] * dx + GY[g] * dy;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Gradient (Perlin-style) noise, roughly in [-0.7, 0.7]. */
export function perlin(seed: number, salt: number, x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const n00 = grad(seed, salt, ix, iy, fx, fy);
  const n10 = grad(seed, salt, ix + 1, iy, fx - 1, fy);
  const n01 = grad(seed, salt, ix, iy + 1, fx, fy - 1);
  const n11 = grad(seed, salt, ix + 1, iy + 1, fx - 1, fy - 1);
  const u = fade(fx);
  const v = fade(fy);
  const a = n00 + u * (n10 - n00);
  const b = n01 + u * (n11 - n01);
  return a + v * (b - a);
}

/** Fractal noise normalised to roughly [-1, 1]. */
export function fbm(seed: number, salt: number, x: number, y: number, octaves: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * perlin(seed, salt + o * 101, x * f, y * f);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return (sum / norm) * 1.6;
}
