// Phase 3b: life on the map. Things you can see, simulated only near
// adventurers (lazily, like chunks) and run by these rules, never by the AI.
// They replace the invisible random encounter roll in the open world:
// encounters now come from things you can see coming (Nick, 6 Dec 2026).
//
// Temperaments by kind (Nick): wolves and bandits stalk and chase if they
// spot you; deer and some beasts flee; undead and cultists guard a spot; big
// things ignore you unless you get close. Road folk (travellers, merchants,
// patrols, pilgrims) walk the roads and can be talked to.
//
// Spotting uses the check rules: sneaking (Agility, Stealth, Rogue) makes you
// harder to spot (a shorter sight range, and an Agility (Stealth) check the
// first time something could see you halves it again), and Ranger tracking
// or Notice spots them earlier (you see them from further away; Rangers also
// see tracks). Pure: the caller supplies the world, the dice and the clock.
import { chebyshev } from './battlemap.ts';
import type { Rng } from './dice.ts';
import { pick } from './dice.ts';
import type { FoeSpec } from './monsters.ts';
import { MONSTERS, bandFor, bandGroups, scaledHp } from './monsters.ts';
import { isWalkable } from '../world/tiles.ts';
import {
  BIG_CLOSE,
  ENTITY_DESPAWN,
  ENTITY_MAX,
  ENTITY_SPAWN_EVERY_MS,
  ENTITY_SPAWN_MAX,
  ENTITY_SPAWN_MIN,
  ENTITY_TARGET,
  ENTITY_TARGET_RADIUS,
  ENTITY_VIEW,
  GUARD_LEASH,
  NOTICE_VIEW_BONUS,
  RANGER_TRACKS,
  RANGER_VIEW_BONUS,
  ROAD_FOLK_SHARE,
  SITE_GUARD_CHANCE,
  SNEAK_MAX,
  WILD_BIG_SHARE,
  WILD_HOSTILE_SHARE,
} from './tuning.ts';

export type Temper = 'chase' | 'flee' | 'guard' | 'ignore' | 'peaceful';

export type EntityKind =
  | 'traveller' | 'merchant' | 'patrol' | 'pilgrim'
  | 'deer' | 'boar' | 'bear'
  | 'wolves' | 'vermin' | 'goblins' | 'bandits' | 'raiders' | 'undead' | 'cultists' | 'brutes' | 'hags'
  | 'band';

export interface SpeciesDef {
  temper: Temper;
  /** What a player sees on tap: "Wolves", "a merchant". */
  label: string;
  hostile: boolean;
  /** Tiles at which it notices an adventurer who is not sneaking. */
  sight: number;
  /** Tiles a second when it moves with purpose (chasing, fleeing, walking a road). */
  speed: number;
  /** The difficulty of the Agility (Stealth) check to slip past its first look. */
  awareness: number;
}

/**
 * Speeds are against an adventurer's 4 tiles a second: most hunters are a
 * little slower, so a player who sees them coming can choose to get away;
 * wolves are a little faster but see less far.
 */
