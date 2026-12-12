// Phase 5a: "What now?" (spec 5a items 2, 6, 7, 8). A short list, worked out
// from engine state only (no AI call), of the few things most worth doing
// next for one adventurer: carry on a stopped walk, the current step of an
// arc, an offer waiting, a job ready to hand in, a place found but not yet
// visited, monsters in sight, gathering here. Two to four lines, ranked by how
// immediate they are; never a backlog.
//
// ADVISORY, NEVER AUTHORITATIVE (Nick, 11 Dec 2026): the list is contextual
// memory, not the allowed actions. Nothing in the engine or the DM checks
// anything against it; typing something else always works as before. Its
// buttons only call the engine paths that already exist (accept an offer,
// gather, walk somewhere). Per adventurer: never another player's offers, and
// a place nobody has found is only ever described by kind and direction.
import { SPECIES, viewRange } from '../rules/life.ts';
import { trainedSkills } from '../rules/character.ts';
import { GATHER_NAMES } from '../rules/gather.ts';
import { BASES } from '../rules/items.ts';
import type { MaterialId } from '../rules/crafting.ts';
import { bearing8, bearingWord, tilesBetween } from '../world/bearing.ts';
import type { Bearing } from '../world/bearing.ts';
import type { Arc } from './arcs.ts';
import type { Adv, Game } from './game.ts';

// The same values as game.ts (ARRIVE_RANGE, WORLD), kept here so this module never imports the game at run time.
const ARRIVE_RANGE = 2;
const WORLD = 'world';

/** At most this many lines (spec 5a item 7: keep it small). */
export const WHAT_NOW_MAX = 4;
/** How often each online adventurer's list is looked at again (sent only when it changed). */
export const WHAT_NOW_EVERY_MS = 1000;
/** Places found but not visited count as "nearby" within this many tiles. */
const SITE_RANGE = 60;
const DAY = 86_400_000;

export type WhatNowKind = 'carry' | 'arc' | 'offer' | 'job' | 'site' | 'foes' | 'gather';

export interface WhatNowItem {
  /** What a Go or Accept button refers to: 'carry', 'arc:ID', 'offer:ID', 'job:ID', 'place:ID', 'foes', 'gather'. */
  key: string;
  kind: WhatNowKind;
  /** Human words from a fixed template: "The Whispering Oak is waiting for you". */
  headline: string;
  /** The small second line, mechanics and distance: "1 tile NW · offer, 2 days 21 h left". */
  detail: string;
  bearing: Bearing | null;
  tiles: number | null;
  /** The same bearing and distance in words, for the DM ("1 tile north-west"). */
  where: string | null;
  action: 'go' | 'accept' | 'gather' | 'arcs' | null;
  arcId: number | null;
}

/** A point something is at, told to one reader: a found place by name, an unfound one only in words. */
export interface Point {
  x: number;
  y: number;
  placeId: string | null;
  found: boolean;
  name: string;
}

/** A place as one reader may know it. */
export function placePoint(game: Game, placeId: string | null, from: { x: number; y: number }): Point | null {
  const p = placeId ? game.placeInfo(placeId) : null;
  if (!p) return null;
  return { x: p.x, y: p.y, placeId: p.id, found: p.discovered, name: p.discovered ? p.name : game.living.placeWords(p.id, from) };
}

/** Rough tiles for somewhere nobody has found: never the exact distance. */
function roughTiles(d: number): number {
  return d <= 10 ? d : Math.round(d / 5) * 5;
}

/** "1 tile NW", "14 SE", "about 30 N", "here". */
export function shortWhere(from: { x: number; y: number }, p: Point): string {
  const d = tilesBetween(from, p);
  const b = bearing8(p.x - from.x, p.y - from.y);
  if (d === 0 || b === null) return 'here';
  if (!p.found && d > 10) return `about ${roughTiles(d)} ${b}`;
  return d === 1 ? `1 tile ${b}` : `${d} ${b}`;
}

/** "1 tile north-west", "about 30 tiles north (not found yet)", "here". For the DM's context. */
export function longWhere(from: { x: number; y: number }, p: Point): string {
  const d = tilesBetween(from, p);
  const b = bearing8(p.x - from.x, p.y - from.y);
  if (d === 0 || b === null) return 'here';
  if (!p.found && d > 10) return `about ${roughTiles(d)} tiles ${bearingWord(b)}`;
  return `${d} tile${d === 1 ? '' : 's'} ${bearingWord(b)}`;
}

