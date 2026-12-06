// Characters: creation, derived numbers (HP, Guard, attacks, checks), levels.
// Pure: no DB, no clock, no randomness.
import type { Dice } from './dice.ts';
import { BASES, PROFICIENCY, commonItem, slotFor, weaponBase } from './items.ts';
import type { ArmourBase, ItemSpec, ShieldBase } from './items.ts';
import { ABILITIES, BASE_USES, CALLING_DEFS, TALENTS, talentChoices } from './talents.ts';
import type { AbilityId, Effect, With } from './talents.ts';
import {
  BASE_GUARD,
  BASE_SPEED,
  HP_BASE,
  HP_PER_LEVEL,
  HP_PER_MIGHT,
  MAX_LEVEL,
  POINT_BUY_TOTAL,
  PROFICIENT_BONUS,
  SKILL_PICKS,
  START_STAT_MAX,
  STAT_MAX,
  STAT_POINT_LEVELS,
  TRAINED_BONUS,
  XP_FOR_LEVEL,
  LAY_ON_HANDS_PER_LEVEL,
} from './tuning.ts';
import { CALLINGS, SKILLS, STATS } from './types.ts';
import type { CallingId, Character, DeathMode, Item, Prop, PropId, Skill, Slot, Stat, Stats } from './types.ts';

// ---------------------------------------------------------------------------
// Creation.

export interface CreationInput {
  calling: CallingId;
  stats: Stats;
  skills: Skill[];
  talent: string;
  deathMode: DeathMode;
}

export type Invalid = { ok: false; error: string; field: string; message: string };

const bad = (error: string, field: string, message: string): Invalid => ({ ok: false, error, field, message });

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Validates a point buy: exactly the four stats, whole numbers 0 to 3, totalling 6. */
export function validatePointBuy(raw: unknown): { ok: true; stats: Stats } | Invalid {
  if (!isPlainObject(raw)) return bad('invalid_stats', 'stats', 'Stats must be an object with might, agility, wits and spirit.');
  const keys = Object.keys(raw);
  if (keys.length !== 4 || !STATS.every((s) => keys.includes(s))) {
    return bad('invalid_stats', 'stats', 'Stats must have exactly might, agility, wits and spirit.');
  }
  const stats = {} as Stats;
  for (const s of STATS) {
    const v = raw[s];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > START_STAT_MAX) {
      return bad('invalid_stats', 'stats', `Each stat starts at a whole number from 0 to ${START_STAT_MAX}.`);
    }
    stats[s] = v;
  }
  const total = STATS.reduce((sum, s) => sum + stats[s], 0);
  if (total !== POINT_BUY_TOTAL) return bad('invalid_stats', 'stats', `The four stats must add up to exactly ${POINT_BUY_TOTAL} (they add up to ${total}).`);
  return { ok: true, stats };
}

/** Validates a whole creation request. Junk is refused, never corrected. */
export function validateCreation(raw: unknown): { ok: true; value: CreationInput } | Invalid {
  if (!isPlainObject(raw)) return bad('invalid_body', 'body', 'The body must be a JSON object.');
  const allowed = ['calling', 'stats', 'skills', 'talent', 'deathMode'];
  for (const k of Object.keys(raw)) if (!allowed.includes(k)) return bad('unknown_field', k, `Unexpected field: ${k}.`);
  const calling = raw.calling;
  if (typeof calling !== 'string' || !(CALLINGS as readonly string[]).includes(calling)) {
    return bad('invalid_calling', 'calling', 'Choose a calling: warrior, ranger, rogue, mystic or arcanist.');
  }
  const pb = validatePointBuy(raw.stats);
  if (!pb.ok) return pb;
  const skills = raw.skills;
  if (
    !Array.isArray(skills) ||
    skills.length !== SKILL_PICKS ||
    !skills.every((s) => typeof s === 'string' && (SKILLS as readonly string[]).includes(s)) ||
    new Set(skills).size !== SKILL_PICKS
  ) {
    return bad('invalid_skills', 'skills', `Choose exactly ${SKILL_PICKS} different skills.`);
  }
  const choices = talentChoices(calling as CallingId, 1);
  if (typeof raw.talent !== 'string' || !choices || !choices.includes(raw.talent)) {
    return bad('invalid_talent', 'talent', 'Choose one of the two level 1 talents for your calling.');
  }
  if (raw.deathMode !== 'normal' && raw.deathMode !== 'hardcore') {
    return bad('invalid_death_mode', 'deathMode', 'Choose a death mode: normal or hardcore.');
  }
  return {
    ok: true,
    value: { calling: calling as CallingId, stats: pb.stats, skills: skills as Skill[], talent: raw.talent, deathMode: raw.deathMode },
  };
}

