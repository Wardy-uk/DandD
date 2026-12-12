// The fight state machine. Pure: the caller supplies the battle map (the
// world's own tiles) and the state carries its own dice generator state, so a
// fight is a JSON value that can be stored after every action and resumed.
//
// A turn: move up to your speed, plus one action. Monsters and absent players'
// adventurers are played by autoStep, one visible step at a time.
import { chebyshev, hasCover, highGround, lineOfSight, moveCost, pathTo, reachable, stopTiles } from './battlemap.ts';
import type { BattleMap, Reach } from './battlemap.ts';
import { abilityPower, abilityUses, derive, effectiveStats, equipped, spellAttack, weaponAttack } from './character.ts';
import type { AttackProfile } from './character.ts';
import { d20, diceText, makeRng, modeFrom, roll, rollDamage } from './dice.ts';
import type { Dice, Rng, RollMode } from './dice.ts';
import { roundLine } from './flavour.ts';
import { potionHeal } from './healing.ts';
import { BASES, weaponBase } from './items.ts';
import { MONSTERS } from './monsters.ts';
import type { MonsterDef } from './monsters.ts';
import { ABILITIES } from './talents.ts';
import type { AbilityId } from './talents.ts';
import {
  AFTERMATH_ROUNDS,
  BRACE_GUARD,
  COVER_GUARD,
  DIFFICULTY,
  LOG_KEEP,
  MONSTER_ESCAPE_DISTANCE,
  WARD_GUARD,
} from './tuning.ts';
import { T, tileKey } from '../world/tiles.ts';
import type { Character, DeathMode, Slot } from './types.ts';

export type Side = 'hero' | 'foe';
export type CStatus = 'up' | 'down' | 'dead' | 'fled';
export type EffectKind = 'hidden' | 'braced' | 'taunted' | 'warded' | 'rooted' | 'dazed' | 'helped' | 'edge';

export interface TimedEffect {
  k: EffectKind;
  /** Who caused it (taunted: who you must fight). */
  by?: string;
  /** It counts down each time `of` starts (or ends) a turn, and is gone at 0. */
  at: 'start' | 'end';
  of: string;
  n: number;
}

export interface Combatant {
  id: string;
  side: Side;
  name: string;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  status: CStatus;
  init: number;
  effects: TimedEffect[];
  uses: Partial<Record<AbilityId, number>>;
  joinedRound: number;
  kills: number;
  downedBy?: string;
  /** Foes: the id of whoever killed them (phase 3: who killed a settlement NPC). */
  killedBy?: string;
  /** The round this combatant last used its reaction (Intercept). */
  reacted?: number;
  advId?: number;
  char?: Character;
  deathMode?: DeathMode;
  kind?: string;
  /** A settlement NPC fighting with a townsfolk or guard stat block (phase 3). */
  npcId?: number;
}

export interface DiceShow {
  label: string;
  rolls: number[];
  bonus: number;
  total: number;
  vs?: number;
  result?: 'hit' | 'miss' | 'crit' | 'pass' | 'fail';
}

export interface LogEntry {
  n: number;
  round: number;
  kind: 'flavour' | 'action' | 'info';
  text: string;
  dice?: DiceShow[];
}

export interface Turn {
  id: string;
  move: number;
  acted: boolean;
  /** Steps taken so far in an automated turn. */
  auto: number;
}

export type FightStatus = 'active' | 'won' | 'lost' | 'escaped';

export interface FightState {
  v: 1;
  id: number;
  plane: string;
  cx: number;
  cy: number;
  radius: number;
  danger: number;
  round: number;
  order: string[];
  turnIndex: number;
  turn: Turn | null;
  combatants: Combatant[];
  /** Adventurers who join at the start of the next round. */
  pending: string[];
  log: LogEntry[];
  logSeq: number;
  /** Dice generator state. Never sent to players: it would let them see rolls coming. */
  rng: number;
  status: FightStatus;
  /** Rounds that have started with no foe left standing. */
  aftermath: number;
  source:
    | { kind: 'wild' }
    | { kind: 'dungeon'; group: string }
    | { kind: 'rest' }
    | { kind: 'npc'; placeId: string }
    // Phase 3b: a roamer you could see (a monster band when bandId is set, a site's guardian when siteId is).
    | { kind: 'roam'; species: string; bandId: number | null; siteId: string | null }
    // Phase 3b: a happening's fight (its reward is paid to the winners when it ends).
    | { kind: 'happening'; happening: number }
    // Phase 4a: the foe an arc's beat put at a place (the beat is done when it is won).
    | { kind: 'arc'; arcId: number; beat: number }
    // Phase 5c: a mystery's foe at a place (an escalation step's danger, or step -1: the resolving foe).
    | { kind: 'mystery'; mysteryId: number; step: number };
}

export interface HeroSpec {
  advId: number;
  name: string;
  x: number;
  y: number;
  hp: number;
  char: Character;
  deathMode: DeathMode;
}

export interface FoePlacement {
  kind: string;
  maxHp: number;
  x: number;
  y: number;
  /** A settlement NPC: its own name instead of the stat block's. */
  name?: string;
  npcId?: number;
}

export type Action =
  | { a: 'move'; x: number; y: number }
  | { a: 'attack'; target: string; thrown?: boolean }
  | { a: 'ability'; ability: AbilityId; target?: string; x?: number; y?: number }
  | { a: 'item'; item: number; target?: string }
  | { a: 'dash' }
  | { a: 'hide' }
  | { a: 'brace' }
  | { a: 'flee' }
  | { a: 'end' }
  | { a: 'help'; target: string }
  | { a: 'stabilise'; target: string };

export type ItemChange = { k: 'consumed'; id: number } | { k: 'slot'; id: number; slot: Slot | null };

export type ActResult = { ok: true; itemChanges: ItemChange[] } | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Parsing player input. Junk is refused, never corrected.

const SIMPLE = new Set(['dash', 'hide', 'brace', 'flee', 'end']);
const ID_RE = /^[hm][0-9]{1,10}$/;

function int(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && Math.abs(v) < 2 ** 23;
}

/** Checks the shape of an action message (the `a` field and its arguments). Whether it is legal is act()'s job. */
export function parseAction(raw: Record<string, unknown>): Action | { error: string } {
  const a = raw.a;
  const keys = Object.keys(raw).filter((k) => k !== 't' && k !== 'a');
  const only = (...allowed: string[]): boolean => keys.every((k) => allowed.includes(k));
  if (typeof a !== 'string') return { error: 'invalid_action' };
  if (SIMPLE.has(a)) return only() ? ({ a } as Action) : { error: 'invalid_action' };
  if (a === 'move') {
    if (!only('x', 'y') || !int(raw.x) || !int(raw.y)) return { error: 'invalid_action' };
    return { a, x: raw.x, y: raw.y };
  }
  if (a === 'attack') {
    if (!only('target', 'thrown') || typeof raw.target !== 'string' || !ID_RE.test(raw.target)) return { error: 'invalid_action' };
    if (raw.thrown !== undefined && typeof raw.thrown !== 'boolean') return { error: 'invalid_action' };
    return { a, target: raw.target, thrown: raw.thrown === true };
  }
  if (a === 'help' || a === 'stabilise') {
    if (!only('target') || typeof raw.target !== 'string' || !ID_RE.test(raw.target)) return { error: 'invalid_action' };
    return { a, target: raw.target };
  }
  if (a === 'item') {
    if (!only('item', 'target') || !int(raw.item) || raw.item <= 0) return { error: 'invalid_action' };
    if (raw.target !== undefined && (typeof raw.target !== 'string' || !ID_RE.test(raw.target))) return { error: 'invalid_action' };
    return { a, item: raw.item, target: raw.target as string | undefined };
  }
  if (a === 'ability') {
    if (!only('ability', 'target', 'x', 'y') || typeof raw.ability !== 'string' || !(raw.ability in ABILITIES)) return { error: 'invalid_action' };
    if (raw.target !== undefined && (typeof raw.target !== 'string' || !ID_RE.test(raw.target))) return { error: 'invalid_action' };
    if ((raw.x !== undefined || raw.y !== undefined) && (!int(raw.x) || !int(raw.y))) return { error: 'invalid_action' };
    return { a, ability: raw.ability as AbilityId, target: raw.target as string | undefined, x: raw.x as number | undefined, y: raw.y as number | undefined };
  }
  return { error: 'invalid_action' };
}

