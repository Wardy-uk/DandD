// Phase 4a: factions and standing. Pure: no database, no clock (now is passed
// in), no AI. A region's factions are a deterministic function of (world
// seed, region, its places), made lazily the first time anyone enters the
// region (src/server/factions.ts); the naming pass gives them real names.
//
// Nick (7 Dec 2026): 2 to 3 factions a region (a petty lord, a bandit company,
// a temple or cult, a guild; stranger kinds further out, by flavour band).
// They hold places, want things and have relations with each other. Each
// adventurer has a standing with each faction they have met, from -3 to +3,
// which changes prices, who will talk or serve, and which arcs are offered.
// Holdings and relations are plain data so phase 4b's world tick can move them.
import { hashStr } from './hash.ts';

export type FactionKind = 'lord' | 'bandits' | 'temple' | 'guild' | 'cult' | 'coven' | 'oddfolk' | 'deadcourt';
export const FACTION_KINDS: readonly FactionKind[] = ['lord', 'bandits', 'temple', 'guild', 'cult', 'coven', 'oddfolk', 'deadcourt'];

export type Stance = 'war' | 'rival' | 'neutral' | 'ally';
export const STANCES: readonly Stance[] = ['war', 'rival', 'neutral', 'ally'];

export interface FactionKindDef {
  label: string;
  /** Place kinds it holds, in order of preference; the first one it holds is its seat. */
  holds: readonly string[];
  aims: readonly string[];
  /** Its own people are townsfolk (true) or outlaws (false): outlaws never run a settlement's counters. */
  lawful: boolean;
}

export const FACTION_DEFS: Record<FactionKind, FactionKindDef> = {
  lord: {
    label: 'a petty lord and his men',
    holds: ['settlement', 'hamlet', 'watchtower', 'farmstead', 'gallows', 'mill'],
    aims: ['squeeze more tithe out of the hamlets', 'hang every outlaw on the roads', 'raise men for a quarrel with a neighbour', 'find out who is stealing from the granary', 'marry a daughter off for land'],
    lawful: true,
  },
  bandits: {
    label: 'a bandit company',
    holds: ['camp', 'ruin', 'cave', 'wreck'],
    aims: ['take a toll on every road through here', 'rob a rich caravan before the frost', 'get even with the lord who hanged their captain', 'find somewhere to winter', 'buy their way into the guild'],
    lawful: false,
  },
  temple: {
    label: 'a temple and its priests',
    holds: ['shrine', 'landmark', 'stones'],
    aims: ['raise a new chapel', 'stamp out the old rites at the stones', 'recover a stolen relic', 'feed the poor and be seen doing it', 'find a saint worth the name'],
    lawful: true,
  },
  guild: {
    label: 'a merchants’ guild',
    holds: ['mill', 'farmstead', 'wreck'],
    aims: ['keep the roads open for trade', 'corner the market in salt', 'collect old debts', 'buy up the burnt hamlets cheap', 'get a seat at the lord’s table'],
    lawful: true,
  },
  cult: {
    label: 'a cult',
    holds: ['stones', 'dungeon', 'ruin', 'cave'],
    aims: ['wake what sleeps under the hill', 'bring new blood into the circle', 'take back the stones from the priests', 'make the dead talk', 'feed their god'],
    lawful: false,
  },
  coven: {
    label: 'a circle of cunning folk',
    holds: ['stones', 'landmark', 'farmstead', 'mill'],
    aims: ['keep the old customs kept', 'buy grave-dirt and secrets', 'curse the lord’s line', 'teach the right people the wrong things', 'learn a true name'],
    lawful: true,
  },
  oddfolk: {
    label: 'an odd people with their own laws',
    holds: ['settlement', 'hamlet', 'camp', 'shrine', 'watchtower'],
    aims: ['trade in names and promises', 'keep strangers to the old bargains', 'move their dead somewhere quieter', 'find the one who broke a bargain', 'grow their numbers'],
    lawful: true,
  },
  deadcourt: {
    label: 'a court of the dead who keep shop',
    holds: ['settlement', 'hamlet', 'dungeon', 'ruin', 'gallows'],
    aims: ['collect what the living owe', 'buy memories', 'keep the living out of the deep vaults', 'settle a feud older than the hills', 'find a new king'],
    lawful: true,
  },
};

