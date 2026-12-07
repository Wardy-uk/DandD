// Items: bases, properties, rarity, loot and prices. Pure.
import type { Rng } from './dice.ts';
import { between, pick } from './dice.ts';
import { KIT_PRICE, POTION_PRICE, POTION_TIERS } from './tuning.ts';
import type { CallingId, Prop, PropId, Rarity, Slot, Stat } from './types.ts';

export type WeaponStat = Stat | 'finesse';

export interface WeaponBase {
  kind: 'weapon';
  name: string;
  die: number;
  stat: WeaponStat;
  /** 1 = melee. More = a ranged weapon with that range in tiles. */
  range: number;
  /** A melee weapon that can also be thrown this far (0 = not thrown). */
  thrown: number;
  twoHanded: boolean;
  /** Wands and rods: attacks count as spells for talents. */
  spell: boolean;
  price: number;
}

export interface ArmourBase {
  kind: 'armour';
  name: string;
  guard: number;
  /** Most Agility that counts towards Guard in this armour. */
  maxAgility: number;
  speed: number;
  light: boolean;
  price: number;
}

export interface ShieldBase {
  kind: 'shield';
  name: string;
  guard: number;
  price: number;
}

export interface TrinketBase {
  kind: 'trinket';
  name: string;
  price: number;
}

export interface MaterialBase {
  kind: 'material';
  name: string;
  price: number;
}

export interface ConsumableBase {
  kind: 'potion' | 'kit' | 'quest';
  name: string;
  price: number;
}

export type Base = WeaponBase | ArmourBase | ShieldBase | TrinketBase | ConsumableBase | MaterialBase;

export const BASES: Record<string, Base> = {
  dagger: { kind: 'weapon', name: 'Dagger', die: 4, stat: 'finesse', range: 1, thrown: 5, twoHanded: false, spell: false, price: 4 },
  shortsword: { kind: 'weapon', name: 'Shortsword', die: 6, stat: 'finesse', range: 1, thrown: 0, twoHanded: false, spell: false, price: 10 },
  longsword: { kind: 'weapon', name: 'Longsword', die: 8, stat: 'might', range: 1, thrown: 0, twoHanded: false, spell: false, price: 15 },
  greataxe: { kind: 'weapon', name: 'Greataxe', die: 12, stat: 'might', range: 1, thrown: 0, twoHanded: true, spell: false, price: 30 },
  spear: { kind: 'weapon', name: 'Spear', die: 6, stat: 'might', range: 1, thrown: 6, twoHanded: false, spell: false, price: 6 },
  mace: { kind: 'weapon', name: 'Mace', die: 6, stat: 'might', range: 1, thrown: 0, twoHanded: false, spell: false, price: 8 },
  shortbow: { kind: 'weapon', name: 'Shortbow', die: 6, stat: 'agility', range: 10, thrown: 0, twoHanded: true, spell: false, price: 20 },
  longbow: { kind: 'weapon', name: 'Longbow', die: 8, stat: 'agility', range: 14, thrown: 0, twoHanded: true, spell: false, price: 40 },
  sling: { kind: 'weapon', name: 'Sling', die: 4, stat: 'agility', range: 8, thrown: 0, twoHanded: false, spell: false, price: 3 },
  wand: { kind: 'weapon', name: 'Wand', die: 8, stat: 'wits', range: 8, thrown: 0, twoHanded: false, spell: true, price: 25 },
  rod: { kind: 'weapon', name: 'Rod', die: 6, stat: 'spirit', range: 6, thrown: 0, twoHanded: false, spell: true, price: 20 },
  padded: { kind: 'armour', name: 'Padded coat', guard: 1, maxAgility: 6, speed: 0, light: true, price: 8 },
  leather: { kind: 'armour', name: 'Leather jerkin', guard: 2, maxAgility: 4, speed: 0, light: true, price: 15 },
  brigandine: { kind: 'armour', name: 'Brigandine', guard: 3, maxAgility: 2, speed: 0, light: false, price: 40 },
  mail: { kind: 'armour', name: 'Mail hauberk', guard: 4, maxAgility: 1, speed: -1, light: false, price: 60 },
  buckler: { kind: 'shield', name: 'Buckler', guard: 1, price: 8 },
  shield: { kind: 'shield', name: 'Kite shield', guard: 2, price: 18 },
  ring: { kind: 'trinket', name: 'Ring', price: 15 },
  amulet: { kind: 'trinket', name: 'Amulet', price: 15 },
  cloak: { kind: 'trinket', name: 'Cloak', price: 12 },
  charm: { kind: 'trinket', name: 'Charm', price: 10 },
  potion: { kind: 'potion', name: 'Healing potion', price: POTION_PRICE },
  kit: { kind: 'kit', name: 'Healer’s kit', price: KIT_PRICE },
  // Crafting materials (they stack).
  metal: { kind: 'material', name: 'Scrap metal', price: 2 },
  hide: { kind: 'material', name: 'Leather scraps', price: 2 },
  cloth: { kind: 'material', name: 'Cloth', price: 1 },
  wood: { kind: 'material', name: 'Seasoned wood', price: 1 },
  gem: { kind: 'material', name: 'Rough gem', price: 5 },
  ess_common: { kind: 'material', name: 'Dull essence', price: 2 },
  ess_uncommon: { kind: 'material', name: 'Bright essence', price: 6 },
  ess_rare: { kind: 'material', name: 'Radiant essence', price: 15 },
  ess_legendary: { kind: 'material', name: 'Mythic essence', price: 40 },
  bossheart: { kind: 'material', name: 'Boss heart', price: 60 },
  // A job's parcel: cannot be traded, couriered, dropped, sold or salvaged.
  questparcel: { kind: 'quest', name: 'Sealed parcel', price: 0 },
  // Phase 4a: what an arc's find beat turns up, for its deliver beat. A quest item like the parcel.
  arcrelic: { kind: 'quest', name: 'Something old', price: 0 },
};