/** The calling's starting gear: weapons, armour and shield equipped where a slot is free. */
export function startingGear(calling: CallingId): Array<ItemSpec & { slot: Slot | null }> {
  const used = new Set<Slot>();
  return CALLING_DEFS[calling].gear.map((base) => {
    const slot = slotFor(base);
    const equip = slot !== null && !used.has(slot);
    if (equip && slot) used.add(slot);
    return { ...commonItem(base), slot: equip ? slot : null };
  });
}

// ---------------------------------------------------------------------------
// Derived numbers.

export function effectiveStats(c: Pick<Character, 'stats' | 'scars'>): Stats {
  const out = { ...c.stats };
  for (const s of c.scars) out[s] = Math.max(0, out[s] - 1);
  return out;
}

export function talentEffects(c: Pick<Character, 'talents'>): Effect[] {
  const out: Effect[] = [];
  for (const id of c.talents) {
    const t = TALENTS[id];
    if (t) out.push(...t.effects);
  }
  return out;
}

export function equipped(c: Pick<Character, 'items'>, slot: Slot): Item | null {
  return c.items.find((i) => i.slot === slot) ?? null;
}

function equippedProps(c: Pick<Character, 'items'>): Prop[] {
  return c.items.filter((i) => i.slot !== null).flatMap((i) => i.props);
}

function propSum(props: readonly Prop[], id: PropId): number {
  return props.filter((p) => p.p === id).reduce((s, p) => s + p.r, 0);
}

export function trainedSkills(c: Pick<Character, 'skills' | 'talents'>): Skill[] {
  const set = new Set<Skill>(c.skills);
  for (const e of talentEffects(c)) if (e.k === 'skill') set.add(e.skill);
  return SKILLS.filter((s) => set.has(s));
}

export function maxHp(c: Character): number {
  const st = effectiveStats(c);
  let hp = HP_BASE + HP_PER_MIGHT * st.might + (c.level - 1) * (HP_PER_LEVEL + st.might);
  for (const e of talentEffects(c)) {
    if (e.k === 'hp') hp += e.n;
    if (e.k === 'hp_per_level') hp += e.n * c.level;
  }
  hp += 3 * propSum(equippedProps(c), 'hardy');
  return Math.max(1, hp);
}

export interface GuardParts {
  base: number;
  agility: number;
  armour: number;
  shield: number;
  talents: number;
  items: number;
  total: number;
  /** Extra Guard while standing in forest (talents). */
  inForest: number;
}

/**
 * Guard = 10 + Agility (capped by armour) + armour + shield + talents + item
 * properties. Cover, Brace and Ward add to it during a fight (fight.ts).
 */
export function guardParts(c: Character): GuardParts {
  const st = effectiveStats(c);
  const armourItem = equipped(c, 'armour');
  const shieldItem = equipped(c, 'shield');
  const armour = armourItem ? (BASES[armourItem.base] as ArmourBase) : null;
  const shield = shieldItem ? (BASES[shieldItem.base] as ShieldBase) : null;
  const agility = armour ? Math.min(st.agility, armour.maxAgility) : st.agility;
  const light = !armour || armour.light;
  let talents = 0;
  let inForest = 0;
  for (const e of talentEffects(c)) {
    if (e.k !== 'guard') continue;
    if (e.when === undefined) talents += e.n;
    else if (e.when === 'shield' && shield) talents += e.n;
    else if (e.when === 'light' && light) talents += e.n;
    else if (e.when === 'in_forest') inForest += e.n;
  }
  const items = propSum(equippedProps(c), 'warding');
  const total = BASE_GUARD + agility + (armour?.guard ?? 0) + (shield?.guard ?? 0) + talents + items;
  return { base: BASE_GUARD, agility, armour: armour?.guard ?? 0, shield: shield?.guard ?? 0, talents, items, total, inForest };
}

