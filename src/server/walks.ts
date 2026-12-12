// Phase 5a: Go walks the whole way (spec 5a item 3). A Go (from "What now",
// and the Travel buttons) to somewhere any distance off is walked in legs
// worked out here on the server, one bounded search at a time over the ground
// that is already made (the path finder's road costs make roads win where
// they help); each leg starts when the last one ends, so the land ahead is
// made as you go. It STOPS for: something hostile in sight coming at you, a
// happening on the road, a place coming into sight for the first time, an
// offer being made, and arriving. A stop leaves "Carry on" in "What now".
//
// Bounded: at most MAX_LEGS legs of at most LEG_TILES tiles, each one path
// search capped like a tap on the map (40k tiles), and a leg that gets no
// nearer ends the walk. Any new move order, a fight, a rest, a stop or a lost
// connection ends it the way any walk ends (Game.stopAdv).
import { SPECIES, viewRange } from '../rules/life.ts';
import { trainedSkills } from '../rules/character.ts';
import { bearing8, bearingWord, tilesBetween } from '../world/bearing.ts';
import { directionTarget } from '../world/direction.ts';
import { findPath } from '../world/pathfind.ts';
import { VISION } from '../world/tiles.ts';
import type { Adv, Game } from './game.ts';
import { longWhere, placePoint } from './whatnow.ts';
import type { Point } from './whatnow.ts';

/** Tiles per leg at most. */
export const LEG_TILES = 48;
/** Legs per Go at most (about 2,900 tiles). */
export const MAX_LEGS = 60;
/** The path search for one leg (the same cap as a tap on the map). */
const LEG_NODES = 40_000;
const ARRIVE_RANGE = 2; // game.ts ARRIVE_RANGE
const WALK_SPEED = 4; // game.ts WALK_SPEED
const TRAVEL_SPEED = 16; // game.ts TRAVEL_SPEED

interface Walk {
  key: string;
  label: string;
  legs: number;
  /** Tiles walked since this Go (or Carry on) started. */
  walked: number;
  /** The nearest the walk has come to its target (a leg must get nearer). */
  best: number;
  /** Roamers already stopped for (Carry on does not stop for them again). */
  ignore: Set<number>;
}

export interface Carry {
  key: string;
  /** Why it stopped, for the second line: "stopped: wolves coming". */
  reason: string;
  ignore: Set<number>;
}

export type GoResult = { ok: true; label: string; tiles: number } | { ok: false; error: string; message?: string };

export class Walks {
  private game: Game;
  private walks = new Map<number, Walk>();
  private carries = new Map<number, Carry>();

  constructor(game: Game) {
    this.game = game;
  }

  walking(advId: number): boolean {
    return this.walks.has(advId);
  }

  carryOf(advId: number): Carry | null {
    return this.carries.get(advId) ?? null;
  }

  /**
   * Where a Go key points for this adventurer, as they may know it: their
   * arc's current step, their own offer's place, a job of theirs to hand in, a
   * found place, or the walk they stopped. Null when it is not theirs or not
   * there any more.
   */
  pointOf(a: Adv, key: string): Point | null {
    const g = this.game;
    if (key === 'carry') {
      const c = this.carries.get(a.id);
      return c && c.key !== 'carry' ? this.pointOf(a, c.key) : null;
    }
    const m = /^(arc|offer|job|place):(.{1,64})$/.exec(key);
    if (!m) return null;
    const [, kind, ref] = m;
    if (kind === 'place') {
      const p = placePoint(g, ref, a);
      return p && p.found ? p : null;
    }
    const id = /^[0-9]{1,12}$/.test(ref) ? Number(ref) : null;
    if (id === null) return null;
    if (kind === 'arc') {
      const arc = g.arcs.activeOf(a.id).find((x) => x.id === id);
      return arc ? g.arcs.stepPoint(arc, a) : null;
    }
    if (kind === 'offer') {
      const arc = g.arcs.waitingOffers(a.id).find((x) => x.id === id);
      return arc ? g.arcs.offerPoint(arc, a) : null;
    }
    const t = g.jobs.list(a.id).find((x) => x.id === id);
    return t ? placePoint(g, g.jobs.readiness(a, t).at, a) : null;
  }