/** Which kinds each flavour band draws its factions from: the first is the ruler, the rest are picked deterministically. */
const BAND_KINDS: ReadonlyArray<{ ruler: readonly FactionKind[]; others: readonly FactionKind[] }> = [
  { ruler: ['lord'], others: ['bandits', 'temple', 'guild'] },
  { ruler: ['lord'], others: ['bandits', 'coven', 'temple', 'guild'] },
  { ruler: ['lord', 'oddfolk'], others: ['cult', 'oddfolk', 'temple', 'bandits'] },
  { ruler: ['deadcourt', 'oddfolk'], others: ['cult', 'coven', 'oddfolk'] },
];

const LORD_NAMES = ['Aldred', 'Brannoc', 'Coyle', 'Dacre', 'Ebbe', 'Fulk', 'Garrow', 'Hamon', 'Ivel', 'Marsh', 'Orme', 'Rendle'];
const BANDIT_ADJ = ['Red', 'Mire', 'Hollow', 'Grey', 'Broken', 'Laughing', 'Black', 'Ninefold', 'Crooked', 'Hungry'];
const BANDIT_NOUN = ['Hands', 'Knives', 'Company', 'Crows', 'Brotherhood', 'Dogs', 'Lads', 'Ravens'];
const SAINTS = ['Saint Agna', 'the Weeping Mother', 'Saint Corwen', 'the Drowned Saint', 'Saint Hild', 'the Hooded One', 'Saint Wat', 'the Lamp'];
const TRADES = ['Salt', 'Wool', 'Iron', 'Grain', 'Hide', 'Candle', 'Eel', 'Peat'];
const CULT_NAMES = ['the Hill Choir', 'the Open Eye', 'the Patient Ones', 'the Red Circle', 'the Sleepers’ Kin', 'the Hollow Crown'];
const COVEN_NAMES = ['the Hedge Mothers', 'the Grey Sisters', 'the Bone Counters', 'the Ash Wives', 'the Knot Keepers', 'the Fen Aunts'];
const ODD_NAMES = ['the Eyeless', 'the Tide Folk', 'the Name Traders', 'the Quiet Kin', 'the Salt People', 'the Lantern Folk'];
const DEAD_NAMES = ['the Pale Exchange', 'the Court Below', 'the Long Ledger', 'the Grey Bench', 'the Lantern Court', 'the Bone Market'];

export function pickH<T>(list: readonly T[], h: number): T {
  return list[h % list.length];
}

/** A template name for a faction (named_by 'template' until the region naming pass). */
export function factionTemplateName(kind: FactionKind, h: number, seatName: string | null): string {
  switch (kind) {
    case 'lord':
      return `the House of ${pickH(LORD_NAMES, h)}`;
    case 'bandits':
      return `the ${pickH(BANDIT_ADJ, h)} ${pickH(BANDIT_NOUN, Math.floor(h / 11))}`;
    case 'temple':
      return `the Brothers of ${pickH(SAINTS, h)}`;
    case 'guild':
      return `the ${pickH(TRADES, h)} Guild${seatName ? ` of ${seatName.replace(/^The /, 'the ')}` : ''}`;
    case 'cult':
      return pickH(CULT_NAMES, h);
    case 'coven':
      return pickH(COVEN_NAMES, h);
    case 'oddfolk':
      return pickH(ODD_NAMES, h);
    case 'deadcourt':
      return pickH(DEAD_NAMES, h);
  }
}

export interface FactionPlan {
  /** `${rx}_${ry}_f${slot}`. */
  id: string;
  slot: number;
  kind: FactionKind;
  name: string;
  seat: string | null;
  holdings: string[];
  aims: string[];
}