export function speed(c: Character): number {
  const armourItem = equipped(c, 'armour');
  const armour = armourItem ? (BASES[armourItem.base] as ArmourBase) : null;
  let s = BASE_SPEED + (armour?.speed ?? 0) + propSum(equippedProps(c), 'swift');
  for (const e of talentEffects(c)) if (e.k === 'speed') s += e.n;
  return Math.max(1, s);
}

export function initiativeBonus(c: Character): number {
  let n = effectiveStats(c).agility + 2 * propSum(equippedProps(c), 'quick');
  if (trainedSkills(c).includes('notice')) n += TRAINED_BONUS;
  for (const e of talentEffects(c)) if (e.k === 'initiative') n += e.n;
  return n;
}

export function soak(c: Character): number {
  let n = propSum(equippedProps(c), 'sturdy');
  for (const e of talentEffects(c)) if (e.k === 'soak') n += e.n;
  return n;
}

export function healBonus(c: Character): number {
  let n = propSum(equippedProps(c), 'soothing');
  for (const e of talentEffects(c)) if (e.k === 'heal') n += e.n;
  return n;
}

export function saveBonus(c: Character): number {
  let n = effectiveStats(c).agility;
  for (const e of talentEffects(c)) if (e.k === 'save') n += e.n;
  return n;
}

/** The difficulty others save against for your area spells: 12 + Wits + talents. */
export function spellDc(c: Character): number {
  let n = 12 + effectiveStats(c).wits;
  for (const e of talentEffects(c)) if (e.k === 'dc') n += e.n;
  return n;
}

/** The bonus to a skill check made with a stat: stat + 2 if trained + talents + items. */
export function checkBonus(c: Character, skill: Skill, stat: Stat): number {
  let n = effectiveStats(c)[stat];
  if (trainedSkills(c).includes(skill)) n += TRAINED_BONUS;
  for (const e of talentEffects(c)) if (e.k === 'check' && e.skill === skill) n += e.n;
  if (skill === 'stealth') n += 2 * propSum(equippedProps(c), 'stealthy');
  return n;
}

export interface AttackProfile {
  name: string;
  /** The item used, or null for fists or a spell ability. */
  itemId: number | null;
  cat: 'melee' | 'ranged';
  spell: boolean;
  range: number;
  hit: number;
  dice: Dice[];
  damage: number;
  /** Lowest natural roll that is a critical. */
  critMin: number;
  /** Extra damage that only applies in some situations. */
  conditional: Array<{ when: 'wounded' | 'advantage' | 'boss'; dice: Dice[]; flat: number }>;
}

function matches(w: With, cat: 'melee' | 'ranged', spell: boolean): boolean {
  return w === 'any' || w === cat || (w === 'spell' && spell);
}

function statValue(c: Character, stat: Stat | 'finesse'): number {
  const st = effectiveStats(c);
  return stat === 'finesse' ? Math.max(st.might, st.agility) : st[stat];
}

function applyAttackEffects(c: Character, p: AttackProfile, props: readonly Prop[]): AttackProfile {
  for (const e of talentEffects(c)) {
    if (e.k === 'hit' && matches(e.with, p.cat, p.spell)) p.hit += e.n;
    if (e.k === 'damage' && matches(e.with, p.cat, p.spell)) {
      if (e.when === 'wounded') p.conditional.push({ when: 'wounded', dice: [], flat: e.n });
      else p.damage += e.n;
    }
    if (e.k === 'damage_die' && matches(e.with, p.cat, p.spell)) p.conditional.push({ when: e.when, dice: [{ n: 1, d: e.d }], flat: 0 });
    if (e.k === 'crit' && matches(e.with, p.cat, p.spell)) p.critMin -= e.n;
    if (e.k === 'range' && p.cat === 'ranged' && !p.spell) p.range += e.n;
  }
  p.hit += propSum(props, 'keen');
  p.damage += propSum(props, 'brutal');
  if (props.some((x) => x.p === 'vicious')) p.critMin -= 1;
  p.critMin = Math.max(15, p.critMin);
  return p;
}

