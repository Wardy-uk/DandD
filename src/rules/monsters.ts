// Monsters and encounter groups, by danger band. Run by the rules engine's
// tactics (fight.ts), never by AI. Pure data plus group building.
import type { Dice, Rng } from './dice.ts';
import { pick } from './dice.ts';
import { MONSTER_HP_PER_DANGER } from './tuning.ts';

/** charge: go for the nearest. flank: go for whoever an ally is already on, with advantage when flanking. ranged: keep at range and shoot. */
export type Tactic = 'charge' | 'flank' | 'ranged';

export interface MonsterDef {
  id: string;
  name: string;
  band: number;
  hp: number;
  guard: number;
  hit: number;
  dice: Dice[];
  damage: number;
  /** 1 = melee; more = a ranged attack with that range. */
  range: number;
  speed: number;
  tactic: Tactic;
  /** Runs when HP falls to this fraction of its maximum (0 = never). */
  fleeAt: number;
  /** Bonus to saves (against Burst). */
  save: number;
  /** Attacks per turn. */
  attacks: number;
  xp: number;
  gold: readonly [number, number];
  dropChance: number;
  boss: boolean;
  /** One letter for the map token. */
  glyph: string;
}

type M = Omit<MonsterDef, 'id' | 'attacks' | 'boss'> & { attacks?: number; boss?: boolean };