export interface RegionFactions {
  factions: FactionPlan[];
  /** One row per unordered pair, a < b by id. */
  relations: Array<{ a: string; b: string; stance: Stance }>;
}

/** Which two kinds are natural enemies, allies or rivals. Anything else is from the hash. */
function naturalStance(x: FactionKind, y: FactionKind): Stance | null {
  const pair = (p: FactionKind, q: FactionKind): boolean => (x === p && y === q) || (x === q && y === p);
  if (pair('lord', 'bandits') || pair('temple', 'cult') || pair('oddfolk', 'bandits') || pair('deadcourt', 'cult')) return 'war';
  if (pair('lord', 'temple') || pair('lord', 'guild')) return 'ally';
  if (pair('guild', 'bandits') || pair('temple', 'coven') || pair('lord', 'coven')) return 'rival';
  return null;
}

/**
 * A region's factions: 2 or 3 (from the hash; fewer when the region has too
 * little for a kind to hold), the ruler first. Each holds the places of the
 * kinds it wants (one owner per place; the ruler chooses first), its seat is
 * its first holding by preference, and every pair has a stance. Deterministic
 * from (seed, rx, ry, band, the places). A faction that would hold nothing is
 * left out, so every faction has a seat.
 */
export function regionFactions(seed: number, rx: number, ry: number, band: number, places: ReadonlyArray<{ id: string; kind: string; name: string }>): RegionFactions {
  const h = hashStr(`${seed}:factions:${rx},${ry}`);
  const kinds = BAND_KINDS[Math.max(0, Math.min(3, band))];
  const ruler = pickH(kinds.ruler, h);
  const others = kinds.others.filter((k) => k !== ruler);
  // A stable shuffle of the others, then up to two of them.
  const order = others.map((k, i) => ({ k, s: hashStr(`${seed}:fk:${rx},${ry}:${i}`) })).sort((a, b) => a.s - b.s).map((x) => x.k);
  // Two factions in about a third of regions, three in the rest (fewer if the region has too little for them to hold).
  const want = (h >>> 5) % 3 === 0 ? 2 : 3;
  const chosen: FactionKind[] = [ruler, ...order].slice(0, want + 1);
  const taken = new Set<string>();
  const out: FactionPlan[] = [];
  const sorted = [...places].sort((a, b) => a.id.localeCompare(b.id));
  for (const kind of chosen) {
    if (out.length >= want) break;
    const def = FACTION_DEFS[kind];
    const holdings: string[] = [];
    for (const pk of def.holds) {
      for (const p of sorted) if (p.kind === pk && !taken.has(p.id)) holdings.push(p.id);
    }
    if (!holdings.length) continue;
    // The ruler holds everything it wants; others take at most 4 places, so the map stays mixed.
    const mine = out.length === 0 ? holdings : holdings.slice(0, 4);
    for (const id of mine) taken.add(id);
    const slot = out.length;
    const fh = hashStr(`${seed}:faction:${rx},${ry}:${slot}`);
    const seat = mine[0];
    const seatName = sorted.find((p) => p.id === seat)?.name ?? null;
    const aims = [pickH(def.aims, fh), pickH(def.aims, Math.floor(fh / 7) + 1)].filter((v, i, arr) => arr.indexOf(v) === i);
    out.push({ id: `${rx}_${ry}_f${slot}`, slot, kind, name: capitalise(factionTemplateName(kind, fh, seatName)), seat, holdings: mine, aims });
  }
  const relations: RegionFactions['relations'] = [];
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      const [a, b] = out[i].id < out[j].id ? [out[i], out[j]] : [out[j], out[i]];
      const stance = naturalStance(a.kind, b.kind) ?? pickH(['rival', 'neutral', 'neutral', 'ally'] as const, hashStr(`${seed}:stance:${a.id}:${b.id}`));
      relations.push({ a: a.id, b: b.id, stance });
    }
  }
  return { factions: out, relations };
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------------------
// Standing.