export const SPECIES: Record<EntityKind, SpeciesDef> = {
  traveller: { temper: 'peaceful', label: 'a traveller', hostile: false, sight: 0, speed: 1.5, awareness: 0 },
  merchant: { temper: 'peaceful', label: 'a merchant with a mule', hostile: false, sight: 0, speed: 1.2, awareness: 0 },
  patrol: { temper: 'peaceful', label: 'a patrol', hostile: false, sight: 0, speed: 1.8, awareness: 0 },
  pilgrim: { temper: 'peaceful', label: 'a pilgrim', hostile: false, sight: 0, speed: 1.0, awareness: 0 },
  deer: { temper: 'flee', label: 'deer', hostile: false, sight: 8, speed: 5, awareness: 12 },
  boar: { temper: 'ignore', label: 'a wild boar', hostile: true, sight: BIG_CLOSE, speed: 3, awareness: 8 },
  bear: { temper: 'ignore', label: 'a bear', hostile: true, sight: BIG_CLOSE, speed: 3, awareness: 8 },
  wolves: { temper: 'chase', label: 'wolves', hostile: true, sight: 7, speed: 4.5, awareness: 12 },
  vermin: { temper: 'chase', label: 'rats', hostile: true, sight: 5, speed: 3.5, awareness: 8 },
  goblins: { temper: 'chase', label: 'goblins', hostile: true, sight: 8, speed: 3.5, awareness: 12 },
  bandits: { temper: 'chase', label: 'bandits', hostile: true, sight: 9, speed: 3.5, awareness: 12 },
  raiders: { temper: 'chase', label: 'orc raiders', hostile: true, sight: 9, speed: 3.5, awareness: 12 },
  undead: { temper: 'guard', label: 'the restless dead', hostile: true, sight: 6, speed: 3, awareness: 8 },
  cultists: { temper: 'guard', label: 'cultists', hostile: true, sight: 7, speed: 3.5, awareness: 12 },
  brutes: { temper: 'ignore', label: 'something huge', hostile: true, sight: BIG_CLOSE, speed: 3, awareness: 8 },
  hags: { temper: 'guard', label: 'fen hags', hostile: true, sight: 7, speed: 3, awareness: 16 },
  band: { temper: 'chase', label: 'a war band', hostile: true, sight: 10, speed: 3.5, awareness: 16 },
};

export const ROAD_FOLK: readonly EntityKind[] = ['traveller', 'merchant', 'patrol', 'pilgrim'];

/** Sorts one of the old encounter groups into a kind of roamer (one source: monsters.ts GROUPS). */
export function classifyGroup(group: readonly string[]): EntityKind {
  const has = (...ids: string[]): boolean => group.some((g) => ids.includes(g));
  if (has('ghoul', 'ghast', 'wight')) return 'undead';
  if (has('hag')) return 'hags';
  if (has('ogre') || (group.length === 1 && group[0] === 'bear')) return 'brutes';
  if (has('wolf', 'warg', 'hound', 'bear')) return 'wolves';
  if (has('orc', 'bowman')) return 'raiders';
  if (has('thug', 'archer')) return 'bandits';
  if (has('goblin', 'slinger')) return 'goblins';
  return 'vermin';
}

function foes(kinds: readonly string[], danger: number): FoeSpec[] {
  return kinds.map((kind) => ({ kind, maxHp: scaledHp(MONSTERS[kind], danger) }));
}

/** The groups of a band, by roamer kind. */
export function groupsByKind(danger: number): Map<EntityKind, Array<readonly string[]>> {
  const out = new Map<EntityKind, Array<readonly string[]>>();
  for (const g of bandGroups(bandFor(danger))) {
    const k = classifyGroup(g);
    out.set(k, [...(out.get(k) ?? []), g]);
  }
  return out;
}

/** The fighters a roamer of this kind brings at this danger. Empty for the harmless. */
export function roamerFoes(rng: Rng, kind: EntityKind, danger: number): FoeSpec[] {
  const band = bandFor(danger);
  if (kind === 'boar') return foes(band >= 3 ? ['cavebear'] : ['boar'], danger);
  if (kind === 'bear') return foes(band >= 5 ? ['bear'] : band >= 3 ? ['cavebear'] : ['boar', 'boar'], danger);
  if (kind === 'cultists') return foes(band >= 3 ? ['cultist', 'cultist', 'cultist'] : band >= 2 ? ['cultist', 'cultist'] : ['cultist'], danger);
  const groups = groupsByKind(danger).get(kind);
  if (!groups || !SPECIES[kind].hostile) return [];
  return foes(pick(rng, groups), danger);
}

/** What a site holds by way of a guardian, when it has one today. */
export const SITE_GUARDIANS: Record<string, EntityKind> = { cave: 'bear', stones: 'cultists', gallows: 'undead', wreck: 'undead' };

