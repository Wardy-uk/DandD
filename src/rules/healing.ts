// Healing outside the dice of a fight: resting (with meditation or prayer)
// and potions. Pure: the caller rolls the Spirit check with its own Rng.
import { effectiveStats, talentEffects } from './character.ts';
import type { Rng } from './dice.ts';
import { d20, rollDamage } from './dice.ts';
import { MEDITATE_MULT, PALADIN_PRAY_MULT, PRAY_MULT, REST_CHECK_DC, REST_MAX_MS, REST_MS_PER_HP, POTION_TIERS } from './tuning.ts';
import type { Character, Rarity } from './types.ts';

export type RestMode = 'plain' | 'meditate' | 'pray';

export interface RestPlan {
  /** Hit points healed per second. */
  rate: number;
  /** How long until full HP, in milliseconds. */
  ms: number;
  /** The speed-up applied (1 for a plain rest). */
  mult: number;
}

/** Only Mystics and Paladins pray; anyone can meditate or simply rest. */
export function canRestMode(c: Pick<Character, 'calling'>, mode: RestMode): boolean {
  return mode !== 'pray' || c.calling === 'mystic' || c.calling === 'paladin';
}

/** The speed-up a passed Spirit check gives: meditate x1.5, a Paladin's prayer x1.75, a Mystic's x2 plus talents. */
export function restMultiplier(c: Pick<Character, 'calling' | 'talents'>, mode: RestMode, passed: boolean): number {
  if (mode === 'plain' || !passed) return 1;
  if (mode === 'meditate') return MEDITATE_MULT;
  let m = c.calling === 'paladin' ? PALADIN_PRAY_MULT : PRAY_MULT;
  for (const e of talentEffects(c)) if (e.k === 'prayer') m += e.n;
  return m;
}

/**
 * How fast a rest heals. Time grows with missing HP (REST_MS_PER_HP each) up
 * to REST_MAX_MS, then a passed meditation or prayer divides it.
 * Full HP means nothing to heal: zero time.
 */
export function restPlan(missingHp: number, c: Pick<Character, 'calling' | 'talents'>, mode: RestMode, passed: boolean): RestPlan {
  const mult = restMultiplier(c, mode, passed);
  if (missingHp <= 0) return { rate: 0, ms: 0, mult };
  const base = Math.min(REST_MAX_MS, missingHp * REST_MS_PER_HP);
  const ms = Math.round(base / mult);
  return { rate: missingHp / (ms / 1000), ms, mult };
}

/** HP healed after `elapsedMs` of a rest (whole points, never more than was missing). */
export function healedSoFar(plan: RestPlan, missingHp: number, elapsedMs: number): number {
  if (plan.ms <= 0) return 0;
  if (elapsedMs >= plan.ms) return missingHp;
  return Math.min(missingHp, Math.floor((plan.rate * Math.max(0, elapsedMs)) / 1000));
}

/** The Spirit check to meditate or pray: d20 + Spirit against 12. */
export function restCheck(rng: Rng, c: Character): { rolls: number[]; total: number; dc: number; passed: boolean } {
  const r = d20(rng, 'normal');
  const total = r.kept + effectiveStats(c).spirit;
  return { rolls: r.rolls, total, dc: REST_CHECK_DC, passed: total >= REST_CHECK_DC };
}

export function potionTier(rarity: Rarity): { name: string; n: number; d: number; flat: number } {
  return POTION_TIERS[rarity];
}

/** A potion's healing roll, scaled by its rarity. */
export function potionHeal(rng: Rng, rarity: Rarity): { rolls: number[]; total: number; label: string } {
  const t = potionTier(rarity);
  const r = rollDamage(rng, [{ n: t.n, d: t.d }], t.flat, false);
  return { rolls: r.rolls, total: r.total, label: `${t.n}d${t.d} + ${t.flat}` };
}