export const STANDING_MIN = -3;
export const STANDING_MAX = 3;

export const STANDING_TIERS: Record<number, string> = { [-3]: 'hunted', [-2]: 'hostile', [-1]: 'wary', 0: 'unknown', 1: 'known', 2: 'trusted', 3: 'sworn' };

export function standingTier(v: number): string {
  return STANDING_TIERS[clampStanding(v)];
}

export function clampStanding(v: number): number {
  return Math.max(STANDING_MIN, Math.min(STANDING_MAX, Math.round(v)));
}

/**
 * Percent off (negative: a surcharge) at a faction's holdings, by standing
 * (Nick's proposal, 7 Dec 2026): wary +15%, known -5%, trusted -10%, sworn
 * -15%. Hostile and hunted are refused service, so their price never applies.
 */
export const STANDING_PRICE_PCT: Record<number, number> = { [-3]: -15, [-2]: -15, [-1]: -15, 0: 0, 1: 5, 2: 10, 3: 15 };

/**
 * Talked-down discounts (phase 3, at most 20%) and standing stack, but the
 * sum is kept within these bounds (Persuade's skill discount is separate and
 * multiplies on top, as before 4a): at most 25% off, at most 15% on.
 */
export const PRICE_PCT_MAX = 25;
export const PRICE_PCT_MIN = -15;

export function combinedPricePct(talkPct: number, standing: number | null): number {
  const s = standing === null ? 0 : (STANDING_PRICE_PCT[clampStanding(standing)] ?? 0);
  return Math.max(PRICE_PCT_MIN, Math.min(PRICE_PCT_MAX, talkPct + s));
}

/** At or below this, a faction's holdings refuse service and its people will not deal (hostile). */
export const REFUSE_AT = -2;
/** At this, its guards attack on sight at its holdings (hunted). */
export const HUNTED_AT = -3;
/** From this, the faction's own arcs are offered (trusted). */
export const TRUSTED_AT = 2;

/**
 * Gains are capped per faction per adventurer per (local) day, across every
 * source: one evening's work cannot take a stranger to sworn. Losses are not
 * capped. The DM's talk path may nudge by one, once per faction per day.
 */
export const STANDING_GAIN_PER_DAY = 2;
export const STANDING_TALK_PER_DAY = 1;

/**
 * Applies a change to a standing with today's gains so far. Returns the new
 * value and the change actually applied (gains beyond the day's cap, and
 * anything past -3 or +3, are dropped).
 */
export function applyStanding(current: number, delta: number, gainedToday: number): { value: number; applied: number } {
  const cur = clampStanding(current);
  let d = Math.trunc(delta);
  if (d > 0) d = Math.min(d, Math.max(0, STANDING_GAIN_PER_DAY - gainedToday));
  const value = clampStanding(cur + d);
  return { value, applied: value - cur };
}

/**
 * The small knock-on of a change with one faction on the others of its
 * region: a faction's allies move one step the same way, its enemies at war
 * one step the other way, rivals and neutrals not at all. Only changes of two
 * or more ripple (a single nudge stays local).
 */
export function knockOn(delta: number, relations: ReadonlyArray<{ other: string; stance: Stance }>): Array<{ faction: string; delta: number }> {
  if (Math.abs(delta) < 2) return [];
  const sign = Math.sign(delta);
  const out: Array<{ faction: string; delta: number }> = [];
  for (const r of relations) {
    if (r.stance === 'ally') out.push({ faction: r.other, delta: sign });
    else if (r.stance === 'war') out.push({ faction: r.other, delta: -sign });
  }
  return out;
}

/** Engine events that move standing, and by how much (the DM never sets these). */
export const STANDING_EVENTS = {
  /** A board job done at one of the faction's holdings. */
  jobDone: 1,
  /** Attacking its people (a fight with its NPCs), and killing one of them. */
  attacked: -1,
  killed: -2,
  /** Breaking a band that was marching on one of its holdings. */
  defended: 2,
} as const;