/**
 * The attack made with a weapon item (or fists when null). `thrown` asks for
 * the thrown form of a melee weapon that can be thrown.
 */
export function weaponAttack(c: Character, item: Item | null, thrown = false): AttackProfile {
  const w = item ? weaponBase(item.base) : null;
  if (!item || !w) {
    const p: AttackProfile = { name: 'Fists', itemId: null, cat: 'melee', spell: false, range: 1, hit: effectiveStats(c).might + PROFICIENT_BONUS, dice: [{ n: 1, d: 2 }], damage: effectiveStats(c).might, critMin: 20, conditional: [] };
    return applyAttackEffects(c, p, []);
  }
  const proficient = PROFICIENCY[c.calling].includes(item.base);
  const sv = statValue(c, w.stat);
  const ranged = w.range > 1 || (thrown && w.thrown > 0);
  const p: AttackProfile = {
    name: item.name,
    itemId: item.id,
    cat: ranged ? 'ranged' : 'melee',
    spell: w.spell,
    range: w.range > 1 ? w.range : thrown && w.thrown > 0 ? w.thrown : 1,
    hit: sv + (proficient ? PROFICIENT_BONUS : 0),
    dice: [{ n: 1, d: w.die }],
    damage: sv,
    critMin: 20,
    conditional: [],
  };
  return applyAttackEffects(c, p, item.props);
}

/** A spell attack made by an ability (Smite, Frost Snare): always proficient. */
export function spellAttack(c: Character, name: string, stat: Stat, dice: Dice[], range: number): AttackProfile {
  const sv = effectiveStats(c)[stat];
  const p: AttackProfile = { name, itemId: null, cat: 'ranged', spell: true, range, hit: sv + PROFICIENT_BONUS, dice, damage: sv, critMin: 20, conditional: [] };
  const weapon = equipped(c, 'weapon');
  // A wand's or rod's properties still help a spell cast through it.
  return applyAttackEffects(c, p, weapon && weaponBase(weapon.base)?.spell ? weapon.props : []);
}

export function mainAttack(c: Character): AttackProfile {
  return weaponAttack(c, equipped(c, 'weapon'));
}

/** Lay on Hands pool size: 5 HP per level plus talents (Paladins only). */
export function layPoolMax(c: Character): number {
  if (c.calling !== 'paladin') return 0;
  let n = LAY_ON_HANDS_PER_LEVEL * c.level;
  for (const e of talentEffects(c)) if (e.k === 'pool') n += e.n;
  return n;
}

export function layPoolLeft(c: Character): number {
  return Math.max(0, layPoolMax(c) - (c.pool ?? 0));
}

/** Allies next to you get this much Guard (0 = no aura). */
export function auraOf(c: Character): number {
  let n = 0;
  for (const e of talentEffects(c)) if (e.k === 'aura') n += e.n;
  return n;
}

export function intercepts(c: Character): boolean {
  return talentEffects(c).some((e) => e.k === 'intercept');
}

/**
 * Abilities known and their uses per fight. Lay on Hands counts HP left in
 * its pool instead of uses.
 */
export function abilityUses(c: Character): Partial<Record<AbilityId, number>> {
  const own = CALLING_DEFS[c.calling].ability;
  const out: Partial<Record<AbilityId, number>> = { [own]: BASE_USES[own] };
  for (const e of talentEffects(c)) if (e.k === 'uses') out[e.ability] = (out[e.ability] ?? 0) + e.n;
  if (c.calling === 'paladin') out.lay_on_hands = layPoolLeft(c);
  return out;
}