/** Whether a site has a guardian on this day: deterministic, so every look agrees. */
export function siteGuarded(seed: number, siteId: string, day: number): boolean {
  let h = (seed ^ Math.imul(day, 2654435761)) >>> 0;
  for (let i = 0; i < siteId.length; i++) h = Math.imul(h ^ siteId.charCodeAt(i), 16777619) >>> 0;
  return (h % 1000) / 1000 < SITE_GUARD_CHANCE;
}

// ---------------------------------------------------------------------------
// Spotting.

export interface Sneaker {
  agility: number;
  stealth: boolean;
  rogue: boolean;
  survival: boolean;
}

/**
 * How many tiles sneaking takes off a roamer's sight: half your Agility,
 * +1 trained in Stealth, +1 a Rogue, +1 trained in Survival (you keep out of
 * the way), at most SNEAK_MAX.
 */
export function sneakBonus(s: Sneaker): number {
  return Math.min(SNEAK_MAX, Math.floor(s.agility / 2) + (s.stealth ? 1 : 0) + (s.rogue ? 1 : 0) + (s.survival ? 1 : 0));
}

/** The range at which a roamer notices you: its sight less your sneaking, halved if you slipped past its first look. Never below 1. */
export function spotRange(def: SpeciesDef, sneak: number, slipped: boolean): number {
  const r = Math.max(1, def.sight - sneak);
  return slipped ? Math.max(1, Math.floor(r / 2)) : r;
}

/** How far away you see roamers (and, for Rangers, their tracks). */
export function viewRange(s: { ranger: boolean; notice: boolean }): { see: number; tracks: number } {
  const see = ENTITY_VIEW + (s.ranger ? RANGER_VIEW_BONUS : 0) + (s.notice ? NOTICE_VIEW_BONUS : 0);
  return { see, tracks: s.ranger ? see + RANGER_TRACKS : 0 };
}

// ---------------------------------------------------------------------------
// Decisions.

export interface Entity {
  id: number;
  kind: EntityKind;
  name: string;
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  foes: FoeSpec[];
  danger: number;
  /** A road folk's direction of travel along the road. */
  dirX: number;
  dirY: number;
  nextAt: number;
  target: number | null;
  /** Adventurers who slipped past (true) or failed (false) this roamer's first look. */
  looked: Map<number, boolean>;
  /** Set when an NPC row exists for it (road folk someone talked to). */
  npcId: number | null;
  bandId: number | null;
  siteId: string | null;
  bornAt: number;
  /** Peaceful folk stop to talk while someone stands beside them. */
  pausedUntil: number;
}

export interface LifeAdv {
  id: number;
  x: number;
  y: number;
  /** Created, overworld, online, not in a fight, not resting in town: can be met. */
  active: boolean;
  /** Talked down or just out of a fight or a town: hostile roamers leave them be. */
  calm: boolean;
  sneak: number;
  see: number;
}

export interface LifeWorld {
  terrainAt(x: number, y: number): number;
  /** Settlement or hamlet grounds: hostile roamers never enter or appear there. */
  isTown(x: number, y: number): boolean;
  danger(x: number, y: number): number;
  isRoad(x: number, y: number): boolean;
  /** Phase 4b: the region's roads from the nightly tick (-1 patrolled, 0 as usual, 1 or 2 dangerous). */
  roadDanger?(x: number, y: number): number;
}

/** Phase 4b: on a dangerous road, the chance a road spawn is robbers instead of folk, per step of danger. */
export const ROAD_ROBBERS_PER_STEP = 0.25;

/** What a roamer decides to do this step, given who is about. */
export type Decision = { k: 'move'; x: number; y: number } | { k: 'contact'; advId: number } | { k: 'pause' } | { k: 'idle' };

const STEPS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