const RAW: Record<string, M> = {
  // Band 1: danger 1 to 2.
  rat: { name: 'Gutter rat', band: 1, hp: 4, guard: 10, hit: 2, dice: [{ n: 1, d: 4 }], damage: 0, range: 1, speed: 6, tactic: 'charge', fleeAt: 0, save: 1, xp: 8, gold: [0, 1], dropChance: 0.04, glyph: 'r' },
  goblin: { name: 'Goblin cutthroat', band: 1, hp: 7, guard: 12, hit: 3, dice: [{ n: 1, d: 6 }], damage: 1, range: 1, speed: 6, tactic: 'flank', fleeAt: 0.3, save: 2, xp: 18, gold: [1, 6], dropChance: 0.15, glyph: 'g' },
  slinger: { name: 'Goblin slinger', band: 1, hp: 6, guard: 11, hit: 3, dice: [{ n: 1, d: 4 }], damage: 1, range: 8, speed: 6, tactic: 'ranged', fleeAt: 0.3, save: 2, xp: 18, gold: [1, 5], dropChance: 0.12, glyph: 's' },
  wolf: { name: 'Mangy wolf', band: 1, hp: 11, guard: 12, hit: 4, dice: [{ n: 1, d: 6 }], damage: 2, range: 1, speed: 7, tactic: 'flank', fleeAt: 0.25, save: 2, xp: 25, gold: [0, 3], dropChance: 0.08, glyph: 'w' },
  warchief: { name: 'Goblin warchief', band: 1, hp: 26, guard: 14, hit: 5, dice: [{ n: 1, d: 10 }], damage: 2, range: 1, speed: 6, tactic: 'charge', fleeAt: 0, save: 3, xp: 120, gold: [15, 30], dropChance: 1, glyph: 'G', boss: true },
  // Band 2: danger 3 to 4.
  thug: { name: 'Bandit thug', band: 2, hp: 14, guard: 13, hit: 4, dice: [{ n: 1, d: 8 }], damage: 2, range: 1, speed: 6, tactic: 'charge', fleeAt: 0.25, save: 2, xp: 35, gold: [3, 10], dropChance: 0.2, glyph: 't' },
  archer: { name: 'Bandit archer', band: 2, hp: 11, guard: 13, hit: 4, dice: [{ n: 1, d: 6 }], damage: 2, range: 10, speed: 6, tactic: 'ranged', fleeAt: 0.3, save: 3, xp: 35, gold: [3, 10], dropChance: 0.2, glyph: 'a' },
  ghoul: { name: 'Bog ghoul', band: 2, hp: 16, guard: 12, hit: 4, dice: [{ n: 1, d: 6 }], damage: 2, range: 1, speed: 6, tactic: 'flank', fleeAt: 0, save: 2, xp: 40, gold: [0, 6], dropChance: 0.15, glyph: 'h' },
  captain: { name: 'Bandit captain', band: 2, hp: 40, guard: 15, hit: 6, dice: [{ n: 1, d: 8 }], damage: 3, range: 1, speed: 6, tactic: 'charge', fleeAt: 0, save: 4, attacks: 2, xp: 220, gold: [30, 60], dropChance: 1, glyph: 'C', boss: true },
  // Band 3: danger 5 to 6.
  orc: { name: 'Orc raider', band: 3, hp: 22, guard: 13, hit: 5, dice: [{ n: 1, d: 10 }], damage: 3, range: 1, speed: 6, tactic: 'charge', fleeAt: 0.2, save: 3, xp: 60, gold: [5, 15], dropChance: 0.22, glyph: 'o' },
  warg: { name: 'Warg', band: 3, hp: 20, guard: 13, hit: 5, dice: [{ n: 2, d: 4 }], damage: 3, range: 1, speed: 8, tactic: 'flank', fleeAt: 0.25, save: 3, xp: 60, gold: [0, 6], dropChance: 0.12, glyph: 'W' },
  bowman: { name: 'Orc bowman', band: 3, hp: 16, guard: 13, hit: 5, dice: [{ n: 1, d: 8 }], damage: 2, range: 10, speed: 6, tactic: 'ranged', fleeAt: 0.3, save: 3, xp: 55, gold: [5, 12], dropChance: 0.22, glyph: 'b' },
  troll: { name: 'Hill troll', band: 3, hp: 70, guard: 14, hit: 7, dice: [{ n: 2, d: 6 }], damage: 4, range: 1, speed: 6, tactic: 'charge', fleeAt: 0, save: 4, xp: 400, gold: [50, 100], dropChance: 1, glyph: 'T', boss: true },
  // Band 4: danger 7 to 8.
  ghast: { name: 'Ghast', band: 4, hp: 30, guard: 14, hit: 6, dice: [{ n: 2, d: 6 }], damage: 3, range: 1, speed: 6, tactic: 'flank', fleeAt: 0, save: 4, xp: 90, gold: [5, 20], dropChance: 0.25, glyph: 'x' },
  wight: { name: 'Wight archer', band: 4, hp: 26, guard: 15, hit: 6, dice: [{ n: 1, d: 8 }], damage: 4, range: 12, speed: 6, tactic: 'ranged', fleeAt: 0, save: 4, xp: 90, gold: [8, 20], dropChance: 0.25, glyph: 'i' },
  hound: { name: 'Grave hound', band: 4, hp: 28, guard: 14, hit: 6, dice: [{ n: 2, d: 6 }], damage: 3, range: 1, speed: 8, tactic: 'charge', fleeAt: 0.2, save: 4, xp: 85, gold: [0, 8], dropChance: 0.12, glyph: 'd' },
  barrowking: { name: 'Barrow king', band: 4, hp: 100, guard: 16, hit: 8, dice: [{ n: 2, d: 8 }], damage: 4, range: 1, speed: 6, tactic: 'charge', fleeAt: 0, save: 5, attacks: 2, xp: 650, gold: [80, 160], dropChance: 1, glyph: 'K', boss: true },
  // Band 5: danger 9 and up.
  ogre: { name: 'Ogre', band: 5, hp: 50, guard: 14, hit: 7, dice: [{ n: 2, d: 8 }], damage: 5, range: 1, speed: 6, tactic: 'charge', fleeAt: 0.15, save: 4, xp: 140, gold: [10, 30], dropChance: 0.3, glyph: 'O' },
  hag: { name: 'Fen hag', band: 5, hp: 36, guard: 15, hit: 7, dice: [{ n: 2, d: 6 }], damage: 4, range: 8, speed: 6, tactic: 'ranged', fleeAt: 0.25, save: 6, xp: 140, gold: [15, 40], dropChance: 0.35, glyph: 'H' },
  bear: { name: 'Dire bear', band: 5, hp: 45, guard: 14, hit: 7, dice: [{ n: 2, d: 6 }], damage: 5, range: 1, speed: 7, tactic: 'flank', fleeAt: 0.2, save: 4, xp: 150, gold: [0, 10], dropChance: 0.15, glyph: 'B' },
  wyrm: { name: 'Fen wyrm', band: 5, hp: 150, guard: 17, hit: 9, dice: [{ n: 2, d: 10 }], damage: 5, range: 1, speed: 6, tactic: 'charge', fleeAt: 0, save: 6, attacks: 2, xp: 1000, gold: [150, 300], dropChance: 1, glyph: 'Y', boss: true },
  // Phase 3b: beasts and folk seen roaming the open world (src/rules/life.ts).
  // Never in the old encounter groups below, so the balance sim is unchanged.
  // "Big things ignore you unless you get close" (Nick): the boar and the cave bear.
  boar: { name: 'Wild boar', band: 1, hp: 14, guard: 11, hit: 3, dice: [{ n: 1, d: 6 }], damage: 1, range: 1, speed: 6, tactic: 'charge', fleeAt: 0.3, save: 1, xp: 25, gold: [0, 0], dropChance: 0.05, glyph: 'v' },
  cavebear: { name: 'Cave bear', band: 3, hp: 34, guard: 13, hit: 5, dice: [{ n: 2, d: 6 }], damage: 3, range: 1, speed: 6, tactic: 'charge', fleeAt: 0.2, save: 3, xp: 70, gold: [0, 4], dropChance: 0.1, glyph: 'E' },
  // Cultists guard their stones; at band 3+ they fight in larger numbers (life.ts).
  cultist: { name: 'Cultist', band: 2, hp: 12, guard: 12, hit: 4, dice: [{ n: 1, d: 6 }], damage: 2, range: 1, speed: 6, tactic: 'flank', fleeAt: 0.2, save: 3, xp: 30, gold: [2, 9], dropChance: 0.18, glyph: 'c' },
  // Band 0: settlement folk (phase 3). Never in encounter groups or bounties;
  // they fight only when someone attacks them or a wanted adventurer comes back.
  townsfolk: { name: 'Townsfolk', band: 0, hp: 8, guard: 10, hit: 2, dice: [{ n: 1, d: 4 }], damage: 0, range: 1, speed: 6, tactic: 'charge', fleeAt: 0.5, save: 1, xp: 5, gold: [1, 8], dropChance: 0.05, glyph: 'p' },
  guard: { name: 'Town guard', band: 0, hp: 18, guard: 15, hit: 5, dice: [{ n: 1, d: 8 }], damage: 2, range: 1, speed: 6, tactic: 'flank', fleeAt: 0, save: 3, xp: 40, gold: [3, 12], dropChance: 0.2, glyph: 'U' },
};