  /** Go: walk the whole way to where a key points. Replaces any walk under way. */
  go(advId: number, keyRaw: unknown): GoResult {
    const a = this.game.adv(advId);
    if (!a) return { ok: false, error: 'unknown_adventurer' };
    if (typeof keyRaw !== 'string' || keyRaw.length > 80) return { ok: false, error: 'no_target' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (a.plane !== 'world') return { ok: false, error: 'in_dungeon' };
    const carry = keyRaw === 'carry' ? this.carries.get(a.id) : null;
    const key = carry ? carry.key : keyRaw;
    const p = this.pointOf(a, key);
    if (!p) return { ok: false, error: keyRaw.startsWith('place:') ? 'unknown_place' : 'no_target', message: 'That is not somewhere you can walk to just now.' };
    // A new order: whatever walk was under way ends here (without leaving a Carry on behind).
    this.walks.delete(a.id);
    this.carries.delete(a.id);
    const w: Walk = { key, label: p.name, legs: 0, walked: 0, best: Infinity, ignore: carry ? carry.ignore : new Set() };
    if (this.arrived(a, p)) {
      this.game.notice(a.playerId, `You are at ${p.name}`);
      this.game.whatNow.refresh(a.id);
      return { ok: true, label: p.name, tiles: 0 };
    }
    this.walks.set(a.id, w);
    const leg = this.leg(a, w, p);
    if (leg !== 'started') {
      this.walks.delete(a.id);
      return { ok: false, error: 'unreachable', message: `No way towards ${p.name} from here just now.` };
    }
    this.game.dm.addLine([a], 'system', null, `Walking to ${p.name}, ${longWhere(a, p)}.`, null);
    this.game.whatNow.refresh(a.id);
    return { ok: true, label: p.name, tiles: tilesBetween(a, p) };
  }

  private arrived(a: Adv, p: Point): boolean {
    const d = tilesBetween(a, p);
    if (p.placeId === null) return d <= 1;
    return d <= ARRIVE_RANGE || this.game.localPlace(a)?.id === p.placeId;
  }

  /** Starts the next leg. 'stuck' when no way on gets any nearer. */
  private leg(a: Adv, w: Walk, p: Point): 'started' | 'stuck' {
    if (w.legs >= MAX_LEGS) return 'stuck';
    w.legs++;
    const terrainAt = this.game.terrainAt;
    const d = tilesBetween(a, p);
    let path: Array<[number, number]> | null = null;
    let whole = false;
    if (d <= LEG_TILES) {
      path = findPath(terrainAt, a.x, a.y, p.x, p.y, { maxNodes: LEG_NODES, greed: 2 });
      whole = path !== null;
    }
    if (!path) {
      // As far towards it as the made ground allows (one bounded search), then a path there.
      const { target } = directionTarget(terrainAt, a.x, a.y, p.x - a.x, p.y - a.y, Math.min(d, LEG_TILES));
      if (target) path = findPath(terrainAt, a.x, a.y, target[0], target[1], { maxNodes: LEG_NODES });
    }
    if (!path || path.length === 0) return 'stuck';
    // Somewhere nobody has found: the client is never sent its tile from afar (it stops short; the last stretch is in sight).
    if (whole && !p.found && path.length > VISION * 2) path = path.slice(0, path.length - VISION);
    const [ex, ey] = path[path.length - 1];
    const left = tilesBetween({ x: ex, y: ey }, p);
    if (left >= w.best) return 'stuck';
    w.best = left;
    this.game.walkPath(a, path, p.found && p.placeId !== null ? TRAVEL_SPEED : WALK_SPEED, whole && p.found ? p.placeId : null);
    return 'started';
  }

  /** From the game tick: a leg ended by walking it out. Arrived, the next leg, or stuck. */
  onPathEnd(a: Adv): void {
    const w = this.walks.get(a.id);
    if (!w) return;
    const p = this.pointOf(a, w.key);
    if (!p) {
      this.walks.delete(a.id);
      this.game.whatNow.refresh(a.id);
      return;
    }
    if (this.arrived(a, p)) {
      this.walks.delete(a.id);
      this.game.notice(a.playerId, `You are at ${p.name}`);
      this.game.whatNow.refresh(a.id);
      return;
    }
    if (this.leg(a, w, p) === 'stuck') this.halt(a, `no way on towards ${p.name} from here`, 'Stopped: no way on', 'no way on');
  }

  /** From each step of a walk: count it, and stop for anything hostile in sight coming at you. */
  onStep(a: Adv): void {
    const w = this.walks.get(a.id);
    if (!w || !a.char) return;
    w.walked++;
    const see = viewRange({ ranger: a.char.calling === 'ranger', notice: trainedSkills(a.char).includes('notice') }).see;
    for (const e of this.game.life.sim.entities.values()) {
      const def = SPECIES[e.kind];
      if (!def.hostile || e.target !== a.id || w.ignore.has(e.id)) continue;
      const d = tilesBetween(a, e);
      if (d > see) continue;
      w.ignore.add(e.id);
      const label = e.bandId !== null ? e.name : def.label;
      const n = e.foes.length;
      const who = n > 1 && !/^(a|an|the|something) /.test(label) ? `${n} ${label}` : label;
      const plural = n > 1 || /s$/.test(label);
      const b = bearing8(e.x - a.x, e.y - a.y);
      this.halt(a, `${who} ${plural ? 'are' : 'is'} coming at you${b ? ` from the ${bearingWord(b)}` : ''}, ${d} tile${d === 1 ? '' : 's'} off`, `Stopped: ${label} coming`, `stopped: ${label} coming`);
      return;
    }
  }

  /** From the reveal: a place came into this adventurer's sight for the first time. */
  onSight(a: Adv, placeId: string): void {
    const w = this.walks.get(a.id);
    if (!w || w.key === `place:${placeId}`) return;
    const target = this.pointOf(a, w.key);
    if (target?.placeId === placeId) return;
    const p = placePoint(this.game, placeId, a);
    if (!p) return;
    this.halt(a, `${p.name} comes into sight, ${longWhere(a, p)}`, `Stopped: ${p.name} in sight`, `stopped: ${p.name} in sight`);
  }

  /** From the happenings: one opened on the road, or one placed off the way ahead. */
  onHappening(a: Adv, title: string, onTheWay: boolean): void {
    if (!this.walks.has(a.id) || onTheWay) return;
    this.halt(a, title.replace(/\.$/, ''), `Stopped: ${title.replace(/\.$/, '')}`, 'stopped on the road');
  }

  /** From the arcs: an offer was just made (its card is in the story; no banner for an offer). */
  onOffer(a: Adv): void {
    if (!this.walks.has(a.id)) return;
    this.halt(a, 'something is offered to you', null, 'stopped: an offer');
  }

  /**
   * Stops a walk for a reason: a short line in the story, the reason on the
   * map's banner (never for an offer), and Carry on in "What now".
   */
  private halt(a: Adv, why: string, banner: string | null, reason: string): void {
    const w = this.walks.get(a.id);
    if (!w) return;
    this.walks.delete(a.id);
    this.carries.set(a.id, { key: w.key, reason, ignore: w.ignore });
    this.game.stopAdv(a);
    this.game.dm.addLine([a], 'system', `Stopped after ${w.walked} tile${w.walked === 1 ? '' : 's'}`, `${why.charAt(0).toUpperCase()}${why.slice(1)}.`, null, { card: 'stopped', arcId: null });
    if (banner) this.game.notice(a.playerId, banner);
    this.game.whatNow.refresh(a.id);
  }

  /**
   * The walk ended some other way: a fight, a rest, Stop, a lost connection
   * (Game.stopAdv). It can be carried on later from "What now".
   */
  interrupted(a: Adv): void {
    const w = this.walks.get(a.id);
    if (!w) return;
    this.walks.delete(a.id);
    this.carries.set(a.id, { key: w.key, reason: 'stopped on the way', ignore: w.ignore });
  }

  /** A new move order from the player or the DM: any walk and any Carry on are gone. */
  cancel(a: Adv): void {
    this.walks.delete(a.id);
    this.carries.delete(a.id);
  }
}