function canStand(w: LifeWorld, e: Entity, x: number, y: number): boolean {
  if (!isWalkable(w.terrainAt(x, y))) return false;
  return !(SPECIES[e.kind].hostile || SPECIES[e.kind].temper === 'flee') || !w.isTown(x, y);
}

/** One step towards (sign +1) or away from (sign -1) a point, sliding round obstacles. Null if boxed in. */
export function stepToward(w: LifeWorld, e: Entity, tx: number, ty: number, sign: 1 | -1): [number, number] | null {
  let best: [number, number] | null = null;
  let bestScore = Infinity;
  const now = Math.hypot(tx - e.x, ty - e.y);
  for (const [dx, dy] of STEPS) {
    const x = e.x + dx;
    const y = e.y + dy;
    if (!canStand(w, e, x, y)) continue;
    const d = Math.hypot(tx - x, ty - y);
    const score = sign > 0 ? d : -d;
    if (score < bestScore) {
      bestScore = score;
      best = [x, y];
    }
  }
  if (!best) return null;
  // Never a step that makes things worse for its purpose (no dithering on the spot).
  const d = Math.hypot(tx - best[0], ty - best[1]);
  if (sign > 0 ? d > now + 0.01 : d < now - 0.01) return null;
  return best;
}

function wander(rng: Rng, w: LifeWorld, e: Entity, leash: number): Decision {
  if (rng.next() < 0.5) return { k: 'idle' };
  const [dx, dy] = STEPS[Math.floor(rng.next() * STEPS.length)];
  const x = e.x + dx;
  const y = e.y + dy;
  if (!canStand(w, e, x, y) || Math.hypot(x - e.homeX, y - e.homeY) > leash) return { k: 'idle' };
  return { k: 'move', x, y };
}

/** Road folk follow the road they are on, turning back at its ends. */
function walkRoad(rng: Rng, w: LifeWorld, e: Entity): Decision {
  const options: Array<[number, number]> = [];
  for (const [dx, dy] of STEPS.slice(0, 4)) if (w.isRoad(e.x + dx, e.y + dy) && isWalkable(w.terrainAt(e.x + dx, e.y + dy))) options.push([dx, dy]);
  if (!options.length) return wander(rng, w, e, 6);
  const ahead = options.filter(([dx, dy]) => !(dx === -e.dirX && dy === -e.dirY));
  const pickFrom = ahead.length ? ahead : options;
  const straight = pickFrom.find(([dx, dy]) => dx === e.dirX && dy === e.dirY);
  const [dx, dy] = straight && rng.next() < 0.85 ? straight : pickFrom[Math.floor(rng.next() * pickFrom.length)];
  e.dirX = dx;
  e.dirY = dy;
  return { k: 'move', x: e.x + dx, y: e.y + dy };
}

/**
 * What one roamer does now. `slipCheck` is asked the first time an adventurer
 * comes within the roamer's plain sight (an Agility (Stealth) check against
 * its awareness); the answer is remembered for this roamer's life.
 */
