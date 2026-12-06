// Phase 3b: happenings on the road. Small events placed near an adventurer's
// route: an overturned cart, a body in a ditch, a fight you can join, someone
// running from something, a stranded merchant. Reaching one opens a scene
// (the DM narrates it, or a template does); what can happen is fixed here:
// checks with the house difficulties, fights through the fight engine, and
// small capped rewards from these tables. The AI never decides an outcome.
// Pure: the caller supplies the dice.
import type { Rng } from './dice.ts';
import { pick } from './dice.ts';
import { lootItem } from './items.ts';
import type { ItemSpec } from './items.ts';
import type { FoeSpec } from './monsters.ts';
import { rollCheck } from './talk.ts';
import type { CheckResult, Difficulty } from './talk.ts';
import { HAPPENING_GOLD_BASE, HAPPENING_GOLD_MAX, HAPPENING_GOLD_PER_DANGER, HAPPENING_GRACE, HAPPENING_PER_TILE_OFFROAD, HAPPENING_PER_TILE_ROAD, HAPPENING_XP_BASE, HAPPENING_XP_PER_DANGER } from './tuning.ts';
import type { Character, Skill, Stat } from './types.ts';

export type HappeningKind = 'cart' | 'body' | 'ambush' | 'fleeing' | 'stranded';
export const HAPPENING_KINDS: readonly HappeningKind[] = ['cart', 'body', 'ambush', 'fleeing', 'stranded'];

export type OptionId = 'help' | 'search' | 'bury' | 'join' | 'protect' | 'hide' | 'mend' | 'leave';

export interface HappeningOption {
  id: OptionId;
  label: string;
  check: { stat: Stat; skill: Skill | null; difficulty: Difficulty } | null;
  /** 'always': choosing it starts the fight; 'fail': a failed check does; 'fumble': a natural 1 does. */
  fight: 'always' | 'fail' | 'fumble' | null;
  /** What a success pays, from the tables here (gold and XP scale with danger, capped). */
  reward: { gold: boolean; xp: boolean; itemChance: number };
  /** Words the fallback parser maps to this option. */
  words: readonly string[];
}

/** The facts the engine owns: shown to the DM as they are, never invented by it. */
export interface HappeningFacts {
  kind: HappeningKind;
  title: string;
  /** Who is there (a template name), or null for nobody living. */
  who: string | null;
  whoIs: string | null;
  danger: number;
  /** The fight this may start, already rolled (empty: none). */
  foes: FoeSpec[];
  foeLabel: string | null;
  options: HappeningOption[];
}

const O = {
  leave: { id: 'leave', label: 'Leave it be', check: null, fight: null, reward: { gold: false, xp: false, itemChance: 0 }, words: ['leave', 'ignore', 'walk on', 'walk away', 'move on', 'not my problem'] },
} as const satisfies Record<string, HappeningOption>;

function options(kind: HappeningKind): HappeningOption[] {
  switch (kind) {
    case 'cart':
      return [
        { id: 'help', label: 'Help right the cart (Might, Athletics)', check: { stat: 'might', skill: 'athletics', difficulty: 'normal' }, fight: null, reward: { gold: true, xp: true, itemChance: 0 }, words: ['help', 'lift', 'right the cart', 'push', 'heave'] },
        { id: 'search', label: 'Pick through the spilt load (Wits, Notice)', check: { stat: 'wits', skill: 'notice', difficulty: 'easy' }, fight: null, reward: { gold: true, xp: false, itemChance: 0.25 }, words: ['search', 'look through', 'loot', 'take', 'rummage'] },
        O.leave,
      ];
    case 'body':
      return [
        { id: 'search', label: 'Search the body (Wits, Notice)', check: { stat: 'wits', skill: 'notice', difficulty: 'normal' }, fight: 'fumble', reward: { gold: true, xp: false, itemChance: 0.35 }, words: ['search', 'loot', 'check the body', 'pockets', 'rob'] },
        { id: 'bury', label: 'Bury them and say the words (Spirit)', check: { stat: 'spirit', skill: null, difficulty: 'easy' }, fight: null, reward: { gold: false, xp: true, itemChance: 0 }, words: ['bury', 'pray', 'grave', 'rites', 'words'] },
        O.leave,
      ];
    case 'ambush':
      return [
        { id: 'join', label: 'Join the fight', check: null, fight: 'always', reward: { gold: true, xp: false, itemChance: 0 }, words: ['join', 'fight', 'help', 'attack', 'charge', 'save'] },
        O.leave,
      ];
    case 'fleeing':
      return [
        { id: 'hide', label: 'Hide them before the hunters come (Agility, Stealth)', check: { stat: 'agility', skill: 'stealth', difficulty: 'normal' }, fight: 'fail', reward: { gold: true, xp: true, itemChance: 0 }, words: ['hide', 'conceal', 'cover', 'duck'] },
        { id: 'protect', label: 'Stand and face what is coming', check: null, fight: 'always', reward: { gold: true, xp: false, itemChance: 0 }, words: ['protect', 'fight', 'stand', 'defend', 'face'] },
        O.leave,
      ];
    case 'stranded':
      return [
        { id: 'mend', label: 'Mend the axle (Wits, Craft)', check: { stat: 'wits', skill: 'craft', difficulty: 'normal' }, fight: null, reward: { gold: true, xp: true, itemChance: 0.2 }, words: ['mend', 'fix', 'repair', 'help', 'axle'] },
        O.leave,
      ];
  }
}

