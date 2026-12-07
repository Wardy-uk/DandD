// Shared rule types. Pure data shapes: no logic here.

export type Stat = 'might' | 'agility' | 'wits' | 'spirit';
export const STATS: readonly Stat[] = ['might', 'agility', 'wits', 'spirit'];
export const STAT_NAMES: Record<Stat, string> = { might: 'Might', agility: 'Agility', wits: 'Wits', spirit: 'Spirit' };
export type Stats = Record<Stat, number>;

export type Skill = 'athletics' | 'stealth' | 'survival' | 'lore' | 'persuade' | 'notice' | 'craft';
export const SKILLS: readonly Skill[] = ['athletics', 'stealth', 'survival', 'lore', 'persuade', 'notice', 'craft'];
export const SKILL_NAMES: Record<Skill, string> = {
  athletics: 'Athletics',
  stealth: 'Stealth',
  survival: 'Survival',
  lore: 'Lore',
  persuade: 'Persuade',
  notice: 'Notice',
  craft: 'Craft',
};
/** What each skill does in phase 2, shown at creation. */
export const SKILL_USES: Record<Skill, string> = {
  athletics: 'Fleeing a fight',
  stealth: 'Hiding in a fight',
  survival: 'Fewer encounters on the road',
  lore: 'More XP for discoveries',
  persuade: 'Better prices in shops',
  notice: '+2 initiative',
  craft: 'Stabilising with a healer’s kit',
};

export type CallingId = 'warrior' | 'ranger' | 'rogue' | 'mystic' | 'arcanist' | 'paladin';
export const CALLINGS: readonly CallingId[] = ['warrior', 'ranger', 'rogue', 'mystic', 'arcanist', 'paladin'];

export type DeathMode = 'normal' | 'hardcore';
export type Rarity = 'common' | 'uncommon' | 'rare' | 'legendary';
export const RARITIES: readonly Rarity[] = ['common', 'uncommon', 'rare', 'legendary'];

export type Slot = 'weapon' | 'shield' | 'armour' | 'trinket';
export const SLOTS: readonly Slot[] = ['weapon', 'shield', 'armour', 'trinket'];

export type PropId = 'keen' | 'brutal' | 'warding' | 'hardy' | 'swift' | 'vicious' | 'soothing' | 'stealthy' | 'sturdy' | 'quick' | 'deft';

export interface Prop {
  p: PropId;
  /** Rank 1 to 3. */
  r: number;
}

export interface Item {
  id: number;
  base: string;
  rarity: Rarity;
  props: Prop[];
  name: string;
  namedBy: 'base' | 'template' | 'dm';
  /** The equipment slot it is in, or null when it is in the pack. */
  slot: Slot | null;
  /** Unbanked items are dropped where a normal adventurer falls. */
  banked: boolean;
  /** How many, for materials that stack (1 for everything else). */
  qty?: number;
  /** Phase 4a shows it: a named item's one-line history (stored since phase 3). */
  lore?: string;
}

/** The character data the engine works from. */
export interface Character {
  calling: CallingId;
  /** Base stats including level-up points, before scars. */
  stats: Stats;
  scars: Stat[];
  skills: Skill[];
  talents: string[];
  level: number;
  items: Item[];
  /** Paladins: HP spent from the Lay on Hands pool since the last full rest. */
  pool?: number;
}