/** Quest items stay with their carrier (until death drops them). */
export function isQuestItem(base: string): boolean {
  return BASES[base]?.kind === 'quest';
}

export function slotFor(base: string): Slot | null {
  const b = BASES[base];
  if (!b) return null;
  if (b.kind === 'weapon') return 'weapon';
  if (b.kind === 'armour') return 'armour';
  if (b.kind === 'shield') return 'shield';
  if (b.kind === 'trinket') return 'trinket';
  return null;
}

export function weaponBase(base: string): WeaponBase | null {
  const b = BASES[base];
  return b && b.kind === 'weapon' ? b : null;
}

/** Weapons each calling is proficient with (+2 to hit). */
export const PROFICIENCY: Record<CallingId, readonly string[]> = {
  warrior: ['dagger', 'shortsword', 'longsword', 'greataxe', 'spear', 'mace', 'shortbow', 'sling'],
  ranger: ['dagger', 'shortsword', 'spear', 'shortbow', 'longbow', 'sling'],
  rogue: ['dagger', 'shortsword', 'sling', 'shortbow'],
  mystic: ['dagger', 'mace', 'sling', 'rod'],
  arcanist: ['dagger', 'wand', 'sling'],
  paladin: ['dagger', 'shortsword', 'longsword', 'greataxe', 'spear', 'mace', 'sling'],
};

// ---------------------------------------------------------------------------
// Properties. Each has ranks 1 to 3; the engine applies them (character.ts).

export interface PropDef {
  name: string;
  /** Which slots it can appear on. */
  on: readonly Slot[];
  text: (rank: number) => string;
  /** Adjective for names of uncommon items. */
  adjective: string;
  /** Only rank 1 exists. */
  single?: boolean;
}