// ---------------------------------------------------------------------------
// Small helpers.

// derive() is pure but not free; fights call it constantly. Cache it per
// character object, keyed on what can change mid-fight (items and slots).
const derivedCache = new WeakMap<Character, { key: string; d: ReturnType<typeof derive> }>();

export function derived(c: Character): ReturnType<typeof derive> {
  const key = c.items.map((i) => `${i.id}:${i.slot ?? ''}`).join(',');
  const hit = derivedCache.get(c);
  if (hit && hit.key === key) return hit.d;
  const d = derive(c);
  derivedCache.set(c, { key, d });
  return d;
}

export function combatant(s: FightState, id: string): Combatant | null {
  return s.combatants.find((c) => c.id === id) ?? null;
}

export function currentActor(s: FightState): Combatant | null {
  return s.turn ? combatant(s, s.turn.id) : null;
}

function monster(c: Combatant): MonsterDef {
  return MONSTERS[c.kind as string];
}

function standing(s: FightState, side: Side): Combatant[] {
  return s.combatants.filter((c) => c.side === side && c.status === 'up');
}

function has(c: Combatant, k: EffectKind): TimedEffect | undefined {
  return c.effects.find((e) => e.k === k);
}

function addEffect(c: Combatant, e: TimedEffect): void {
  c.effects = c.effects.filter((x) => x.k !== e.k);
  c.effects.push(e);
}

function removeEffect(c: Combatant, k: EffectKind): void {
  c.effects = c.effects.filter((e) => e.k !== k);
}

function log(s: FightState, kind: LogEntry['kind'], text: string, dice?: DiceShow[]): void {
  s.logSeq += 1;
  s.log.push(dice ? { n: s.logSeq, round: s.round, kind, text, dice } : { n: s.logSeq, round: s.round, kind, text });
  if (s.log.length > LOG_KEEP) s.log.splice(0, s.log.length - LOG_KEEP);
}

export function inArea(s: FightState, map: BattleMap, x: number, y: number): boolean {
  return chebyshev(x, y, s.cx, s.cy) <= s.radius && map.terrainAt(x, y) !== T.VOID;
}

/** Who stands where, from `me`'s point of view. Downed adventurers can be stepped over but not stood on. */
export function blockedFor(s: FightState, me: Combatant): (x: number, y: number) => 'ally' | 'foe' | null {
  const at = new Map<number, Combatant>();
  for (const c of s.combatants) {
    if (c.id === me.id) continue;
    if (c.status === 'up' || (c.status === 'down' && c.side === 'hero')) {
      if (s.pending.includes(c.id) && c.status !== 'up') continue;
      at.set(tileKey(c.x, c.y), c);
    }
  }
  return (x, y) => {
    const c = at.get(tileKey(x, y));
    if (!c) return null;
    if (c.status === 'down') return 'ally';
    return c.side === me.side ? 'ally' : 'foe';
  };
}

export function speedOf(c: Combatant): number {
  return c.side === 'hero' ? derived(c.char as Character).speed : monster(c).speed;
}

/** Where `id` can move right now (empty when it is not their turn). */
export function moveOptions(s: FightState, id: string, map: BattleMap): { reach: Map<number, Reach>; stops: Map<number, Reach> } {
  const me = combatant(s, id);
  const empty = new Map<number, Reach>();
  if (!me || !s.turn || s.turn.id !== id || s.status !== 'active' || me.status !== 'up') return { reach: empty, stops: empty };
  const blocked = blockedFor(s, me);
  const reach = reachable(map, me.x, me.y, s.turn.move, blocked, (x, y) => inArea(s, map, x, y));
  return { reach, stops: stopTiles(reach, me.x, me.y, blocked) };
}

function guardOf(s: FightState, map: BattleMap, target: Combatant, attacker: Combatant, ranged: boolean): { guard: number; cover: boolean } {
  let g: number;
  if (target.side === 'hero') {
    const parts = derived(target.char as Character).guard;
    g = parts.total + (map.terrainAt(target.x, target.y) === T.FOREST ? parts.inForest : 0);
  } else {
    g = monster(target).guard;
  }
  if (has(target, 'braced')) g += BRACE_GUARD;
  if (has(target, 'warded')) g += WARD_GUARD;
  if (target.side === 'hero') g += auraFor(s, target);
  const cover = ranged && hasCover(map, attacker.x, attacker.y, target.x, target.y);
  if (cover) g += COVER_GUARD;
  return { guard: g, cover };
}

/** The best aura from a standing Paladin ally next to `target` (not their own). */
function auraFor(s: FightState, target: Combatant): number {
  let best = 0;
  for (const o of s.combatants) {
    if (o.side !== 'hero' || o.id === target.id || o.status !== 'up' || chebyshev(o.x, o.y, target.x, target.y) !== 1) continue;
    best = Math.max(best, derived(o.char as Character).aura);
  }
  return best;
}

/** A standing ally next to `target` who can still Intercept this round. */
function interceptor(s: FightState, target: Combatant): Combatant | null {
  return (
    s.combatants.find(
      (o) => o.side === 'hero' && o.id !== target.id && o.status === 'up' && o.reacted !== s.round && chebyshev(o.x, o.y, target.x, target.y) === 1 && derived(o.char as Character).intercept,
    ) ?? null
  );
}

/** The attack profile a monster uses. */
function monsterAttack(c: Combatant): AttackProfile {
  const m = monster(c);
  return { name: m.range > 1 ? 'a shot' : 'an attack', itemId: null, cat: m.range > 1 ? 'ranged' : 'melee', spell: false, range: m.range, hit: m.hit, dice: m.dice, damage: m.damage, critMin: 20, conditional: [] };
}

function adjacentEnemies(s: FightState, c: Combatant): Combatant[] {
  return s.combatants.filter((o) => o.side !== c.side && o.status === 'up' && chebyshev(o.x, o.y, c.x, c.y) === 1);
}

/** Can `attacker` hit `target` with `profile` from where it stands? */
export function canReach(_s: FightState, map: BattleMap, attacker: Combatant, target: Combatant, profile: { range: number; cat: 'melee' | 'ranged' }): boolean {
  if (target.status !== 'up' || target.side === attacker.side) return false;
  const d = chebyshev(attacker.x, attacker.y, target.x, target.y);
  if (profile.cat === 'melee') return d === 1;
  return d <= profile.range && lineOfSight(map, attacker.x, attacker.y, target.x, target.y);
}

// ---------------------------------------------------------------------------
// Resolution.

interface AttackExtras {
  label: string;
  hitBonus?: number;
  dice?: Dice[];
  flat?: number;
  advantage?: number;
  /** Holy Strike: extra dice against a boss. */
  bossDice?: Dice[];
  /** Backstab: extra dice that depend on advantage or a flanking ally. */
  backstab?: { strong: Dice[]; weak: Dice[] };
}