/** "2 days 21 h", "5 h", "40 min". */
export function leftText(ms: number): string {
  if (ms <= 60_000) return 'moments';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return `${d} day${d === 1 ? '' : 's'}${rest ? ` ${rest} h` : ''}`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const KIND_WORDS: Record<string, string> = {
  settlement: 'a town', hamlet: 'a hamlet', dungeon: 'a dungeon', ruin: 'a ruin', landmark: 'a landmark', farmstead: 'a farm', mill: 'a mill', camp: 'a camp',
  shrine: 'a shrine', watchtower: 'a watchtower', cave: 'a cave', wreck: 'a wreck', gallows: 'a gallows', stones: 'standing stones',
};

interface Cand {
  rank: number;
  item: WhatNowItem;
  placeId: string | null;
}

/**
 * Ranks candidates and keeps at most WHAT_NOW_MAX: per kind at most two arcs,
 * two offers, two jobs, one group of monsters, and one place to visit (two
 * when the list would otherwise be short). Pure.
 */
export function pickWhatNow(cands: ReadonlyArray<{ rank: number; item: WhatNowItem; placeId: string | null }>): WhatNowItem[] {
  const sorted = [...cands].sort((a, b) => a.rank - b.rank);
  const limits: Record<WhatNowKind, number> = { carry: 1, arc: 2, offer: 2, job: 2, site: 1, foes: 1, gather: 1 };
  const others = sorted.filter((c) => c.item.kind !== 'site').length;
  if (others < 2) limits.site = 2;
  const used = new Map<WhatNowKind, number>();
  const places = new Set<string>();
  const out: WhatNowItem[] = [];
  for (const c of sorted) {
    if (out.length >= WHAT_NOW_MAX) break;
    const n = used.get(c.item.kind) ?? 0;
    if (n >= limits[c.item.kind]) continue;
    // One line per place: an arc's target is not also "a place nearby".
    if (c.placeId && places.has(c.placeId)) continue;
    if (c.placeId) places.add(c.placeId);
    used.set(c.item.kind, n + 1);
    out.push(c.item);
  }
  return out;
}

export class WhatNow {
  private game: Game;
  private sent = new Map<number, string>();
  private lastRun = 0;

  constructor(game: Game) {
    this.game = game;
  }

  /** The list for one adventurer, now. Empty below ground, in a fight or before creation. */
  items(a: Adv): WhatNowItem[] {
    if (!a.char || a.plane !== WORLD || a.fightId !== null) return [];
    const cands: Cand[] = [];
    this.carry(a, cands);
    this.foes(a, cands);
    this.arcs(a, cands);
    this.offers(a, cands);
    this.jobs(a, cands);
    this.sites(a, cands);
    this.gather(a, cands);
    return pickWhatNow(cands);
  }

  private item(kind: WhatNowKind, key: string, headline: string, detail: string, from: { x: number; y: number }, p: Point | null, action: WhatNowItem['action'], arcId: number | null = null): WhatNowItem {
    const tiles = p ? tilesBetween(from, p) : null;
    return {
      key,
      kind,
      headline,
      detail,
      bearing: p ? bearing8(p.x - from.x, p.y - from.y) : null,
      tiles: p && tiles !== null ? (p.found ? tiles : roughTiles(tiles)) : null,
      where: p ? longWhere(from, p) : null,
      action,
      arcId,
    };
  }

  private carry(a: Adv, out: Cand[]): void {
    const c = this.game.walks.carryOf(a.id);
    if (!c) return;
    const p = this.game.walks.pointOf(a, c.key);
    if (!p) return;
    const left = shortWhere(a, p);
    out.push({ rank: 10, placeId: p.placeId, item: this.item('carry', 'carry', `Carry on: ${p.name}`, `${left} · ${c.reason}`, a, p, 'go') });
  }

  private foes(a: Adv, out: Cand[]): void {
    const c = a.char;
    if (!c) return;
    const see = viewRange({ ranger: c.calling === 'ranger', notice: trainedSkills(c).includes('notice') }).see;
    let best: { e: { id: number; x: number; y: number; kind: string; name: string; bandId: number | null; foes: unknown[]; target: number | null }; d: number } | null = null;
    for (const e of this.game.life.sim.entities.values()) {
      const def = SPECIES[e.kind];
      if (!def.hostile) continue;
      const d = tilesBetween(a, e);
      if (d > see) continue;
      const coming = e.target === a.id;
      // The one coming at you wins over a nearer one that is not.
      if (!best || (coming && best.e.target !== a.id) || (coming === (best.e.target === a.id) && d < best.d)) best = { e, d };
    }
    if (!best) return;
    const e = best.e;
    const coming = e.target === a.id;
    const label = e.bandId !== null ? e.name : SPECIES[e.kind as keyof typeof SPECIES].label;
    const b = bearing8(e.x - a.x, e.y - a.y);
    const count = e.foes.length;
    const head = b ? `${cap(label)} ${bearingWord(b)} of you` : `${cap(label)} right here`;
    const detail = `${count > 1 ? `${count} of them, ` : ''}${best.d} tile${best.d === 1 ? '' : 's'} · ${coming ? 'coming at you' : 'not coming your way yet'}`;
    out.push({ rank: coming ? 15 : 60, placeId: null, item: this.item('foes', 'foes', head, detail, a, { x: e.x, y: e.y, placeId: null, found: true, name: label }, null) });
  }

  private arcs(a: Adv, out: Cand[]): void {
    const now = this.game.ctx.clock().getTime();
    for (const arc of this.game.arcs.activeOf(a.id)) {
      const b = arc.beats[arc.beatIndex];
      if (!b) continue;
      const step = `step ${arc.beatIndex + 1} of ${arc.beats.length}`;
      const due = arc.deadline !== null && arc.deadline - now < 2 * DAY ? `, ${leftText(arc.deadline - now)} left` : '';
      const p = this.game.arcs.stepPoint(arc, a);
      const npc = b.npcId !== null ? this.game.npcs.get(b.npcId) : null;
      const first = npc ? npc.name.split(' ')[0] : 'Someone';
      let head: string;
      switch (b.kind) {
        case 'reach':
          head = `On to ${p?.name ?? 'the next place'}`;
          break;
        case 'find':
          head = `Something is hidden at ${p?.name ?? 'the place'}`;
          break;
        case 'hold':
          head = `Hold ${p?.name ?? 'the place'}`;
          break;
        case 'defeat':
          head = b.foe?.k === 'arc' ? `${cap(b.foe.label)} wait at ${p?.name ?? 'their place'}` : 'The war band must be broken';
          break;
        case 'talk':
          head = `${first} is expecting you`;
          break;
        case 'deliver':
          head = `${first} is waiting for ${b.gold ? `${b.gold} gold` : 'the find'}`;
          break;
        default:
          head = 'A choice is waiting';
      }
      if (!p) {
        out.push({ rank: 30.5, placeId: null, item: this.item('arc', `arc:${arc.id}`, head, `${step}${due} · see Arcs`, a, null, 'arcs', arc.id) });
        continue;
      }
      const d = tilesBetween(a, p);
      const here = d <= (p.placeId ? ARRIVE_RANGE : 1) || (p.placeId !== null && this.game.localPlace(a)?.id === p.placeId);
      out.push({ rank: 30 + d / 10_000, placeId: p.placeId, item: this.item('arc', `arc:${arc.id}`, head, `${here ? 'here' : shortWhere(a, p)} · ${step}${due}`, a, p, here ? null : 'go', arc.id) });
    }
  }

  private offers(a: Adv, out: Cand[]): void {
    const now = this.game.ctx.clock().getTime();
    for (const arc of this.game.arcs.waitingOffers(a.id)) {
      const p = this.game.arcs.offerPoint(arc, a);
      const left = arc.offerExpires !== null ? `, ${leftText(arc.offerExpires - now)} left` : '';
      const head = p ? (p.found ? `${p.name} is waiting for you` : `Something waits at ${p.name}`) : 'Something is offered to you';
      const d = p ? tilesBetween(a, p) : null;
      const here = p !== null && d !== null && (d <= ARRIVE_RANGE || (p.placeId !== null && this.game.localPlace(a)?.id === p.placeId));
      const detail = `${p ? (here ? 'here' : shortWhere(a, p)) : 'see Arcs'} · offer${arc.parkedAt ? ', put off' : ''}${left}`;
      out.push({ rank: (here ? 20 : 50) + (d ?? 0) / 10_000, placeId: p?.placeId ?? null, item: this.item('offer', `offer:${arc.id}`, head, detail, a, p, 'accept', arc.id) });
    }
  }

  private jobs(a: Adv, out: Cand[]): void {
    const town = this.game.settlementAt(a);
    for (const t of this.game.jobs.list(a.id)) {
      const r = this.game.jobs.readiness(a, t);
      if (!r.ready) continue;
      const p = placePoint(this.game, r.at, a);
      if (!p) continue;
      const job = t.job;
      const at = p.found ? p.name : cap(p.name);
      const head =
        job.type === 'gather'
          ? `${at} wants the ${(BASES[job.target.material as MaterialId]?.name ?? 'goods').toLowerCase()}`
          : job.type === 'delivery'
            ? `The parcel for ${at}`
            : `${at} owes you a reward`;
      const here = town?.id === r.at;
      const detail = here ? `here · hand it in${job.type === 'delivery' ? '' : ' at the board'}` : `${shortWhere(a, p)} · hand in for your reward`;
      out.push({ rank: (here ? 35 : 40) + tilesBetween(a, p) / 10_000, placeId: p.placeId, item: this.item('job', `job:${t.id}`, head, detail, a, p, here ? null : 'go') });
    }
  }

  /** Found places this adventurer has not been to, nearest first. Found by anyone: names are public once found. */
  private sites(a: Adv, out: Cand[]): void {
    const visited = new Set((this.game.ctx.db.prepare("SELECT target FROM adventurer_visits WHERE adventurer_id = ? AND kind = 'place'").all(a.id) as Array<{ target: string }>).map((r) => r.target));
    const at = this.game.localPlace(a)?.id ?? this.game.placeNear(a)?.id ?? null;
    const near = this.game
      .discoveredPlaces()
      .filter((p) => !visited.has(p.id) && p.id !== at)
      .map((p) => ({ p, d: tilesBetween(a, p) }))
      .filter((x) => x.d <= SITE_RANGE && x.d > ARRIVE_RANGE)
      .sort((x, y) => x.d - y.d || (x.p.id < y.p.id ? -1 : 1))
      .slice(0, 3);
    for (const { p, d } of near) {
      const point: Point = { x: p.x, y: p.y, placeId: p.id, found: true, name: p.name };
      const b = bearing8(p.x - a.x, p.y - a.y);
      const kind = KIND_WORDS[p.kind] ?? 'a place';
      const head = d <= 15 || !b ? `${cap(kind)} nearby` : `${cap(kind)} to the ${bearingWord(b)}`;
      out.push({ rank: 70 + d / 10_000, placeId: p.id, item: this.item('site', `place:${p.id}`, head, `${shortWhere(a, point)} · ${p.name}, not been yet`, a, point, 'go') });
    }
  }

  private gather(a: Adv, out: Cand[]): void {
    if (a.rest) return;
    const spot = this.game.gathering.spotFor(a);
    if (!spot || !this.game.gathering.searchesLeft(a)) return;
    out.push({ rank: 80, placeId: null, item: this.item('gather', 'gather', `Gather ${GATHER_NAMES[spot.material]}`, `here · ${spot.what}`, a, null, 'gather') });
  }

  // -------------------------------------------------------------------------
  // Sending.

  /** Looks again now and tells the player if the list changed (an offer, a stop, a step done). */
  refresh(advId: number): void {
    const a = this.game.adv(advId);
    if (!a || a.sockets === 0) return;
    this.send(a);
  }

  private send(a: Adv): void {
    let items: WhatNowItem[];
    try {
      items = this.items(a);
    } catch (err) {
      console.error('[quest] what now failed:', err instanceof Error ? err.stack : err);
      return;
    }
    const text = JSON.stringify(items);
    if (this.sent.get(a.id) === text) return;
    this.sent.set(a.id, text);
    this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'whatnow', advId: a.id, items } });
  }

  /** From the game tick: each online adventurer's list, looked at about once a second, sent when it changed. */
  tick(now: number): void {
    if (now - this.lastRun < WHAT_NOW_EVERY_MS) return;
    this.lastRun = now;
    for (const a of this.game.allAdvs()) {
      if (a.sockets === 0) {
        this.sent.delete(a.id);
        continue;
      }
      this.send(a);
    }
  }

  /** The lines for the DM's private scene: the list with engine bearings, and how to use it. */
  contextFor(a: Adv): string[] {
    const items = this.items(a);
    if (!items.length) return [];
    return [
      'WHAT NOW (engine ideas for this adventurer, most immediate first; bearings and distances are the engine\'s). IDEAS, NOT A MENU: the player may say or do anything else and it works as usual; never steer them back to this list or refuse something because it is not on it. Only on a HOOK TURN (the scene\'s rules say so), end on ONE of these, in the world\'s words, with its direction and distance as given:',
      ...items.map((i) => `- ${i.headline}${i.where ? ` | ${i.where}` : ''} | ${i.detail.replace(/^[^·]*· /, '')}`),
    ];
  }
}

/** For tests and arcs: the offer place of an arc (its anchor, else the first step with a place). */
export function offerPlaceId(arc: Pick<Arc, 'anchor' | 'beats'>): string | null {
  return arc.anchor ?? arc.beats.find((b) => b.placeId)?.placeId ?? null;
}