export const PROPS: Record<PropId, PropDef> = {
  keen: { name: 'Keen', on: ['weapon', 'trinket'], adjective: 'Keen', text: (r) => `+${r} to hit` },
  brutal: { name: 'Brutal', on: ['weapon'], adjective: 'Brutal', text: (r) => `+${r} damage` },
  warding: { name: 'Warding', on: ['armour', 'shield', 'trinket'], adjective: 'Warding', text: (r) => `+${r} Guard` },
  hardy: { name: 'Hardy', on: ['armour', 'trinket', 'shield'], adjective: 'Hardy', text: (r) => `+${r * 3} max HP` },
  swift: { name: 'Swift', on: ['armour', 'trinket'], adjective: 'Swift', text: () => '+1 speed', single: true },
  vicious: { name: 'Vicious', on: ['weapon'], adjective: 'Vicious', text: () => 'Critical on 19 or 20', single: true },
  soothing: { name: 'Soothing', on: ['trinket', 'weapon'], adjective: 'Soothing', text: (r) => `+${r} to every heal you give` },
  stealthy: { name: 'Stealthy', on: ['armour', 'trinket'], adjective: 'Stealthy', text: (r) => `+${r * 2} to Stealth checks` },
  sturdy: { name: 'Sturdy', on: ['armour', 'shield'], adjective: 'Sturdy', text: (r) => `Take ${r} less damage from each hit (never below 1)` },
  quick: { name: 'Quick', on: ['weapon', 'trinket', 'armour'], adjective: 'Quick', text: (r) => `+${r * 2} initiative` },
  deft: { name: 'Deft', on: ['trinket'], adjective: 'Deft', text: (r) => `+${r} to Craft checks at the forge` },
};

export const PROP_IDS = Object.keys(PROPS) as PropId[];

export function propRank(danger: number): number {
  return Math.max(1, Math.min(3, 1 + Math.floor((danger - 1) / 3)));
}

export const RARITY_PROPS: Record<Rarity, number> = { common: 0, uncommon: 1, rare: 2, legendary: 3 };
const RARITY_VALUE: Record<Rarity, number> = { common: 1, uncommon: 2.5, rare: 6, legendary: 15 };

/** Rarity weights (common, uncommon, rare, legendary) by danger 1 and 10, blended between. */
const RARITY_LOW = [70, 25, 5, 0];
const RARITY_HIGH = [30, 40, 22, 8];

export function rollRarity(rng: Rng, danger: number, floor: Rarity = 'common'): Rarity {
  const t = Math.max(0, Math.min(1, (danger - 1) / 9));
  const weights = RARITY_LOW.map((w, i) => w + (RARITY_HIGH[i] - w) * t);
  const order: Rarity[] = ['common', 'uncommon', 'rare', 'legendary'];
  const min = order.indexOf(floor);
  for (let i = 0; i < min; i++) weights[i] = 0;
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng.next() * total;
  for (let i = 0; i < 4; i++) {
    r -= weights[i];
    if (r < 0) return order[i];
  }
  return 'legendary';
}

// ---------------------------------------------------------------------------
// Template names for rare and legendary items (phase 3's DM can rename them).

const NAME_A = ['Grim', 'Widow', 'Crow', 'Ash', 'Bitter', 'Hollow', 'Red', 'Gallows', 'Mourning', 'Black', 'Thorn', 'Wolf', 'Gutter', 'Iron', 'Ember', 'Rot'];
const NAME_B: Record<string, readonly string[]> = {
  weapon: ['fang', 'bite', 'kiss', 'reaver', 'song', 'splitter', 'tooth', 'mercy', 'maker', 'end'],
  armour: ['hide', 'mantle', 'shroud', 'coat', 'skin', 'wall'],
  shield: ['wall', 'ward', 'door', 'gate', 'oath'],
  trinket: ['eye', 'heart', 'knot', 'token', 'tear', 'grin'],
};

export function templateName(rng: Rng, base: string, rarity: Rarity): string {
  const slot = slotFor(base) ?? 'trinket';
  const word = pick(rng, NAME_A) + pick(rng, NAME_B[slot]);
  const baseName = BASES[base].name.toLowerCase();
  return rarity === 'legendary' ? `${word}, the ${pick(rng, ['Last', 'Old', 'Cursed', 'Unforgiven', 'Hungry'])} ${baseName}` : `${word}`;
}

export interface ItemSpec {
  base: string;
  rarity: Rarity;
  props: Prop[];
  name: string;
  namedBy: 'base' | 'template';
}