function attackMode(s: FightState, map: BattleMap, attacker: Combatant, target: Combatant, profile: AttackProfile, extra: AttackExtras): { mode: RollMode; notes: string[] } {
  let adv = extra.advantage ?? 0;
  let dis = 0;
  const notes: string[] = [];
  if (has(attacker, 'hidden')) {
    adv++;
    notes.push('from hiding');
  }
  if (has(attacker, 'helped')) {
    adv++;
    notes.push('helped');
  }
  if (has(attacker, 'edge')) {
    adv++;
    notes.push('dirty trick');
  }
  if (profile.cat === 'ranged' && highGround(map, attacker.x, attacker.y, target.x, target.y)) {
    adv++;
    notes.push('high ground');
  }
  if (attacker.side === 'foe' && monster(attacker).tactic === 'flank' && profile.cat === 'melee') {
    const flanker = s.combatants.some((o) => o.side === 'foe' && o.id !== attacker.id && o.status === 'up' && chebyshev(o.x, o.y, target.x, target.y) === 1);
    if (flanker) {
      adv++;
      notes.push('flanking');
    }
  }
  if (has(target, 'hidden')) {
    dis++;
    notes.push('target hidden');
  }
  if (profile.cat === 'ranged' && adjacentEnemies(s, attacker).length > 0) {
    dis++;
    notes.push('enemy close');
  }
  if (has(attacker, 'dazed')) {
    dis++;
    notes.push('dazed');
  }
  const taunt = has(attacker, 'taunted');
  if (taunt && taunt.by !== target.id) {
    dis++;
    notes.push('taunted');
  }
  return { mode: modeFrom(adv, dis), notes };
}

function applyDamage(s: FightState, target: Combatant, amount: number, by: Combatant): void {
  target.hp = Math.max(0, target.hp - amount);
  if (target.hp > 0) return;
  target.effects = [];
  if (target.side === 'hero') {
    target.status = 'down';
    target.downedBy = by.name;
    log(s, 'info', `${target.name} is down.`);
  } else {
    target.status = 'dead';
    target.killedBy = by.id;
    by.kills += 1;
    log(s, 'info', `${target.name} is dead.`);
  }
}

function heal(s: FightState, target: Combatant, amount: number): number {
  const before = target.hp;
  target.hp = Math.min(target.maxHp, target.hp + amount);
  if (target.status === 'down' && target.hp > 0) {
    target.status = 'up';
    target.downedBy = undefined;
    log(s, 'info', `${target.name} is back on their feet.`);
  }
  return target.hp - before;
}

/** One attack roll and its damage. Returns whether it hit. */
function resolveAttack(s: FightState, map: BattleMap, rng: Rng, attacker: Combatant, target: Combatant, profile: AttackProfile, extra: AttackExtras): boolean {
  const { mode, notes } = attackMode(s, map, attacker, target, profile, extra);
  // Advantage-giving one-shot effects are spent by attacking.
  removeEffect(attacker, 'hidden');
  removeEffect(attacker, 'helped');
  removeEffect(attacker, 'edge');
  const { guard, cover } = guardOf(s, map, target, attacker, profile.cat === 'ranged');
  if (cover) notes.push('cover');
  const r = d20(rng, mode);
  const bonus = profile.hit + (extra.hitBonus ?? 0);
  const total = r.kept + bonus;
  const crit = r.kept >= profile.critMin;
  const hit = r.kept !== 1 && (crit || total >= guard);
  const rollShow: DiceShow = { label: 'd20', rolls: r.rolls, bonus, total, vs: guard, result: crit && hit ? 'crit' : hit ? 'hit' : 'miss' };
  const how = notes.length ? ` (${notes.join(', ')})` : '';
  const what = `${attacker.name}: ${extra.label} at ${target.name}${how}`;
  if (!hit) {
    log(s, 'action', `${what}. ${r.kept === 1 ? 'A natural 1: miss.' : `${total} against Guard ${guard}: miss.`}`, [rollShow]);
    return false;
  }
  const dice: Dice[] = [...profile.dice, ...(extra.dice ?? [])];
  let flat = profile.damage + (extra.flat ?? 0);
  const wounded = target.hp < target.maxHp / 2;
  for (const c of profile.conditional) {
    const boss = target.side === 'foe' && monster(target).boss;
    if ((c.when === 'wounded' && wounded) || (c.when === 'advantage' && mode === 'advantage') || (c.when === 'boss' && boss)) {
      dice.push(...c.dice);
      flat += c.flat;
    }
  }
  if (extra.backstab) {
    const allyNear = s.combatants.some((o) => o.side === attacker.side && o.id !== attacker.id && o.status === 'up' && chebyshev(o.x, o.y, target.x, target.y) === 1);
    dice.push(...(mode === 'advantage' || allyNear ? extra.backstab.strong : extra.backstab.weak));
  }
  if (extra.bossDice && target.side === 'foe' && monster(target).boss) dice.push(...extra.bossDice);
  const dmg = rollDamage(rng, dice, flat, crit);
  // Intercept: a Paladin next to a hero takes a melee hit meant for them, once a round.
  let victim = target;
  if (target.side === 'hero' && profile.cat === 'melee') {
    const guard = interceptor(s, target);
    if (guard) {
      guard.reacted = s.round;
      victim = guard;
      log(s, 'info', `${guard.name} steps in and takes the blow meant for ${target.name}.`);
    }
  }
  let amount = dmg.total;
  if (victim.side === 'hero') amount = Math.max(1, amount - derived(victim.char as Character).soak);
  const dmgShow: DiceShow = { label: diceText(crit ? dice.map((x) => ({ n: x.n * 2, d: x.d })) : dice, flat), rolls: dmg.rolls, bonus: flat, total: amount };
  log(s, 'action', `${what}. ${crit ? 'Critical! ' : ''}${total} against Guard ${guard}: hit for ${amount}.`, [rollShow, dmgShow]);
  applyDamage(s, victim, amount, attacker);
  return true;
}

function check(s: FightState, rng: Rng, who: Combatant, label: string, bonus: number, dc: number, mode: RollMode): boolean {
  let m = mode;
  if (has(who, 'helped')) {
    m = modeFrom(m === 'advantage' ? 2 : 1, m === 'disadvantage' ? 1 : 0);
    removeEffect(who, 'helped');
  }
  const r = d20(rng, m);
  const total = r.kept + bonus;
  const pass = total >= dc;
  log(s, 'action', `${who.name}: ${label}. ${total} against ${dc}: ${pass ? 'success' : 'failure'}.`, [{ label: 'd20', rolls: r.rolls, bonus, total, vs: dc, result: pass ? 'pass' : 'fail' }]);
  return pass;
}

// ---------------------------------------------------------------------------
// Setting up, turns and rounds.

function rollInit(rng: Rng, c: Combatant): number {
  const bonus = c.side === 'hero' ? derived(c.char as Character).initiative : monster(c).save;
  return roll(rng, 20) + bonus;
}

function sortOrder(s: FightState): void {
  const ids = s.combatants.filter((c) => !s.pending.includes(c.id) && (c.status === 'up' || c.status === 'down')).sort((a, b) => b.init - a.init || (a.side === b.side ? a.id.localeCompare(b.id) : a.side === 'hero' ? -1 : 1));
  s.order = ids.map((c) => c.id);
}