export function decide(rng: Rng, w: LifeWorld, e: Entity, advs: readonly LifeAdv[], slipCheck: (advId: number, dc: number) => boolean): Decision {
  const def = SPECIES[e.kind];
  if (def.temper === 'peaceful') {
    if (advs.some((a) => a.active && chebyshev(a.x, a.y, e.x, e.y) <= 1)) return { k: 'pause' };
    return walkRoad(rng, w, e);
  }
  // Who it can see.
  let nearest: LifeAdv | null = null;
  let nearestD = Infinity;
  for (const a of advs) {
    if (!a.active) continue;
    const d = chebyshev(a.x, a.y, e.x, e.y);
    if (d > def.sight) continue;
    if (def.hostile && (a.calm || w.isTown(a.x, a.y))) continue;
    if (!e.looked.has(a.id)) e.looked.set(a.id, def.awareness > 0 ? slipCheck(a.id, def.awareness) : false);
    if (d > spotRange(def, a.sneak, e.looked.get(a.id) === true)) continue;
    if (d < nearestD) {
      nearest = a;
      nearestD = d;
    }
  }
  if (e.target !== null && (!nearest || nearest.id !== e.target)) {
    // Keep after a target already seen until it is well out of reach.
    const t = advs.find((a) => a.id === e.target && a.active && !(def.hostile && (a.calm || w.isTown(a.x, a.y))));
    if (t && chebyshev(t.x, t.y, e.x, e.y) <= def.sight * 2) {
      nearest = t;
      nearestD = chebyshev(t.x, t.y, e.x, e.y);
    } else e.target = null;
  }
  switch (def.temper) {
    case 'flee': {
      if (!nearest) return wander(rng, w, e, 12);
      const s = stepToward(w, e, nearest.x, nearest.y, -1);
      return s ? { k: 'move', x: s[0], y: s[1] } : { k: 'idle' };
    }
    case 'chase':
    case 'ignore': {
      if (!nearest) return wander(rng, w, e, def.temper === 'ignore' ? 10 : 16);
      e.target = nearest.id;
      if (nearestD <= 1) return { k: 'contact', advId: nearest.id };
      const s = stepToward(w, e, nearest.x, nearest.y, 1);
      return s ? { k: 'move', x: s[0], y: s[1] } : { k: 'idle' };
    }
    case 'guard': {
      const homeD = Math.hypot(e.x - e.homeX, e.y - e.homeY);
      if (nearest && Math.hypot(nearest.x - e.homeX, nearest.y - e.homeY) <= GUARD_LEASH + 1) {
        e.target = nearest.id;
        if (nearestD <= 1) return { k: 'contact', advId: nearest.id };
        const s = stepToward(w, e, nearest.x, nearest.y, 1);
        return s ? { k: 'move', x: s[0], y: s[1] } : { k: 'idle' };
      }
      e.target = null;
      if (homeD > 1.5) {
        const s = stepToward(w, e, e.homeX, e.homeY, 1);
        return s ? { k: 'move', x: s[0], y: s[1] } : { k: 'idle' };
      }
      return wander(rng, w, e, 2);
    }
    default:
      return { k: 'idle' };
  }
}

/** Steps a second, by what it is doing: purposeful at its speed, otherwise an amble. */
export function stepMs(e: Entity, d: Decision): number {
  const def = SPECIES[e.kind];
  const purposeful = def.temper === 'peaceful' || e.target !== null || (def.temper === 'flee' && d.k === 'move');
  return Math.round(1000 / (purposeful ? def.speed : 1));
}

// ---------------------------------------------------------------------------
// The simulation: spawning near adventurers, despawning away from them, and
// stepping everyone. Server and measurement script run the same code.

export interface SpawnSource {
  /** Sites near a point that might hold a guardian today: [id, kind, x, y]. */
  guardians(x: number, y: number, r: number): Array<{ id: string; kind: string; x: number; y: number }>;
  /** Monster bands near a point (from the living world). */
  bands(x: number, y: number, r: number): Array<{ id: number; name: string; x: number; y: number; foes: FoeSpec[]; danger: number }>;
  /** Road folk names (template); `h` is a hash. */
  folkName(kind: EntityKind, h: number): string;
}

export type LifeEvent = { k: 'contact'; entity: Entity; advId: number } | { k: 'spawn'; entity: Entity } | { k: 'despawn'; entity: Entity };

export class LifeSim {
  entities = new Map<number, Entity>();
  private nextId = 1;
  private lastSpawn = new Map<number, number>();
  /** Site guardians already put out today ("siteId:day"), and the ones killed. */
  guardiansOut = new Set<string>();
  private guardianDay: number | null = null;
  rng: Rng;

  constructor(rng: Rng) {
    this.rng = rng;
  }