const TITLES: Record<HappeningKind, readonly string[]> = {
  cart: ['An overturned cart', 'A cart in the ditch'],
  body: ['A body in the ditch', 'Someone face down by the road'],
  ambush: ['A fight on the road', 'Travellers set upon'],
  fleeing: ['Someone running', 'A desperate runner'],
  stranded: ['A stranded merchant', 'A broken axle'],
};
const WHO: Record<HappeningKind, string | null> = { cart: 'a carter', body: null, ambush: 'travellers', fleeing: 'a frightened local', stranded: 'a merchant' };

/** The chance of a happening for one tile walked: on roads, and much less off them; none within the grace. */
export function happeningChance(o: { onRoad: boolean; stepsSinceLast: number }): number {
  if (o.stepsSinceLast < HAPPENING_GRACE) return 0;
  return o.onRoad ? HAPPENING_PER_TILE_ROAD : HAPPENING_PER_TILE_OFFROAD;
}

/**
 * A happening, rolled: who is there, what may be gained and what fight may
 * start. `foesFor` builds a fight group (the server passes the roamers' table).
 */
export function makeHappening(rng: Rng, danger: number, who: string, foesFor: (kind: 'hunters' | 'dead') => { foes: FoeSpec[]; label: string }): HappeningFacts {
  const kind = pick(rng, HAPPENING_KINDS);
  const fight = kind === 'ambush' || kind === 'fleeing' ? foesFor('hunters') : kind === 'body' ? foesFor('dead') : null;
  return {
    kind,
    title: pick(rng, TITLES[kind]),
    who: WHO[kind] ? who : null,
    whoIs: WHO[kind],
    danger,
    foes: fight?.foes ?? [],
    foeLabel: fight?.label ?? null,
    options: options(kind),
  };
}

export function happeningGold(rng: Rng, danger: number): number {
  return Math.min(HAPPENING_GOLD_MAX, HAPPENING_GOLD_BASE + HAPPENING_GOLD_PER_DANGER * danger + Math.floor(rng.next() * 6));
}

export function happeningXp(danger: number): number {
  return HAPPENING_XP_BASE + HAPPENING_XP_PER_DANGER * danger;
}

export interface Outcome {
  option: OptionId;
  check: CheckResult | null;
  passed: boolean;
  /** Start the happening's fight now. */
  fight: boolean;
  /** Paid now (a fight's reward is paid when it is won: `fightGold`). */
  gold: number;
  xp: number;
  item: ItemSpec | null;
  fightGold: number;
  text: string;
}

/** Resolves a chosen option: the check (if any), the fight (if any), the capped reward. */
export function resolveOption(rng: Rng, f: HappeningFacts, id: OptionId, c: Character, name: string): Outcome | null {
  const opt = f.options.find((o) => o.id === id);
  if (!opt) return null;
  const out: Outcome = { option: id, check: null, passed: true, fight: false, gold: 0, xp: 0, item: null, fightGold: 0, text: '' };
  if (id === 'leave') {
    out.text = `${name} leaves it be.`;
    return out;
  }
  if (opt.check) {
    out.check = rollCheck(rng, c, opt.check.stat, opt.check.skill, opt.check.difficulty);
    out.passed = out.check.passed;
  }
  const fumble = out.check !== null && out.check.kept === 1;
  out.fight = f.foes.length > 0 && (opt.fight === 'always' || (opt.fight === 'fail' && !out.passed) || (opt.fight === 'fumble' && fumble));
  if (out.fight) {
    out.fightGold = opt.reward.gold ? happeningGold(rng, f.danger) : 0;
    out.text = opt.fight === 'always' ? `${name} goes in.` : `It goes wrong: ${f.foeLabel ?? 'trouble'} ${f.kind === 'body' ? 'stirs' : 'arrives'}.`;
    return out;
  }
  if (!out.passed) {
    out.text = `${name} tries, and it comes to nothing.`;
    return out;
  }
  if (opt.reward.gold) out.gold = happeningGold(rng, f.danger);
  if (opt.reward.xp) out.xp = happeningXp(f.danger);
  if (opt.reward.itemChance > 0 && rng.next() < opt.reward.itemChance) out.item = lootItem(rng, f.danger);
  const got = [out.gold ? `${out.gold} gold` : '', out.xp ? `${out.xp} XP` : '', out.item ? out.item.name : ''].filter(Boolean).join(', ');
  out.text = `${name} manages it${got ? `: ${got}` : ''}.`;
  return out;
}

/** The option a typed line means while a happening is open, or null. */
export function matchOption(text: string, f: HappeningFacts): OptionId | null {
  const t = text.toLowerCase();
  for (const o of f.options) if (o.words.some((w) => new RegExp(`\\b${w}\\b`).test(t))) return o.id;
  return null;
}

/** The template scene: what is there, and what can be done (the buttons say the same). */
export function happeningTemplate(f: HappeningFacts): string {
  const lines: Record<HappeningKind, string> = {
    cart: `A cart lies on its side in the ditch, its load spilt across the road. ${f.who ?? 'The carter'} is trying to heave it up alone, swearing.`,
    body: `Someone lies face down in the ditch, cold and stiff. Whatever happened here happened a while ago.`,
    ambush: `Shouting ahead: ${f.who ?? 'travellers'} are fighting off ${f.foeLabel ?? 'attackers'}, and losing.`,
    fleeing: `${f.who ?? 'Someone'} comes running down the road, white-faced, gasping that ${f.foeLabel ?? 'something'} is right behind them.`,
    stranded: `${f.who ?? 'A merchant'} sits beside a wagon with a snapped axle, the mule cropping the verge. They look up hopefully.`,
  };
  return `${lines[f.kind]} (${f.options.map((o) => o.label).join('; ')}.)`;
}