function heroCombatant(h: HeroSpec, rng: Rng, round: number): Combatant {
  const d = derived(h.char);
  const c: Combatant = {
    id: `h${h.advId}`,
    side: 'hero',
    name: h.name,
    x: h.x,
    y: h.y,
    hp: Math.max(1, Math.min(h.hp, d.maxHp)),
    maxHp: d.maxHp,
    status: 'up',
    init: 0,
    effects: [],
    uses: { ...abilityUses(h.char) },
    joinedRound: round,
    kills: 0,
    advId: h.advId,
    char: h.char,
    deathMode: h.deathMode,
  };
  c.init = rollInit(rng, c);
  return c;
}

/** Starts a fight: initiative, the first round's line, and the first turn. */
export function createFight(
  params: { id: number; plane: string; cx: number; cy: number; radius: number; danger: number; seed: number; source: FightState['source'] },
  heroes: HeroSpec[],
  foes: FoePlacement[],
): FightState {
  const rng = makeRng(params.seed);
  const s: FightState = {
    v: 1,
    id: params.id,
    plane: params.plane,
    cx: params.cx,
    cy: params.cy,
    radius: params.radius,
    danger: params.danger,
    round: 1,
    order: [],
    turnIndex: 0,
    turn: null,
    combatants: [],
    pending: [],
    log: [],
    logSeq: 0,
    rng: 0,
    status: 'active',
    aftermath: 0,
    source: params.source,
  };
  for (const h of heroes) s.combatants.push(heroCombatant(h, rng, 1));
  // Several of one kind are told apart by number: "Goblin cutthroat 2".
  const counts = new Map<string, number>();
  for (const f of foes) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  const seen = new Map<string, number>();
  foes.forEach((f, i) => {
    const m = MONSTERS[f.kind];
    const n = (seen.get(f.kind) ?? 0) + 1;
    seen.set(f.kind, n);
    const c: Combatant = {
      id: `m${i + 1}`,
      side: 'foe',
      name: f.name ?? ((counts.get(f.kind) ?? 1) > 1 ? `${m.name} ${n}` : m.name),
      x: f.x,
      y: f.y,
      hp: f.maxHp,
      maxHp: f.maxHp,
      status: 'up',
      init: 0,
      effects: [],
      uses: {},
      joinedRound: 1,
      kills: 0,
      kind: f.kind,
      ...(f.npcId !== undefined ? { npcId: f.npcId } : {}),
    };
    c.init = rollInit(rng, c);
    s.combatants.push(c);
  });
  sortOrder(s);
  log(s, 'flavour', flavour(s, rng));
  log(s, 'info', `Initiative: ${s.order.map((id) => `${combatant(s, id)?.name} ${combatant(s, id)?.init}`).join(', ')}.`);
  s.turnIndex = -1;
  advance(s, rng);
  s.rng = rng.state();
  return s;
}

function flavour(s: FightState, rng: Rng): string {
  const heroes = standing(s, 'hero');
  const foes = standing(s, 'foe');
  const down = s.combatants.find((c) => c.side === 'hero' && c.status === 'down');
  return roundLine(rng, {
    round: s.round,
    hero: (heroes[0] ?? s.combatants.find((c) => c.side === 'hero'))?.name ?? 'someone',
    foe: foes.length ? foes[Math.floor(rng.next() * foes.length)].name : null,
    heroHurt: heroes.some((h) => h.hp < h.maxHp / 2),
    foeHurt: foes.some((f) => f.hp < f.maxHp / 2),
    down: down?.name ?? null,
  });
}

function tickEffects(s: FightState, at: 'start' | 'end', who: string): void {
  for (const c of s.combatants) {
    for (const e of c.effects) if (e.at === at && e.of === who) e.n -= 1;
    c.effects = c.effects.filter((e) => e.n > 0);
  }
}

function newRound(s: FightState, rng: Rng): void {
  s.round += 1;
  for (const id of s.pending) {
    const c = combatant(s, id);
    if (c) {
      c.init = rollInit(rng, c);
      log(s, 'info', `${c.name} joins the fight (initiative ${c.init}).`);
    }
  }
  s.pending = [];
  sortOrder(s);
  s.turnIndex = 0;
  if (standing(s, 'foe').length === 0) s.aftermath += 1;
  checkEnd(s);
  if (s.status === 'active') log(s, 'flavour', flavour(s, rng));
}

/** Moves to the next combatant who can act, starting new rounds as needed. */
function advance(s: FightState, rng: Rng): void {
  if (s.turn) tickEffects(s, 'end', s.turn.id);
  s.turn = null;
  checkEnd(s);
  for (let guard = 0; guard < 500 && s.status === 'active'; guard++) {
    s.turnIndex += 1;
    if (s.turnIndex >= s.order.length) {
      newRound(s, rng);
      if (s.status !== 'active') return;
      s.turnIndex = 0;
    }
    const c = combatant(s, s.order[s.turnIndex]);
    if (!c || c.status !== 'up') continue;
    tickEffects(s, 'start', c.id);
    s.turn = { id: c.id, move: has(c, 'rooted') ? 0 : speedOf(c), acted: false, auto: 0 };
    return;
  }
}

/** Ends the fight when one side is out of it. */
function checkEnd(s: FightState): void {
  if (s.status !== 'active') return;
  const heroesUp = standing(s, 'hero');
  const heroesDown = s.combatants.filter((c) => c.side === 'hero' && c.status === 'down');
  if (heroesUp.length === 0) {
    s.status = heroesDown.length > 0 ? 'lost' : 'escaped';
    s.turn = null;
    log(s, 'info', s.status === 'lost' ? 'Every adventurer is down. The fight is lost.' : 'Everyone got away. The fight is over.');
    return;
  }
  if (standing(s, 'foe').length === 0 && (heroesDown.length === 0 || s.aftermath >= AFTERMATH_ROUNDS)) {
    s.status = 'won';
    s.turn = null;
    log(s, 'info', 'The fight is won.');
  }
}

function endTurnIfDone(s: FightState, rng: Rng): void {
  if (s.status !== 'active' || !s.turn) return;
  const c = currentActor(s);
  if (!c || c.status !== 'up' || (s.turn.acted && s.turn.move <= 0)) advance(s, rng);
}

// ---------------------------------------------------------------------------
// Player actions.

function needTarget(s: FightState, id: string | undefined): Combatant | null {
  return id ? combatant(s, id) : null;
}

function useAbility(c: Combatant, ability: AbilityId): string | null {
  const left = c.uses[ability];
  if (left === undefined) return 'unknown_ability';
  if (left <= 0) return 'no_uses_left';
  return null;
}

function heroActor(c: Combatant): Character {
  return c.char as Character;
}

/**
 * A player action for the adventurer whose turn it is. Every rule is checked
 * here; anything illegal is refused with an error and changes nothing.
 */
export function act(s: FightState, actorId: string, action: Action, map: BattleMap): ActResult {
  if (s.status !== 'active') return { ok: false, error: 'fight_over' };
  const me = combatant(s, actorId);
  if (!me || me.side !== 'hero') return { ok: false, error: 'not_in_fight' };
  if (!s.turn || s.turn.id !== actorId) return { ok: false, error: 'not_your_turn' };
  if (me.status !== 'up') return { ok: false, error: 'not_your_turn' };
  const rng = makeRng(s.rng);
  const result = perform(s, me, action, map, rng);
  if (result.ok) {
    checkEnd(s);
    if (action.a === 'end') advance(s, rng);
    else endTurnIfDone(s, rng);
    s.rng = rng.state();
  }
  return result;
}