  /** One server tick. Returns what happened (contacts start fights in the caller). */
  tick(now: number, day: number, advs: readonly LifeAdv[], w: LifeWorld, src: SpawnSource, slipCheck: (advId: number, e: Entity, dc: number) => boolean): LifeEvent[] {
    const events: LifeEvent[] = [];
    const active = advs.filter((a) => a.active);
    // A new day: yesterday's guardians are forgotten (the set stays small).
    if (this.guardianDay !== day) {
      this.guardianDay = day;
      for (const k of [...this.guardiansOut]) if (!k.endsWith(`:${day}`)) this.guardiansOut.delete(k);
    }
    // Despawn what nobody is near.
    for (const e of [...this.entities.values()]) {
      if (!advs.some((a) => chebyshev(a.x, a.y, e.x, e.y) <= ENTITY_DESPAWN)) {
        this.entities.delete(e.id);
        events.push({ k: 'despawn', entity: e });
      }
    }
    for (const a of active) this.spawnNear(now, day, a, w, src, events);
    // Step everyone due.
    for (const e of this.entities.values()) {
      if (now < e.nextAt) continue;
      const d = decide(this.rng, w, e, advs, (advId, dc) => slipCheck(advId, e, dc));
      if (d.k === 'contact') {
        events.push({ k: 'contact', entity: e, advId: d.advId });
        e.nextAt = now + 1000;
        continue;
      }
      if (d.k === 'pause') {
        e.pausedUntil = now + 4000;
        e.nextAt = now + 500;
        continue;
      }
      if (d.k === 'move' && !this.occupied(d.x, d.y, e.id)) {
        e.x = d.x;
        e.y = d.y;
      }
      e.nextAt = now + stepMs(e, d) * (0.85 + 0.3 * this.rng.next());
    }
    return events;
  }

  remove(id: number): Entity | null {
    const e = this.entities.get(id) ?? null;
    this.entities.delete(id);
    return e;
  }

  private occupied(x: number, y: number, self: number): boolean {
    for (const o of this.entities.values()) if (o.id !== self && o.x === x && o.y === y) return true;
    return false;
  }

  private make(now: number, kind: EntityKind, x: number, y: number, danger: number, name: string, extra: Partial<Entity> = {}): Entity {
    const e: Entity = {
      id: this.nextId++,
      kind,
      name,
      x,
      y,
      homeX: x,
      homeY: y,
      foes: SPECIES[kind].hostile ? roamerFoes(this.rng, kind, danger) : [],
      danger,
      dirX: 1,
      dirY: 0,
      nextAt: now + 300,
      target: null,
      looked: new Map(),
      npcId: null,
      bandId: null,
      siteId: null,
      bornAt: now,
      pausedUntil: 0,
      ...extra,
    };
    this.entities.set(e.id, e);
    return e;
  }

