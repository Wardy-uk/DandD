// Crafting: salvage loot into materials, then combine, upgrade or reforge at
// a settlement forge. Pure: costs, the Craft check and outcomes. The caller
// supplies the dice and applies the result in one transaction.
import { checkBonus, talentEffects } from './character.ts';
import type { Rng } from './dice.ts';
import { d20 } from './dice.ts';
import { BASES, PROPS, PROP_IDS, propRank, slotFor, templateName } from './items.ts';
import { CRAFT_DC, CRAFT_GOLD, SALVAGE_ESSENCE, SALVAGE_MATERIAL } from './tuning.ts';
import { RARITIES } from './types.ts';
import type { Character, Item, Prop, Rarity } from './types.ts';

export type MaterialId = 'metal' | 'hide' | 'cloth' | 'wood' | 'gem' | 'ess_common' | 'ess_uncommon' | 'ess_rare' | 'ess_legendary' | 'bossheart';
export const MATERIALS: readonly MaterialId[] = ['metal', 'hide', 'cloth', 'wood', 'gem', 'ess_common', 'ess_uncommon', 'ess_rare', 'ess_legendary', 'bossheart'];

export const ESSENCE: Record<Rarity, MaterialId> = { common: 'ess_common', uncommon: 'ess_uncommon', rare: 'ess_rare', legendary: 'ess_legendary' };

/** What each base breaks down into (besides essence). */
const BREAKS_INTO: Record<string, readonly MaterialId[]> = {
  dagger: ['metal'], shortsword: ['metal'], longsword: ['metal'], greataxe: ['metal', 'wood'], spear: ['wood', 'metal'], mace: ['metal'],
  shortbow: ['wood'], longbow: ['wood'], sling: ['hide'], wand: ['wood', 'gem'], rod: ['metal', 'gem'],
  padded: ['cloth'], leather: ['hide'], brigandine: ['hide', 'metal'], mail: ['metal'],
  buckler: ['metal'], shield: ['wood', 'metal'],
  ring: ['gem'], amulet: ['gem'], cloak: ['cloth'], charm: ['cloth'],
};

export function isMaterial(base: string): boolean {
  return BASES[base]?.kind === 'material';
}

export type Cost = Partial<Record<MaterialId, number>>;

/** Materials from salvaging an item. Potions, kits and materials cannot be salvaged. */
export function salvageYield(item: Pick<Item, 'base' | 'rarity'>): Cost | null {
  const parts = BREAKS_INTO[item.base];
  if (!parts) return null;
  const out: Cost = {};
  for (const m of parts) out[m] = (out[m] ?? 0) + SALVAGE_MATERIAL[item.rarity];
  out[ESSENCE[item.rarity]] = SALVAGE_ESSENCE[item.rarity];
  return out;
}

function nextRarity(r: Rarity): Rarity | null {
  const i = RARITIES.indexOf(r);
  return i < RARITIES.length - 1 ? RARITIES[i + 1] : null;
}

function mainMaterial(base: string): MaterialId {
  return (BREAKS_INTO[base] ?? ['metal'])[0];
}

export type Operation = { op: 'combine' } | { op: 'upgrade' } | { op: 'reforge' };

/** The rarity whose difficulty a craft is checked against. */
export function targetRarity(item: Item, op: Operation['op']): Rarity {
  if (op === 'upgrade') return nextRarity(item.rarity) ?? item.rarity;
  return item.rarity === 'common' ? 'uncommon' : item.rarity;
}

/** Materials and gold an operation costs. */
export function craftCost(item: Item, op: Operation['op']): { materials: Cost; gold: number } {
  const target = targetRarity(item, op);
  const tier = RARITIES.indexOf(target);
  const mat = mainMaterial(item.base);
  if (op === 'combine') return { materials: { [mat]: 2, [ESSENCE[item.rarity]]: 1 }, gold: CRAFT_GOLD.combine * (tier + 1) };
  if (op === 'reforge') return { materials: { [ESSENCE[item.rarity]]: 1 }, gold: CRAFT_GOLD.reforge * (tier + 1) };
  const materials: Cost = { [mat]: 2 * tier, [ESSENCE[item.rarity]]: 2 };
  if (target === 'legendary') materials.bossheart = 1;
  return { materials, gold: CRAFT_GOLD.upgrade * (tier + 1) };
}

/** Half of each material, rounded down: what a failed craft loses. */
export function halfCost(c: Cost): Cost {
  const out: Cost = {};
  for (const [k, v] of Object.entries(c) as Array<[MaterialId, number]>) if (Math.floor(v / 2) > 0) out[k] = Math.floor(v / 2);
  return out;
}

/** The Craft check bonus: Wits + Craft (+2 if trained) + talents + Deft items. */
export function craftBonus(c: Character): number {
  let n = checkBonus(c, 'craft', 'wits');
  for (const e of talentEffects(c)) if (e.k === 'craft') n += e.n;
  for (const i of c.items) if (i.slot !== null) for (const p of i.props) if (p.p === 'deft') n += p.r;
  return n;
}