function perform(s: FightState, me: Combatant, action: Action, map: BattleMap, rng: Rng): ActResult {
  const turn = s.turn as Turn;
  const char = heroActor(me);
  const ok: ActResult = { ok: true, itemChanges: [] };
  const needAction = (): string | null => (turn.acted ? 'already_acted' : null);

  switch (action.a) {
    case 'end':
      // An unused action is said in the log, so a skipped turn is never silent.
      if (!turn.acted) log(s, 'info', `${me.name} holds back and does nothing this turn.`);
      return ok;
    case 'move': {
      if (has(me, 'rooted') || turn.move <= 0) return { ok: false, error: 'no_movement_left' };
      if (!inArea(s, map, action.x, action.y)) return { ok: false, error: 'outside_fight' };
      if (action.x === me.x && action.y === me.y) return { ok: false, error: 'already_there' };
      const { stops } = moveOptions(s, me.id, map);
      const r = stops.get(tileKey(action.x, action.y));
      if (!r) return { ok: false, error: 'out_of_reach' };
      me.x = action.x;
      me.y = action.y;
      turn.move -= r.cost;
      return ok;
    }
    case 'attack': {
      const err = needAction();
      if (err) return { ok: false, error: err };
      const target = needTarget(s, action.target);
      if (!target || target.side !== 'foe' || target.status !== 'up') return { ok: false, error: 'invalid_target' };
      const weapon = equipped(char, 'weapon');
      const profile = weaponAttack(char, weapon, action.thrown === true);
      if (action.thrown && (!weapon || (weaponBase(weapon.base)?.thrown ?? 0) === 0)) return { ok: false, error: 'not_throwable' };
      if (!canReach(s, map, me, target, profile)) return { ok: false, error: profile.cat === 'melee' ? 'not_adjacent' : 'out_of_range' };
      turn.acted = true;
      resolveAttack(s, map, rng, me, target, profile, { label: `attacks with ${profile.name}` });
      if (action.thrown && weapon) {
        // A thrown weapon lands at the target's feet: it is gone from your hand for this fight.
        log(s, 'info', `${me.name} has to fetch the ${weapon.name.toLowerCase()} after the fight.`);
      }
      return ok;
    }
    case 'dash': {
      const err = needAction();
      if (err) return { ok: false, error: err };
      if (has(me, 'rooted')) return { ok: false, error: 'rooted' };
      turn.acted = true;
      turn.move += speedOf(me);
      log(s, 'action', `${me.name} dashes.`);
      return ok;
    }
    case 'brace': {
      const err = needAction();
      if (err) return { ok: false, error: err };
      turn.acted = true;
      addEffect(me, { k: 'braced', at: 'start', of: me.id, n: 1 });
      log(s, 'action', `${me.name} braces (+${BRACE_GUARD} Guard until their next turn).`);
      return ok;
    }
    case 'hide': {
      const err = needAction();
      if (err) return { ok: false, error: err };
      turn.acted = true;
      const mode: RollMode = adjacentEnemies(s, me).length > 0 ? 'disadvantage' : 'normal';
      if (check(s, rng, me, 'tries to hide (Agility, Stealth)', derived(char).checks.hide, DIFFICULTY.normal, mode)) {
        addEffect(me, { k: 'hidden', at: 'end', of: me.id, n: 2 });
      }
      return ok;
    }
    case 'help': {
      const err = needAction();
      if (err) return { ok: false, error: err };
      const t = needTarget(s, action.target);
      if (!t || t.side !== 'hero' || t.id === me.id || t.status !== 'up') return { ok: false, error: 'invalid_target' };
      if (chebyshev(me.x, me.y, t.x, t.y) > 1) return { ok: false, error: 'not_adjacent' };
      turn.acted = true;
      addEffect(t, { k: 'helped', at: 'end', of: t.id, n: 1 });
      log(s, 'action', `${me.name} helps ${t.name}: advantage on their next attack or check.`);
      return ok;
    }
    case 'stabilise': {
      const err = needAction();
      if (err) return { ok: false, error: err };
      const t = needTarget(s, action.target);
      if (!t || t.side !== 'hero' || t.status !== 'down') return { ok: false, error: 'invalid_target' };
      if (chebyshev(me.x, me.y, t.x, t.y) > 1) return { ok: false, error: 'not_adjacent' };
      const kit = char.items.find((i) => i.base === 'kit');
      if (!kit) return { ok: false, error: 'no_kit' };
      turn.acted = true;
      if (check(s, rng, me, `stabilises ${t.name} with a healer’s kit (Wits, Craft)`, derived(char).checks.stabilise, DIFFICULTY.normal, 'normal')) {
        char.items = char.items.filter((i) => i.id !== kit.id);
        heal(s, t, 1);
        ok.itemChanges.push({ k: 'consumed', id: kit.id });
      }
      return ok;
    }
    case 'flee': {
      const err = needAction();
      if (err) return { ok: false, error: err };
      turn.acted = true;
      const near = s.combatants.filter((o) => o.side === 'foe' && o.status === 'up' && chebyshev(o.x, o.y, me.x, me.y) <= 2);
      const adjacent = adjacentEnemies(s, me).length;
      const free = near.length === 0;
      if (free) log(s, 'action', `${me.name} slips away: no foe within 2 tiles.`);
      if (free || check(s, rng, me, 'tries to flee (Agility, Athletics)', derived(char).checks.flee, DIFFICULTY.normal, adjacent >= 2 ? 'disadvantage' : 'normal')) {
        me.status = 'fled';
        me.effects = [];
        log(s, 'info', `${me.name} has fled the fight.`);
      }
      return ok;
    }
    case 'item':
      return useItem(s, me, action, map, rng);
    case 'ability':
      return ability(s, me, action, map, rng);
  }
}

function useItem(s: FightState, me: Combatant, action: Extract<Action, { a: 'item' }>, _map: BattleMap, rng: Rng): ActResult {
  const turn = s.turn as Turn;
  const char = heroActor(me);
  if (turn.acted) return { ok: false, error: 'already_acted' };
  const item = char.items.find((i) => i.id === action.item);
  if (!item) return { ok: false, error: 'not_your_item' };
  const base = BASES[item.base];
  if (base.kind === 'potion') {
    const t = action.target ? combatant(s, action.target) : me;
    if (!t || t.side !== 'hero' || (t.status !== 'up' && t.status !== 'down')) return { ok: false, error: 'invalid_target' };
    if (chebyshev(me.x, me.y, t.x, t.y) > 1) return { ok: false, error: 'not_adjacent' };
    turn.acted = true;
    char.items = char.items.filter((i) => i.id !== item.id);
    const r = potionHeal(rng, item.rarity);
    const healed = heal(s, t, r.total);
    log(s, 'action', `${me.name} ${t === me ? 'drinks' : `pours into ${t.name}`} a ${item.name.toLowerCase()}: ${healed} HP back.`, [{ label: r.label, rolls: r.rolls, bonus: 0, total: r.total }]);
    return { ok: true, itemChanges: [{ k: 'consumed', id: item.id }] };
  }
  if (base.kind === 'weapon') {
    if (action.target !== undefined) return { ok: false, error: 'invalid_target' };
    if (item.slot === 'weapon') return { ok: false, error: 'already_equipped' };
    turn.acted = true;
    const changes: ItemChange[] = [];
    for (const other of char.items) {
      if (other.slot === 'weapon' || (base.twoHanded && other.slot === 'shield')) {
        other.slot = null;
        changes.push({ k: 'slot', id: other.id, slot: null });
      }
    }
    item.slot = 'weapon';
    changes.push({ k: 'slot', id: item.id, slot: 'weapon' });
    log(s, 'action', `${me.name} draws the ${item.name.toLowerCase()}.`);
    return { ok: true, itemChanges: changes };
  }
  if (base.kind === 'kit') return { ok: false, error: 'use_stabilise' };
  return { ok: false, error: 'not_usable' };
}