  /** Keeps each active adventurer's surroundings stocked, a little at a time, out of sight. */
  private spawnNear(now: number, day: number, a: LifeAdv, w: LifeWorld, src: SpawnSource, events: LifeEvent[]): void {
    // Bands and guardians first: they are where they are, not random.
    for (const b of src.bands(a.x, a.y, ENTITY_TARGET_RADIUS + 8)) {
      if ([...this.entities.values()].some((e) => e.bandId === b.id)) continue;
      if (this.entities.size >= ENTITY_MAX) return;
      // Where the band's march puts it, or the nearest open ground to that (never in a town).
      let at: [number, number] | null = null;
      for (let r = 0; r <= 4 && !at; r++) {
        for (let dy = -r; dy <= r && !at; dy++) for (let dx = -r; dx <= r && !at; dx++) {
          const x = b.x + dx;
          const y = b.y + dy;
          if (Math.max(Math.abs(dx), Math.abs(dy)) === r && isWalkable(w.terrainAt(x, y)) && !w.isTown(x, y) && !this.occupied(x, y, -1)) at = [x, y];
        }
      }
      if (!at) continue;
      events.push({ k: 'spawn', entity: this.make(now, 'band', at[0], at[1], b.danger, b.name, { bandId: b.id, foes: b.foes }) });
    }
    for (const s of src.guardians(a.x, a.y, ENTITY_TARGET_RADIUS)) {
      const key = `${s.id}:${day}`;
      if (this.guardiansOut.has(key)) continue;
      const kind = SITE_GUARDIANS[s.kind];
      if (!kind || this.entities.size >= ENTITY_MAX) continue;
      this.guardiansOut.add(key);
      const danger = w.danger(s.x, s.y);
      const e = this.make(now, kind, s.x, s.y, danger, SPECIES[kind].label, { siteId: s.id });
      // Guardians stay put whatever their kind usually does.
      events.push({ k: 'spawn', entity: e });
    }
    if (now - (this.lastSpawn.get(a.id) ?? 0) < ENTITY_SPAWN_EVERY_MS) return;
    this.lastSpawn.set(a.id, now);
    if (this.entities.size >= ENTITY_MAX) return;
    let near = 0;
    for (const e of this.entities.values()) if (chebyshev(e.x, e.y, a.x, a.y) <= ENTITY_TARGET_RADIUS) near++;
    if (near >= ENTITY_TARGET) return;
    // Road folk on a road in the ring when there is one (and the dice say so), else the wild.
    const wantRoad = this.rng.next() < ROAD_FOLK_SHARE;
    let fallback: [number, number] | null = null;
    for (let tries = 0; tries < (wantRoad ? 60 : 12); tries++) {
      const ang = this.rng.next() * Math.PI * 2;
      const d = ENTITY_SPAWN_MIN + this.rng.next() * (ENTITY_SPAWN_MAX - ENTITY_SPAWN_MIN);
      const x = Math.round(a.x + Math.cos(ang) * d);
      const y = Math.round(a.y + Math.sin(ang) * d);
      if (!isWalkable(w.terrainAt(x, y)) || w.isTown(x, y) || this.occupied(x, y, -1)) continue;
      const road = w.isRoad(x, y);
      if (wantRoad && road) {
        // Phase 4b: dangerous roads draw robbers, patrolled ones patrols (no extra dice on usual roads).
        const roads = w.roadDanger?.(x, y) ?? 0;
        if (roads > 0 && this.rng.next() < ROAD_ROBBERS_PER_STEP * roads) {
          const danger = w.danger(x, y);
          const kinds = [...groupsByKind(danger).keys()];
          const kind = kinds.includes('bandits') ? 'bandits' : kinds.length ? pick(this.rng, kinds) : 'wolves';
          events.push({ k: 'spawn', entity: this.make(now, kind, x, y, danger, SPECIES[kind].label) });
          return;
        }
        const kind = roads < 0 && this.rng.next() < 0.5 ? 'patrol' : pick(this.rng, ROAD_FOLK);
        events.push({ k: 'spawn', entity: this.make(now, kind, x, y, w.danger(x, y), src.folkName(kind, Math.floor(this.rng.next() * 2 ** 31))) });
        return;
      }
      if (!road) fallback ??= [x, y];
      if (!wantRoad && fallback) break;
    }
    if (!fallback) return;
    const [x, y] = fallback;
    const danger = w.danger(x, y);
    const kind = this.wildKind(danger);
    events.push({ k: 'spawn', entity: this.make(now, kind, x, y, danger, SPECIES[kind].label) });
  }

  /** What the wild holds at this danger: hunters, the dead, big beasts, or deer. */
  wildKind(danger: number): EntityKind {
    const r = this.rng.next();
    if (r < WILD_HOSTILE_SHARE) {
      const kinds = [...groupsByKind(danger).keys()];
      return kinds.length ? pick(this.rng, kinds) : 'wolves';
    }
    if (r < WILD_HOSTILE_SHARE + WILD_BIG_SHARE) return 'boar';
    return 'deer';
  }
}