export const MONSTERS: Record<string, MonsterDef> = {};
for (const [id, m] of Object.entries(RAW)) MONSTERS[id] = { id, attacks: 1, boss: false, ...m };

/** Danger 1-2 is band 1, 3-4 band 2, and so on; 9 and up is band 5. */
export function bandFor(danger: number): number {
  return Math.max(1, Math.min(5, Math.ceil(danger / 2)));
}

/** Groups that turn up together, per band, for one adventurer. */
const GROUPS: Record<number, ReadonlyArray<readonly string[]>> = {
  // Hotfix 6 Dec 2026 (Nick: first monster "way OP"): goblin+goblin and wolf+rat
  // won only 65-68% for the lighter callings at danger 1 even with perfect play,
  // so they moved up to band 2. Measured with the balance sim, see balance.test.ts.
  1: [['rat', 'rat', 'rat'], ['goblin', 'rat'], ['goblin', 'slinger'], ['wolf'], ['rat', 'rat'], ['slinger', 'slinger']],
  2: [['goblin', 'goblin'], ['wolf', 'rat'], ['thug', 'thug'], ['thug', 'archer'], ['ghoul', 'ghoul'], ['ghoul', 'goblin', 'goblin'], ['archer', 'archer']],
  3: [['orc', 'orc'], ['orc', 'bowman'], ['warg', 'warg'], ['warg', 'orc'], ['bowman', 'bowman', 'goblin']],
  4: [['ghast', 'ghast'], ['ghast', 'wight'], ['hound', 'hound'], ['hound', 'wight'], ['wight', 'wight', 'thug']],
  5: [['ogre'], ['ogre', 'hag'], ['bear', 'warg'], ['hag', 'hag'], ['bear']],
};

/** Phase 3b: the encounter groups of a band, for roaming monsters (life.ts sorts them by kind). */
export function bandGroups(band: number): ReadonlyArray<readonly string[]> {
  return GROUPS[Math.max(1, Math.min(5, band))];
}

/** The stat block a settlement NPC fights with, by role. */
export function npcTemplate(role: string): string {
  return role === 'guard' ? 'guard' : 'townsfolk';
}

/** Settlement folk scale gently with the settlement's danger (guards get tougher further out). */
export function npcHp(kind: string, danger: number): number {
  const def = MONSTERS[kind];
  return Math.max(1, Math.round(def.hp * (1 + 0.2 * Math.max(0, danger - 1))));
}

const BOSSES: Record<number, string> = { 1: 'warchief', 2: 'captain', 3: 'troll', 4: 'barrowking', 5: 'wyrm' };

export interface FoeSpec {
  kind: string;
  maxHp: number;
}

export function scaledHp(def: MonsterDef, danger: number): number {
  const bottom = def.band * 2 - 1;
  return Math.max(1, Math.round(def.hp * (1 + MONSTER_HP_PER_DANGER * Math.max(0, danger - bottom))));
}

/** One group per adventurer in the fight, from the band for this danger. */
export function buildEncounter(rng: Rng, danger: number, partySize: number): FoeSpec[] {
  const band = bandFor(danger);
  const out: FoeSpec[] = [];
  for (let i = 0; i < Math.max(1, partySize); i++) {
    for (const kind of pick(rng, GROUPS[band])) out.push({ kind, maxHp: scaledHp(MONSTERS[kind], danger) });
  }
  return out;
}

/** A dungeon room group: one or two band groups. */
export function roomGroup(rng: Rng, danger: number): FoeSpec[] {
  const band = bandFor(danger);
  const out = pick(rng, GROUPS[band]).map((kind) => ({ kind, maxHp: scaledHp(MONSTERS[kind], danger) }));
  if (rng.next() < 0.3) for (const kind of pick(rng, GROUPS[band])) out.push({ kind, maxHp: scaledHp(MONSTERS[kind], danger) });
  return out;
}

/** The band's boss with an escort. */
export function bossGroup(rng: Rng, danger: number): FoeSpec[] {
  const band = bandFor(danger);
  const boss = MONSTERS[BOSSES[band]];
  const out: FoeSpec[] = [{ kind: boss.id, maxHp: scaledHp(boss, danger) }];
  for (const kind of pick(rng, GROUPS[band])) out.push({ kind, maxHp: scaledHp(MONSTERS[kind], danger) });
  return out;
}