function ability(s: FightState, me: Combatant, action: Extract<Action, { a: 'ability' }>, map: BattleMap, rng: Rng): ActResult {
  const turn = s.turn as Turn;
  const char = heroActor(me);
  if (turn.acted) return { ok: false, error: 'already_acted' };
  const id = action.ability;
  const uerr = useAbility(me, id);
  if (uerr) return { ok: false, error: uerr };
  const power = abilityPower(char, id);
  const st = effectiveStats(char);
  const d = derived(char);
  const weapon = equipped(char, 'weapon');
  const ok: ActResult = { ok: true, itemChanges: [] };
  const spend = (): void => {
    turn.acted = true;
    me.uses[id] = (me.uses[id] ?? 1) - 1;
  };
  const foeTarget = (): Combatant | null => {
    const t = action.target ? combatant(s, action.target) : null;
    return t && t.side === 'foe' && t.status === 'up' ? t : null;
  };
  const tile = (): [number, number] | null => (action.x !== undefined && action.y !== undefined ? [action.x, action.y] : null);

  switch (id) {
    case 'challenge': {
      const t = foeTarget();
      if (!t) return { ok: false, error: 'invalid_target' };
      const profile = weaponAttack(char, weapon);
      if (profile.cat !== 'melee') return { ok: false, error: 'needs_melee_weapon' };
      if (!canReach(s, map, me, t, profile)) return { ok: false, error: 'not_adjacent' };
      spend();
      if (resolveAttack(s, map, rng, me, t, profile, { label: 'Challenge', flat: power.flat, dice: power.dice }) && t.status === 'up') {
        addEffect(t, { k: 'taunted', by: me.id, at: 'start', of: me.id, n: 1 });
        log(s, 'info', `${t.name} is taunted: it has to come for ${me.name}.`);
      }
      return ok;
    }
    case 'cleave': {
      const profile = weaponAttack(char, weapon);
      if (profile.cat !== 'melee') return { ok: false, error: 'needs_melee_weapon' };
      const targets = adjacentEnemies(s, me);
      if (targets.length === 0) return { ok: false, error: 'no_target' };
      spend();
      for (const t of targets) if (t.status === 'up') resolveAttack(s, map, rng, me, t, profile, { label: 'Cleave', flat: power.flat, dice: power.dice });
      return ok;
    }
    case 'second_wind': {
      if (me.hp >= me.maxHp) return { ok: false, error: 'already_full' };
      spend();
      const r = rollDamage(rng, [{ n: 1, d: 10 }, ...power.dice], char.level + power.flat + d.heal, false);
      const healed = heal(s, me, r.total);
      log(s, 'action', `${me.name} catches a second wind: ${healed} HP back.`, [{ label: diceText([{ n: 1, d: 10 }, ...power.dice], char.level + power.flat + d.heal), rolls: r.rolls, bonus: char.level + power.flat + d.heal, total: r.total }]);
      return ok;
    }
    case 'aimed_shot':
    case 'pin_down':
    case 'backstab': {
      const t = foeTarget();
      if (!t) return { ok: false, error: 'invalid_target' };
      let profile = weaponAttack(char, weapon);
      if (id === 'backstab' && profile.cat === 'melee' && chebyshev(me.x, me.y, t.x, t.y) > 1 && weapon && (weaponBase(weapon.base)?.thrown ?? 0) > 0) {
        profile = weaponAttack(char, weapon, true);
      }
      if (!canReach(s, map, me, t, profile)) return { ok: false, error: profile.cat === 'melee' ? 'not_adjacent' : 'out_of_range' };
      spend();
      if (id === 'aimed_shot') {
        resolveAttack(s, map, rng, me, t, profile, { label: 'Aimed Shot', hitBonus: 2, dice: [{ n: 1, d: 6 }, ...power.dice], flat: power.flat });
      } else if (id === 'pin_down') {
        if (resolveAttack(s, map, rng, me, t, profile, { label: 'Pin Down', dice: power.dice, flat: power.flat }) && t.status === 'up') {
          addEffect(t, { k: 'rooted', at: 'end', of: t.id, n: 1 });
          log(s, 'info', `${t.name} is pinned and cannot move on its next turn.`);
        }
      } else {
        resolveAttack(s, map, rng, me, t, profile, { label: 'Backstab', flat: power.flat, backstab: { strong: [{ n: 2, d: 6 }, ...power.dice], weak: [{ n: 1, d: 4 }, ...power.dice] } });
      }
      return ok;
    }
    case 'volley': {
      const at = tile();
      if (!at) return { ok: false, error: 'invalid_target' };
      const profile = weaponAttack(char, weapon);
      if (profile.cat !== 'ranged') return { ok: false, error: 'needs_ranged_weapon' };
      if (chebyshev(me.x, me.y, at[0], at[1]) > profile.range || !lineOfSight(map, me.x, me.y, at[0], at[1])) return { ok: false, error: 'out_of_range' };
      const targets = standing(s, 'foe')
        .filter((f) => chebyshev(f.x, f.y, at[0], at[1]) <= 1 && lineOfSight(map, me.x, me.y, f.x, f.y))
        .sort((a, b) => chebyshev(a.x, a.y, at[0], at[1]) - chebyshev(b.x, b.y, at[0], at[1]))
        .slice(0, 3);
      if (targets.length === 0) return { ok: false, error: 'no_target' };
      spend();
      for (const t of targets) resolveAttack(s, map, rng, me, t, profile, { label: 'Volley', flat: power.flat, dice: power.dice });
      return ok;
    }
    case 'vanish': {
      spend();
      addEffect(me, { k: 'hidden', at: 'end', of: me.id, n: 2 });
      turn.move += 2;
      log(s, 'action', `${me.name} vanishes.`);
      return ok;
    }
    case 'dirty_trick': {
      const t = foeTarget();
      if (!t) return { ok: false, error: 'invalid_target' };
      if (chebyshev(me.x, me.y, t.x, t.y) > 1) return { ok: false, error: 'not_adjacent' };
      spend();
      addEffect(t, { k: 'dazed', at: 'end', of: t.id, n: 1 });
      addEffect(me, { k: 'edge', at: 'end', of: me.id, n: 2 });
      log(s, 'action', `${me.name} throws grit in ${t.name}’s eyes.`);
      return ok;
    }
    case 'mend':
    case 'ward': {
      const t = action.target ? combatant(s, action.target) : me;
      if (!t || t.side !== 'hero') return { ok: false, error: 'invalid_target' };
      if (id === 'mend' ? t.status !== 'up' && t.status !== 'down' : t.status !== 'up') return { ok: false, error: 'invalid_target' };
      if (chebyshev(me.x, me.y, t.x, t.y) > (ABILITIES[id].range as number)) return { ok: false, error: 'out_of_range' };
      if (id === 'mend' && t.hp >= t.maxHp) return { ok: false, error: 'already_full' };
      spend();
      if (id === 'mend') {
        const flat = st.spirit + power.flat + d.heal;
        const dice = [{ n: 1, d: 8 }, ...power.dice];
        const r = rollDamage(rng, dice, flat, false);
        const healed = heal(s, t, r.total);
        log(s, 'action', `${me.name} mends ${t === me ? 'themself' : t.name}: ${healed} HP back.`, [{ label: diceText(dice, flat), rolls: r.rolls, bonus: flat, total: r.total }]);
      } else {
        addEffect(t, { k: 'warded', at: 'start', of: me.id, n: 2 });
        log(s, 'action', `${me.name} wards ${t === me ? 'themself' : t.name} (+${WARD_GUARD} Guard for 2 rounds).`);
      }
      return ok;
    }
    case 'smite':
    case 'frost_snare': {
      const t = foeTarget();
      if (!t) return { ok: false, error: 'invalid_target' };
      const profile = id === 'smite'
        ? spellAttack(char, 'Smite', 'spirit', [{ n: 2, d: 6 }, ...power.dice], ABILITIES.smite.range as number)
        : spellAttack(char, 'Frost Snare', 'wits', [{ n: 1, d: 6 }, ...power.dice], ABILITIES.frost_snare.range as number);
      profile.damage += power.flat;
      if (!canReach(s, map, me, t, profile)) return { ok: false, error: 'out_of_range' };
      spend();
      if (resolveAttack(s, map, rng, me, t, profile, { label: profile.name }) && id === 'frost_snare' && t.status === 'up') {
        addEffect(t, { k: 'rooted', at: 'end', of: t.id, n: 1 });
        log(s, 'info', `${t.name} is frozen to the spot.`);
      }
      return ok;
    }
    case 'burst': {
      const at = tile();
      if (!at) return { ok: false, error: 'invalid_target' };
      if (!inArea(s, map, at[0], at[1]) || chebyshev(me.x, me.y, at[0], at[1]) > (ABILITIES.burst.range as number) || !lineOfSight(map, me.x, me.y, at[0], at[1])) {
        return { ok: false, error: 'out_of_range' };
      }
      const caught = s.combatants.filter((c) => c.status === 'up' && chebyshev(c.x, c.y, at[0], at[1]) <= 1);
      if (!caught.some((c) => c.side === 'foe')) return { ok: false, error: 'no_target' };
      spend();
      const dice = [{ n: 2, d: 4 }, ...power.dice];
      const flat = st.wits + power.flat;
      const r = rollDamage(rng, dice, flat, false);
      log(s, 'action', `${me.name} lets loose a Burst: ${r.total} damage, half on a save against ${d.dc}.`, [{ label: diceText(dice, flat), rolls: r.rolls, bonus: flat, total: r.total }]);
      for (const c of caught) {
        const bonus = c.side === 'hero' ? derived(c.char as Character).save : monster(c).save;
        const sv = d20(rng, 'normal');
        const saved = sv.kept + bonus >= d.dc;
        let amount = saved ? Math.floor(r.total / 2) : r.total;
        if (c.side === 'hero') amount = amount > 0 ? Math.max(1, amount - derived(c.char as Character).soak) : 0;
        log(s, 'action', `${c.name} ${saved ? 'saves' : 'fails to save'}: ${amount} damage.`, [{ label: 'd20', rolls: sv.rolls, bonus, total: sv.kept + bonus, vs: d.dc, result: saved ? 'pass' : 'fail' }]);
        if (amount > 0) applyDamage(s, c, amount, me);
      }
      return ok;
    }
    case 'lay_on_hands': {
      const t = action.target ? combatant(s, action.target) : me;
      if (!t || t.side !== 'hero' || (t.status !== 'up' && t.status !== 'down')) return { ok: false, error: 'invalid_target' };
      if (chebyshev(me.x, me.y, t.x, t.y) > 1) return { ok: false, error: 'not_adjacent' };
      if (t.hp >= t.maxHp) return { ok: false, error: 'already_full' };
      const pool = me.uses.lay_on_hands ?? 0;
      // The pool pays for the healing; a heal bonus is a free extra on top.
      const spent = Math.min(pool, t.maxHp - t.hp);
      turn.acted = true;
      me.uses.lay_on_hands = pool - spent;
      char.pool = (char.pool ?? 0) + spent;
      const healed = heal(s, t, spent + d.heal);
      log(s, 'action', `${me.name} lays hands on ${t === me ? 'themself' : t.name}: ${healed} HP back (${me.uses.lay_on_hands} left in the pool).`);
      return ok;
    }
    case 'holy_strike': {
      const t = foeTarget();
      if (!t) return { ok: false, error: 'invalid_target' };
      const profile = weaponAttack(char, weapon);
      if (profile.cat !== 'melee') return { ok: false, error: 'needs_melee_weapon' };
      if (!canReach(s, map, me, t, profile)) return { ok: false, error: 'not_adjacent' };
      spend();
      resolveAttack(s, map, rng, me, t, profile, { label: 'Holy Strike', dice: [{ n: 2, d: 8 }, ...power.dice], flat: power.flat, bossDice: [{ n: 1, d: 8 }] });
      return ok;
    }
    case 'blink': {
      const at = tile();
      if (!at) return { ok: false, error: 'invalid_target' };
      if (!inArea(s, map, at[0], at[1]) || chebyshev(me.x, me.y, at[0], at[1]) > (ABILITIES.blink.range as number) || !lineOfSight(map, me.x, me.y, at[0], at[1])) {
        return { ok: false, error: 'out_of_range' };
      }
      if (!Number.isFinite(moveCostOf(map, at[0], at[1])) || blockedFor(s, me)(at[0], at[1]) !== null) return { ok: false, error: 'blocked' };
      spend();
      me.x = at[0];
      me.y = at[1];
      log(s, 'action', `${me.name} blinks across the field.`);
      return ok;
    }
  }
}