/** Extra power for an ability from talents: flat bonus and extra dice. */
export function abilityPower(c: Character, ability: AbilityId): { flat: number; dice: Dice[] } {
  let flat = 0;
  const dice: Dice[] = [];
  for (const e of talentEffects(c)) {
    if (e.k !== 'power' || e.ability !== ability) continue;
    flat += e.n;
    if (e.d) dice.push({ n: 1, d: e.d });
  }
  return { flat, dice };
}

export interface Derived {
  stats: Stats;
  maxHp: number;
  guard: GuardParts;
  speed: number;
  initiative: number;
  soak: number;
  heal: number;
  save: number;
  dc: number;
  /** Guard your aura gives allies next to you. */
  aura: number;
  intercept: boolean;
  /** Lay on Hands pool: most HP, and HP left. */
  pool: { max: number; left: number };
  skills: Skill[];
  checks: { hide: number; flee: number; stabilise: number };
  attack: AttackProfile;
  abilities: Array<{ id: AbilityId; name: string; uses: number; text: string; power: { flat: number; dice: Dice[] } }>;
}

/** Everything the sheet and the fight need, worked out from the character. */
export function derive(c: Character): Derived {
  const uses = abilityUses(c);
  return {
    stats: effectiveStats(c),
    maxHp: maxHp(c),
    guard: guardParts(c),
    speed: speed(c),
    initiative: initiativeBonus(c),
    soak: soak(c),
    heal: healBonus(c),
    save: saveBonus(c),
    dc: spellDc(c),
    aura: auraOf(c),
    intercept: intercepts(c),
    pool: { max: layPoolMax(c), left: layPoolLeft(c) },
    skills: trainedSkills(c),
    checks: { hide: checkBonus(c, 'stealth', 'agility'), flee: checkBonus(c, 'athletics', 'agility'), stabilise: checkBonus(c, 'craft', 'wits') },
    attack: mainAttack(c),
    abilities: (Object.keys(uses) as AbilityId[]).map((id) => ({ id, name: ABILITIES[id].name, uses: uses[id] ?? 0, text: ABILITIES[id].text, power: abilityPower(c, id) })),
  };
}

// ---------------------------------------------------------------------------
// XP and levels.

export function levelForXp(xp: number): number {
  let level = 1;
  for (let l = 2; l <= MAX_LEVEL; l++) if (xp >= XP_FOR_LEVEL[l]) level = l;
  return level;
}

/** The level whose talent (and stat point) has not been chosen yet, or null. */
export function pendingLevel(c: Pick<Character, 'talents' | 'level'>): number | null {
  return c.talents.length < c.level ? c.talents.length + 1 : null;
}

export function grantsStatPoint(level: number): boolean {
  return STAT_POINT_LEVELS.includes(level);
}

/** Applies the choice for the next pending level. Invalid choices are refused, never corrected. */
export function applyLevelChoice(c: Character, talent: unknown, stat: unknown): { ok: true; character: Character } | Invalid {
  const level = pendingLevel(c);
  if (level === null) return bad('no_pending_level', 'talent', 'There is no level-up choice waiting.');
  const choices = talentChoices(c.calling, level);
  if (typeof talent !== 'string' || !choices || !choices.includes(talent)) return bad('invalid_talent', 'talent', `Choose one of the two level ${level} talents.`);
  const stats = { ...c.stats };
  if (grantsStatPoint(level)) {
    if (typeof stat !== 'string' || !(STATS as readonly string[]).includes(stat)) return bad('invalid_stat', 'stat', `Level ${level} gives a stat point: choose might, agility, wits or spirit.`);
    if (stats[stat as Stat] >= STAT_MAX) return bad('stat_at_max', 'stat', `That stat is already ${STAT_MAX}, the most it can be.`);
    stats[stat as Stat] += 1;
  } else if (stat !== undefined) {
    return bad('invalid_stat', 'stat', `Level ${level} does not give a stat point.`);
  }
  return { ok: true, character: { ...c, stats, talents: [...c.talents, talent] } };
}
