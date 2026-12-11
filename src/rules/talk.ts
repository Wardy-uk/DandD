// Talk with real effects: checks the DM can ask for, and the bounded outcomes
// it can propose. Pure: the caller supplies the dice. The AI never rolls and
// never sets HP, gold or items; the engine decides what each effect does.
import { checkBonus, effectiveStats } from './character.ts';
import type { Rng } from './dice.ts';
import { d20 } from './dice.ts';
import { DIFFICULTY, TALK_REWARD_BASE, TALK_REWARD_MAX, TALK_REWARD_PER_LEVEL } from './tuning.ts';
import { SKILLS, STATS } from './types.ts';
import type { Character, Skill, Stat } from './types.ts';

export type Difficulty = keyof typeof DIFFICULTY;
export const DIFFICULTIES = Object.keys(DIFFICULTY) as Difficulty[];

export interface CheckResult {
  stat: Stat;
  skill: Skill | null;
  difficulty: Difficulty;
  dc: number;
  rolls: number[];
  kept: number;
  bonus: number;
  total: number;
  passed: boolean;
}

export function isStat(v: unknown): v is Stat {
  return typeof v === 'string' && (STATS as readonly string[]).includes(v);
}

export function isSkill(v: unknown): v is Skill {
  return typeof v === 'string' && (SKILLS as readonly string[]).includes(v);
}

export function isDifficulty(v: unknown): v is Difficulty {
  return typeof v === 'string' && (DIFFICULTIES as readonly string[]).includes(v);
}

/** d20 + stat (+ skill if given: +2 trained, talents, items) against a fixed difficulty. */
export function rollCheck(rng: Rng, c: Character, stat: Stat, skill: Skill | null, difficulty: Difficulty): CheckResult {
  const r = d20(rng, 'normal');
  const bonus = skill ? checkBonus(c, skill, stat) : effectiveStats(c)[stat];
  const total = r.kept + bonus;
  const dc = DIFFICULTY[difficulty];
  return { stat, skill, difficulty, dc, rolls: r.rolls, kept: r.kept, bonus, total, passed: total >= dc };
}

/**
 * Phase 4a adds standing: one step with the faction that holds an NPC's place, after a passed check, once a day.
 * 11 Dec 2026 adds turn_in_job: a taken job handed to someone present where it is paid (the same checks and payout as the board).
 */
export type TalkKind = 'discount' | 'scare_off' | 'reveal_lead' | 'give_job' | 'reward' | 'standing' | 'turn_in_job';
export const TALK_KINDS: readonly TalkKind[] = ['discount', 'scare_off', 'reveal_lead', 'give_job', 'reward', 'standing', 'turn_in_job'];

/**
 * Which outcomes need a passed check earlier in the same DM turn, and how hard
 * that check must have been at least. Information and work are freely given;
 * money, prices and safety have to be earned. Each passed check pays for one
 * outcome only.
 */
export const TALK_RULES: Record<TalkKind, { check: boolean; minDc: number; needsNpc: boolean }> = {
  discount: { check: true, minDc: DIFFICULTY.normal, needsNpc: true },
  scare_off: { check: true, minDc: DIFFICULTY.normal, needsNpc: false },
  reveal_lead: { check: false, minDc: 0, needsNpc: true },
  give_job: { check: false, minDc: 0, needsNpc: true },
  reward: { check: true, minDc: DIFFICULTY.normal, needsNpc: true },
  standing: { check: true, minDc: DIFFICULTY.normal, needsNpc: true },
  // Finished work is paid, not haggled for: no check, but the engine's turn-in checks decide.
  turn_in_job: { check: false, minDc: 0, needsNpc: true },
};

/** A small reward in gold, scaled by level and capped. */
export function talkReward(level: number): number {
  return Math.min(TALK_REWARD_MAX, TALK_REWARD_BASE + TALK_REWARD_PER_LEVEL * Math.max(1, Math.floor(level)));
}

/** A discount earned by a check: 10% for Normal, 15% Hard, 20% Heroic (never above the cap). */
export function talkDiscount(dc: number, cap: number): number {
  const pct = dc >= DIFFICULTY.heroic ? 20 : dc >= DIFFICULTY.hard ? 15 : 10;
  return Math.min(cap, pct);
}

export function checkText(name: string, r: CheckResult): string {
  const what = r.skill ? `${cap(r.skill)} (${cap(r.stat)})` : cap(r.stat);
  return `${name} rolls ${what}: ${r.kept} + ${r.bonus} = ${r.total} against ${cap(r.difficulty)} ${r.dc}, ${r.passed ? 'success' : 'failure'}.`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Phase 4a (a gap from 3a live): the DM asked for an Easy check on a haggle,
 * then narrated rules-talk about it being "too easy to count". Haggling,
 * bluffing and other persuasion are Normal (12) or harder: the engine refuses
 * an Easy check for them, so a discount or a bluff can never rest on one.
 */
const HAGGLE_OR_BLUFF = /(haggl|barter|bargain|discount|cheaper|lower (the|your|his|her|their) price|knock .* off|bluff|\blie\b|\blies\b|lying|deceiv|deceit|\btrick|intimidat|threaten|\bscare|frighten|\bbribe|persuad|convinc|sweet[- ]talk|flatter|talk (him|her|them) (down|into|out of))/i;

export function tooEasyForTalk(skill: Skill | null, reason: string, difficulty: Difficulty): boolean {
  if (difficulty !== 'easy') return false;
  return skill === 'persuade' || HAGGLE_OR_BLUFF.test(reason);
}