export interface CraftRoll {
  rolls: number[];
  total: number;
  dc: number;
  success: boolean;
  /** A natural 20: the best of two property rolls. */
  great: boolean;
}

export function craftCheck(rng: Rng, c: Character, target: Rarity): CraftRoll {
  const r = d20(rng, 'normal');
  const total = r.kept + craftBonus(c);
  const dc = CRAFT_DC[target];
  return { rolls: r.rolls, total, dc, success: total >= dc, great: r.kept === 20 };
}

function rollProp(rng: Rng, base: string, danger: number, exclude: readonly string[]): Prop | null {
  const slot = slotFor(base);
  const options = PROP_IDS.filter((p) => slot !== null && PROPS[p].on.includes(slot) && !exclude.includes(p));
  if (options.length === 0) return null;
  const p = options[Math.floor(rng.next() * options.length)];
  const rank = PROPS[p].single ? 1 : Math.max(1, Math.min(3, propRank(danger) + (rng.next() < 0.25 ? 1 : 0)));
  return { p, r: rank };
}

/** On a great success, roll twice and keep the higher rank. */
function bestProp(rng: Rng, base: string, danger: number, exclude: readonly string[], great: boolean): Prop | null {
  const a = rollProp(rng, base, danger, exclude);
  if (!great || !a) return a;
  const b = rollProp(rng, base, danger, exclude);
  return b && b.r > a.r ? b : a;
}

function rarityForProps(n: number): Rarity {
  return n >= 3 ? 'legendary' : n === 2 ? 'rare' : n === 1 ? 'uncommon' : 'common';
}

function higher(a: Rarity, b: Rarity): Rarity {
  return RARITIES.indexOf(a) >= RARITIES.indexOf(b) ? a : b;
}

/** Renames an item whose rarity has changed (template names for rare and legendary). */
function rename(rng: Rng, item: Item, rarity: Rarity): Pick<Item, 'name' | 'namedBy'> {
  if (rarity === 'rare' || rarity === 'legendary') {
    if (item.namedBy !== 'base' && (item.rarity === 'rare' || item.rarity === 'legendary')) return { name: item.name, namedBy: item.namedBy };
    return { name: templateName(rng, item.base, rarity), namedBy: 'template' };
  }
  const first = item.props[0] ? PROPS[item.props[0].p].adjective : '';
  const b = BASES[item.base].name;
  return { name: first ? `${first} ${b.charAt(0).toLowerCase()}${b.slice(1)}` : b, namedBy: 'base' };
}

export type CraftError = { ok: false; error: string };

/** Checks an operation is possible, before anything is spent. */
export function validateCraft(op: Operation['op'], item: Item, other: Item | null, propIndex: number | null): CraftError | null {
  if (isMaterial(item.base) || !slotFor(item.base)) return { ok: false, error: 'not_craftable' };
  if (item.slot !== null || (other && other.slot !== null)) return { ok: false, error: 'equipped' };
  if (op === 'combine') {
    if (!other || other.id === item.id) return { ok: false, error: 'invalid_item' };
    if (other.base !== item.base) return { ok: false, error: 'different_bases' };
    if (propIndex === null || !other.props[propIndex]) return { ok: false, error: 'invalid_property' };
    const moving = other.props[propIndex];
    if (item.props.length >= 3 && !item.props.some((p) => p.p === moving.p)) return { ok: false, error: 'property_cap' };
    return null;
  }
  if (op === 'upgrade') {
    if (!nextRarity(item.rarity)) return { ok: false, error: 'already_legendary' };
    return null;
  }
  if (propIndex === null || !item.props[propIndex]) return { ok: false, error: 'invalid_property' };
  return null;
}

/** The changed item after a successful craft (the caller only calls this on success). */
export function applyCraft(rng: Rng, op: Operation['op'], item: Item, other: Item | null, propIndex: number | null, danger: number, great: boolean): Pick<Item, 'rarity' | 'props' | 'name' | 'namedBy'> {
  let props = item.props.map((p) => ({ ...p }));
  let rarity = item.rarity;
  if (op === 'combine' && other && propIndex !== null) {
    const moving = { ...other.props[propIndex] };
    if (great && !PROPS[moving.p].single) moving.r = Math.min(3, moving.r + 1);
    const same = props.find((p) => p.p === moving.p);
    if (same) same.r = Math.max(same.r, moving.r);
    else props.push(moving);
    rarity = higher(higher(item.rarity, other.rarity), rarityForProps(props.length));
  } else if (op === 'upgrade') {
    rarity = nextRarity(item.rarity) as Rarity;
    if (props.length < 3) {
      const p = bestProp(rng, item.base, danger, props.map((x) => x.p), great);
      if (p) props.push(p);
    }
  } else if (op === 'reforge' && propIndex !== null) {
    const p = bestProp(rng, item.base, danger, props.filter((_, i) => i !== propIndex).map((x) => x.p), great);
    if (p) props = props.map((x, i) => (i === propIndex ? p : x));
  }
  props = props.slice(0, 3);
  const named = rename(rng, { ...item, props }, rarity);
  return { rarity, props, ...named };
}