/** The name a common or uncommon item gets from its base and property. */
export function plainName(base: string, props: readonly Prop[]): string {
  const b = BASES[base].name;
  if (props.length === 0) return b;
  return `${PROPS[props[0].p].adjective} ${b.charAt(0).toLowerCase()}${b.slice(1)}`;
}

/** An item from a base at a given danger and rarity: 0 to 3 properties, scaled by danger. */
export function makeItem(rng: Rng, base: string, danger: number, rarity: Rarity): ItemSpec {
  const slot = slotFor(base);
  if (base === 'potion') return { base, rarity, props: [], name: POTION_TIERS[rarity].name, namedBy: 'base' };
  const count = slot ? RARITY_PROPS[rarity] : 0;
  const candidates = PROP_IDS.filter((p) => slot !== null && PROPS[p].on.includes(slot));
  const props: Prop[] = [];
  const rank = propRank(danger);
  while (props.length < count && props.length < candidates.length) {
    const p = pick(rng, candidates);
    if (props.some((x) => x.p === p)) continue;
    const r = PROPS[p].single ? 1 : Math.max(1, Math.min(3, rank + (rng.next() < 0.25 ? 1 : 0) - (rng.next() < 0.25 ? 1 : 0)));
    props.push({ p, r });
  }
  const effective: Rarity = slot ? rarity : 'common';
  if (effective === 'rare' || effective === 'legendary') {
    return { base, rarity: effective, props, name: templateName(rng, base, effective), namedBy: 'template' };
  }
  return { base, rarity: effective, props, name: plainName(base, props), namedBy: 'base' };
}

const LOOT_BASES = ['dagger', 'shortsword', 'longsword', 'greataxe', 'spear', 'mace', 'shortbow', 'longbow', 'sling', 'wand', 'rod', 'padded', 'leather', 'brigandine', 'mail', 'buckler', 'shield', 'ring', 'amulet', 'cloak', 'charm'];

/** A random equippable item for loot. */
export function lootItem(rng: Rng, danger: number, floor: Rarity = 'common'): ItemSpec {
  return makeItem(rng, pick(rng, LOOT_BASES), danger, rollRarity(rng, danger, floor));
}

/** Gold and loot for a fight's defeated foes. */
export function rollLoot(
  rng: Rng,
  danger: number,
  foes: ReadonlyArray<{ gold: readonly [number, number]; dropChance: number; boss: boolean }>,
): { gold: number; items: ItemSpec[] } {
  let gold = 0;
  const items: ItemSpec[] = [];
  for (const f of foes) {
    gold += between(rng, f.gold[0], f.gold[1]);
    if (f.boss) {
      items.push(lootItem(rng, danger, 'rare'));
      // A boss heart: the only way to raise rare gear to legendary.
      items.push({ base: 'bossheart', rarity: 'common', props: [], name: BASES.bossheart.name, namedBy: 'base' });
    }
    else if (rng.next() < f.dropChance) {
      // Potions turn up as often as gear.
      items.push(rng.next() < 0.35 ? makeItem(rng, 'potion', danger, rollRarity(rng, danger)) : lootItem(rng, danger));
    }
  }
  return { gold, items };
}

/** What an item is worth (the shop's buying price for commons). */
export function itemValue(item: { base: string; rarity: Rarity; props: readonly Prop[]; qty?: number }): number {
  const b = BASES[item.base];
  if (!b) return 0;
  if (b.kind === 'material') return b.price * (item.qty ?? 1);
  const propValue = item.props.reduce((s, p) => s + 8 * p.r, 0);
  return Math.round(b.price * RARITY_VALUE[item.rarity] + propValue);
}

/** What the shop sells: every common base, potions and kits. */
export const SHOP_STOCK: readonly string[] = [
  'potion', 'kit', 'dagger', 'shortsword', 'longsword', 'greataxe', 'spear', 'mace', 'shortbow', 'longbow', 'sling', 'wand', 'rod',
  'padded', 'leather', 'brigandine', 'mail', 'buckler', 'shield',
];

export function commonItem(base: string): ItemSpec {
  return { base, rarity: 'common', props: [], name: BASES[base].name, namedBy: 'base' };
}