function moveCostOf(map: BattleMap, x: number, y: number): number {
  return moveCost(map.terrainAt(x, y));
}

// ---------------------------------------------------------------------------
// Latecomers.

/** An adventurer who arrives during a fight joins at the start of the next round. */
export function addLatecomer(s: FightState, h: HeroSpec, map: BattleMap): { ok: true } | { ok: false; error: string } {
  if (s.status !== 'active') return { ok: false, error: 'fight_over' };
  if (combatant(s, `h${h.advId}`)) return { ok: false, error: 'already_in_fight' };
  if (!inArea(s, map, h.x, h.y)) return { ok: false, error: 'too_far' };
  const rng = makeRng(s.rng);
  const c = heroCombatant(h, rng, s.round + 1);
  if (blockedFor(s, c)(h.x, h.y) !== null) return { ok: false, error: 'tile_taken' };
  s.combatants.push(c);
  s.pending.push(c.id);
  log(s, 'info', `${c.name} is coming to help, from the start of the next round.`);
  s.rng = rng.state();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Automated turns: monsters, and adventurers whose players have left.

/** What should play the current turn: the engine (monster or defend), or a waiting player. */
export function autoMode(s: FightState, isAbsent: (advId: number) => boolean): 'monster' | 'defend' | null {
  if (s.status !== 'active' || !s.turn) return null;
  const c = currentActor(s);
  if (!c) return null;
  if (c.side === 'foe') return 'monster';
  return isAbsent(c.advId as number) ? 'defend' : null;
}

/** Plays one visible step of an automated turn. Returns true when the turn has ended. */
export function autoStep(s: FightState, map: BattleMap, mode: 'monster' | 'defend'): boolean {
  if (s.status !== 'active' || !s.turn) return true;
  const rng = makeRng(s.rng);
  const c = currentActor(s) as Combatant;
  const turn = s.turn;
  const startTurnId = turn.id;
  if (mode === 'defend') defendStep(s, c, map, rng);
  else monsterStep(s, c, map, rng);
  turn.auto += 1;
  checkEnd(s);
  if (s.status === 'active' && s.turn && s.turn.id === startTurnId && turn.auto >= 2) advance(s, rng);
  s.rng = rng.state();
  return !s.turn || s.turn.id !== startTurnId;
}

/** Defend: hold position, attack anything adjacent (the weakest), otherwise brace. */
function defendStep(s: FightState, c: Combatant, map: BattleMap, rng: Rng): void {
  const turn = s.turn as Turn;
  if (turn.auto > 0) return;
  turn.acted = true;
  const char = heroActor(c);
  const foes = adjacentEnemies(s, c).sort((a, b) => a.hp - b.hp);
  if (foes.length > 0) {
    const weapon = equipped(char, 'weapon');
    let profile = weaponAttack(char, weapon);
    // A bow is still a club at arm's length: fall back to fists if a ranged weapon cannot reach.
    if (!canReach(s, map, c, foes[0], profile)) profile = weaponAttack(char, null);
    resolveAttack(s, map, rng, c, foes[0], profile, { label: `defends with ${profile.name}` });
    return;
  }
  addEffect(c, { k: 'braced', at: 'start', of: c.id, n: 1 });
  log(s, 'action', `${c.name} holds their ground and braces.`);
}

function pickTarget(s: FightState, c: Combatant, map: BattleMap): Combatant | null {
  const heroes = standing(s, 'hero');
  if (heroes.length === 0) return null;
  const taunt = has(c, 'taunted');
  if (taunt) {
    const t = combatant(s, taunt.by as string);
    if (t && t.status === 'up') return t;
  }
  const visible = heroes.filter((h) => !has(h, 'hidden'));
  const pool = visible.length ? visible : heroes;
  const dist = (h: Combatant): number => chebyshev(c.x, c.y, h.x, h.y);
  const m = monster(c);
  if (m.tactic === 'flank') {
    const engaged = pool.filter((h) => s.combatants.some((o) => o.side === 'foe' && o.id !== c.id && o.status === 'up' && chebyshev(o.x, o.y, h.x, h.y) === 1));
    if (engaged.length) return engaged.sort((a, b) => dist(a) - dist(b) || a.hp - b.hp)[0];
  }
  if (m.tactic === 'ranged') {
    const seen = pool.filter((h) => lineOfSight(map, c.x, c.y, h.x, h.y));
    if (seen.length) return seen.sort((a, b) => dist(a) - dist(b) || a.hp - b.hp)[0];
  }
  return pool.sort((a, b) => dist(a) - dist(b) || a.hp - b.hp)[0];
}

function fleeing(c: Combatant): boolean {
  const m = monster(c);
  return m.fleeAt > 0 && c.hp <= m.fleeAt * c.maxHp;
}

function minHeroDistance(s: FightState, x: number, y: number): number {
  let best = Infinity;
  for (const h of standing(s, 'hero')) best = Math.min(best, chebyshev(x, y, h.x, h.y));
  return best;
}

function monsterStep(s: FightState, c: Combatant, map: BattleMap, rng: Rng): void {
  const turn = s.turn as Turn;
  const m = monster(c);
  if (turn.auto === 0) {
    // Step 1: move.
    const target = pickTarget(s, c, map);
    if (!target) return;
    const { stops } = moveOptions(s, c.id, map);
    const tiles = [...stops.entries()].map(([k, r]) => ({ x: Math.floor(k / 2 ** 25) - 2 ** 24, y: (k % 2 ** 25) - 2 ** 24, cost: r.cost }));
    let dest: { x: number; y: number; cost: number } | null = null;
    if (fleeing(c)) {
      dest = tiles.sort((a, b) => minHeroDistance(s, b.x, b.y) - minHeroDistance(s, a.x, a.y) || a.cost - b.cost)[0] ?? null;
      if (dest && (dest.x !== c.x || dest.y !== c.y)) log(s, 'action', `${c.name} turns tail and runs.`);
    } else if (m.tactic === 'ranged') {
      const inRange = (t: { x: number; y: number }): boolean => chebyshev(t.x, t.y, target.x, target.y) <= m.range && lineOfSight(map, t.x, t.y, target.x, target.y);
      const crowded = minHeroDistance(s, c.x, c.y) <= 1;
      if (crowded || !inRange(c)) {
        const good = tiles.filter((t) => inRange(t) && minHeroDistance(s, t.x, t.y) >= 3);
        const ok = good.length ? good : tiles.filter((t) => inRange(t));
        dest = (ok.length ? ok : tiles).sort((a, b) => (ok.length ? a.cost - b.cost : chebyshev(a.x, a.y, target.x, target.y) - chebyshev(b.x, b.y, target.x, target.y)))[0] ?? null;
      }
    } else if (chebyshev(c.x, c.y, target.x, target.y) > 1) {
      const next = tiles.filter((t) => chebyshev(t.x, t.y, target.x, target.y) === 1);
      if (next.length) {
        // Flankers like the side opposite another foe already on the target.
        const ally = s.combatants.find((o) => o.side === 'foe' && o.id !== c.id && o.status === 'up' && chebyshev(o.x, o.y, target.x, target.y) === 1);
        const score = (t: { x: number; y: number; cost: number }): number =>
          t.cost + (m.tactic === 'flank' && ally ? -chebyshev(t.x, t.y, ally.x, ally.y) : 0);
        dest = next.sort((a, b) => score(a) - score(b))[0];
      } else {
        dest = tiles.sort((a, b) => chebyshev(a.x, a.y, target.x, target.y) - chebyshev(b.x, b.y, target.x, target.y) || a.cost - b.cost)[0] ?? null;
      }
    }
    if (dest && (dest.x !== c.x || dest.y !== c.y)) {
      c.x = dest.x;
      c.y = dest.y;
      turn.move -= dest.cost;
    }
    if (fleeing(c) && (minHeroDistance(s, c.x, c.y) >= MONSTER_ESCAPE_DISTANCE || chebyshev(c.x, c.y, s.cx, s.cy) >= s.radius - 1)) {
      c.status = 'fled';
      c.effects = [];
      log(s, 'info', `${c.name} has escaped.`);
    }
    return;
  }
  if (turn.auto === 1) {
    // Step 2: attack.
    turn.acted = true;
    if (fleeing(c)) return;
    const profile = monsterAttack(c);
    for (let i = 0; i < m.attacks; i++) {
      let target = pickTarget(s, c, map);
      if (target && !canReach(s, map, c, target, profile)) {
        target = standing(s, 'hero').find((h) => canReach(s, map, c, h, profile)) ?? null;
      }
      if (!target) break;
      resolveAttack(s, map, rng, c, target, profile, { label: profile.cat === 'ranged' ? 'shoots' : 'attacks' });
      if (s.status !== 'active') break;
    }
  }
}

// ---------------------------------------------------------------------------
// What the client needs to show the choices (no dice, nothing hidden).

/** Foes `id` could attack right now with its weapon (and thrown, if it can throw). */
export function attackTargets(s: FightState, id: string, map: BattleMap): string[] {
  const me = combatant(s, id);
  if (!me || me.side !== 'hero' || me.status !== 'up') return [];
  const char = heroActor(me);
  const weapon = equipped(char, 'weapon');
  const profiles = [weaponAttack(char, weapon)];
  if (weapon && (weaponBase(weapon.base)?.thrown ?? 0) > 0) profiles.push(weaponAttack(char, weapon, true));
  return standing(s, 'foe').filter((f) => profiles.some((p) => canReach(s, map, me, f, p))).map((f) => f.id);
}

/** Public view of a fight: everything except the dice generator. */
export function publicFight(s: FightState): Omit<FightState, 'rng'> {
  const { rng: _rng, ...rest } = s;
  return rest;
}

export { pathTo };
