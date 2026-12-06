// Dice from a seedable generator. Every roll in the game goes through an Rng
// made here, so a fight (or a test) replays exactly from its seed. The whole
// generator state is one 32-bit number, so a fight can store it after every
// action and carry on from the same point after a restart.

export interface Rng {
  /** A float in [0, 1). */
  next(): number;
  /** The current state; makeRng(rng.state()) carries on the same sequence. */
  state(): number;
}

/** mulberry32: small, fast and good enough for dice. */
export function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  return {
    next(): number {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    state(): number {
      return s;
    },
  };
}

/** One die: 1..sides. */
export function roll(rng: Rng, sides: number): number {
  return 1 + Math.floor(rng.next() * sides);
}

export function rollMany(rng: Rng, count: number, sides: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(roll(rng, sides));
  return out;
}

/** An integer in [lo, hi]. */
export function between(rng: Rng, lo: number, hi: number): number {
  return lo + Math.floor(rng.next() * (hi - lo + 1));
}

export function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[Math.floor(rng.next() * list.length)];
}

export type RollMode = 'normal' | 'advantage' | 'disadvantage';

/** Advantage and disadvantage cancel out, however many of each there are. */
export function modeFrom(advantage: number, disadvantage: number): RollMode {
  if (advantage > 0 && disadvantage === 0) return 'advantage';
  if (disadvantage > 0 && advantage === 0) return 'disadvantage';
  return 'normal';
}

export interface D20 {
  rolls: number[];
  kept: number;
  mode: RollMode;
}

/** d20, or 2d20 keeping the better (advantage) or worse (disadvantage). */
export function d20(rng: Rng, mode: RollMode = 'normal'): D20 {
  if (mode === 'normal') {
    const r = roll(rng, 20);
    return { rolls: [r], kept: r, mode };
  }
  const a = roll(rng, 20);
  const b = roll(rng, 20);
  return { rolls: [a, b], kept: mode === 'advantage' ? Math.max(a, b) : Math.min(a, b), mode };
}

/** A dice expression: count dice of `sides`, plus a flat bonus. */
export interface Dice {
  n: number;
  d: number;
}

export function diceText(dice: readonly Dice[], flat: number): string {
  const parts = dice.filter((x) => x.n > 0).map((x) => `${x.n}d${x.d}`);
  if (flat > 0) parts.push(String(flat));
  if (flat < 0) return `${parts.join(' + ') || '0'} - ${-flat}`;
  return parts.join(' + ') || '0';
}

/** Rolls every die (twice the dice on a critical) and adds the flat bonus. */
export function rollDamage(rng: Rng, dice: readonly Dice[], flat: number, critical: boolean): { rolls: number[]; total: number } {
  const rolls: number[] = [];
  for (const x of dice) {
    const count = critical ? x.n * 2 : x.n;
    rolls.push(...rollMany(rng, count, x.d));
  }
  const total = rolls.reduce((a, b) => a + b, 0) + flat;
  return { rolls, total: Math.max(1, total) };
}
