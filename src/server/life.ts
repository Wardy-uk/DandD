// Phase 3b: life on the map, on the live world. The rules (src/rules/life.ts)
// decide what roamers do; this module feeds them the world (generated tiles
// only), the adventurers who can be met, the dice and the clock; starts a fight
// when a hostile one reaches someone (through FightManager, the one place
// fights start); lets road folk be hailed and talked to; and sends each player
// the roamers their adventurer can see, throttled.
//
// Lazy, like chunks: roamers exist only near online adventurers and are
// parked (removed) when nobody is near. Nothing here is stored except what a
// roamer stands for elsewhere: a monster band (bands table) or road folk
// someone talked to (an NPC row, made on the first hail).
import { trainedSkills, effectiveStats } from '../rules/character.ts';
import type { Entity, EntityKind, LifeAdv, LifeWorld, SpawnSource } from '../rules/life.ts';
import { LifeSim, SPECIES, siteGuarded, sneakBonus, viewRange } from '../rules/life.ts';
import { dayOf } from '../rules/jobs.ts';
import { rollCheck } from '../rules/talk.ts';
import type { Difficulty } from '../rules/talk.ts';
import { ENCOUNTER_GRACE_STEPS } from '../rules/tuning.ts';
import { npcName } from '../world/names.ts';
import { regionDanger } from '../world/regions.ts';
import { regionSites } from '../world/sites.ts';
import { T, regionOfTile } from '../world/tiles.ts';
import type { Adv, Game } from './game.ts';

/** How often each player is sent the roamers their adventurer can see (only when something changed). */
export const LIFE_SEND_MS = 400;
/** Road folk can be hailed from this close (Chebyshev tiles). */
export const HAIL_RANGE = 3;

const FOLK_TITLE: Partial<Record<EntityKind, string>> = { traveller: 'traveller', merchant: 'merchant', patrol: 'patrol sergeant', pilgrim: 'pilgrim' };
const GUARDED_KINDS = new Set(['cave', 'stones', 'gallows', 'wreck']);

export interface PublicEntity {
  id: number;
  kind: EntityKind;
  name: string;
  label: string;
  x: number;
  y: number;
  hostile: boolean;
  temper: string;
  band: boolean;
  count: number;
}

function difficultyOf(dc: number): Difficulty {
  return dc >= 16 ? 'hard' : dc >= 12 ? 'normal' : 'easy';
}

export class LifeManager {
  private game: Game;
  sim: LifeSim;
  private lastSend = 0;
  private sent = new Map<number, string>();
  /** Milliseconds the last tick took (for the bench and the admin). */
  lastTickMs = 0;

  constructor(game: Game) {
    this.game = game;
    this.sim = new LifeSim(game.rng);
    // Roamers never survive a restart: road folk rows nobody has a history with go now.
    game.npcs.pruneRoadFolk();
  }

  private world(): LifeWorld {
    const g = this.game;
    return {
      terrainAt: g.terrainAt,
      isTown: (x, y) => g.settlementAt({ x, y, plane: 'world' }) !== null,
      danger: (x, y) => regionDanger(regionOfTile(x), regionOfTile(y)),
      isRoad: (x, y) => {
        const t = g.terrainAt(x, y);
        return t === T.ROAD || t === T.BRIDGE;
      },
      roadDanger: (x, y) => g.worldTick.regionWorld(regionOfTile(x), regionOfTile(y)).roads,
    };
  }

  private source(): SpawnSource {
    const g = this.game;
    const day = dayOf(g.ctx.clock().getTime());
    return {
      guardians: (x, y, r) =>
        regionSites(g.seed, regionOfTile(x), regionOfTile(y)).filter(
          (s) => GUARDED_KINDS.has(s.kind) && Math.hypot(s.x - x, s.y - y) <= r && g.placeInfo(s.id) !== null && siteGuarded(g.seed, s.id, day) && g.terrainAt(s.x, s.y) !== T.VOID,
        ),
      bands: (x, y, r) => g.living.bandsNear(x, y, r),
      folkName: (kind, h) => `${npcName(h)}, ${FOLK_TITLE[kind] ?? 'traveller'}`,
    };
  }

  /** Who can be met: created, online, on the overworld, not in a fight. */
  private lifeAdvs(): LifeAdv[] {
    const out: LifeAdv[] = [];
    for (const a of this.game.allAdvs()) {
      if (a.plane !== 'world' || a.sockets === 0) continue;
      const c = a.char;
      const active = c !== null && a.fightId === null;
      const skills = c ? trainedSkills(c) : [];
      out.push({
        id: a.id,
        x: a.x,
        y: a.y,
        active,
        calm: a.calmSteps > 0 || a.encounterSteps < ENCOUNTER_GRACE_STEPS,
        sneak: c ? sneakBonus({ agility: effectiveStats(c).agility, stealth: skills.includes('stealth'), rogue: c.calling === 'rogue', survival: skills.includes('survival') }) : 0,
        see: c ? viewRange({ ranger: c.calling === 'ranger', notice: skills.includes('notice') }).see : 14,
      });
    }
    return out;
  }

  /** One server tick: step the roamers, start fights on contact, send players what they see. */
  tick(now: number): void {
    const t0 = performance.now();
    const advs = this.lifeAdvs();
    if (advs.length === 0 && this.sim.entities.size === 0) {
      this.lastTickMs = 0;
      return;
    }
    const day = dayOf(this.game.ctx.clock().getTime());
    const events = this.sim.tick(now, day, advs, this.world(), this.source(), (advId, _e, dc) => {
      const a = this.game.adv(advId);
      if (!a?.char) return false;
      return rollCheck(this.game.rng, a.char, 'agility', 'stealth', difficultyOf(dc)).passed;
    });
    for (const ev of events) {
      // Road folk walked off: their NPC row goes too, unless someone has a history with them.
      if (ev.k === 'despawn' && ev.entity.npcId !== null) this.game.npcs.pruneRoadFolk(ev.entity.npcId);
      if (ev.k !== 'contact') continue;
      const a = this.game.adv(ev.advId);
      if (!a) continue;
      if (this.engage(a, ev.entity)) this.game.notice(a.playerId, `${cap(SPECIES[ev.entity.kind].label)} ${ev.entity.bandId ? `(${ev.entity.name}) ` : ''}${SPECIES[ev.entity.kind].temper === 'guard' ? 'rise to meet you' : 'are on you'}.`);
    }
    if (now - this.lastSend >= LIFE_SEND_MS) {
      this.lastSend = now;
      this.send();
    }
    this.lastTickMs = performance.now() - t0;
  }

  /** Starts the fight with a roamer (it leaves the map: its fighters are in the fight). */
  engage(a: Adv, e: Entity): boolean {
    if (!SPECIES[e.kind].hostile || e.foes.length === 0) return false;
    const ok = this.game.fights.startRoamFight(a, e.x, e.y, e.foes, e.danger, { kind: 'roam', species: e.kind, bandId: e.bandId, siteId: e.siteId });
    if (ok) {
      this.sim.remove(e.id);
      this.sent.clear();
    }
    return ok;
  }

  /** A band broken or done raiding leaves the map for good. */
  removeBand(bandId: number): void {
    for (const e of [...this.sim.entities.values()]) if (e.bandId === bandId) this.sim.remove(e.id);
    this.sent.clear();
  }

  /** The nearest hostile roamer an adventurer can see within `range` (the DM's start_fight on the road). */
  nearestHostile(a: Adv, range: number): Entity | null {
    let best: Entity | null = null;
    let bestD = Infinity;
    for (const e of this.sim.entities.values()) {
      if (!SPECIES[e.kind].hostile) continue;
      const d = Math.max(Math.abs(e.x - a.x), Math.abs(e.y - a.y));
      if (d <= range && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  /** Road folk within reach of an adventurer (for the DM's scene and the template "who is here"). */
  folkNear(a: { x: number; y: number }, range = HAIL_RANGE): Entity[] {
    return [...this.sim.entities.values()].filter((e) => SPECIES[e.kind].temper === 'peaceful' && Math.max(Math.abs(e.x - a.x), Math.abs(e.y - a.y)) <= range);
  }

  /** Where the road folk an NPC row stands for is now (null when it has walked off and been parked). */
  npcPosition(npcId: number): [number, number] | null {
    for (const e of this.sim.entities.values()) if (e.npcId === npcId) return [e.x, e.y];
    return null;
  }

  /**
   * Hailing road folk: the first time anyone talks to one, it gets an NPC row
   * (place null, role 'local' or 'guard', what it is in traits), so the DM's
   * NPC path (say, remember, reveal_lead, reward) works with it as with anyone.
   */
  hail(advId: number, entityId: unknown): { ok: true; npc: { id: number; name: string; role: string; title: string } } | { ok: false; error: string; message?: string } {
    const a = this.game.adv(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (typeof entityId !== 'number' || !Number.isInteger(entityId)) return { ok: false, error: 'invalid_entity' };
    const e = this.sim.entities.get(entityId);
    // Range first, and the same answer for "too far" and "no such thing": nothing about it is revealed from afar.
    if (!e || a.plane !== 'world' || Math.max(Math.abs(e.x - a.x), Math.abs(e.y - a.y)) > HAIL_RANGE) return { ok: false, error: 'too_far', message: 'Too far away to hail.' };
    if (SPECIES[e.kind].temper !== 'peaceful') return { ok: false, error: 'not_talkative', message: `${cap(SPECIES[e.kind].label)} will not talk.` };
    if (e.npcId === null) e.npcId = this.game.npcs.makeRoadFolk(e, FOLK_TITLE[e.kind] ?? 'traveller');
    e.pausedUntil = this.game.ctx.clock().getTime() + 30_000;
    const n = this.game.npcs.get(e.npcId);
    if (!n) return { ok: false, error: 'gone' };
    return { ok: true, npc: { id: n.id, name: n.name, role: n.role, title: n.traits.title ?? FOLK_TITLE[e.kind] ?? 'traveller' } };
  }

  publicEntity(e: Entity): PublicEntity {
    const def = SPECIES[e.kind];
    return { id: e.id, kind: e.kind, name: e.name, label: def.label, x: e.x, y: e.y, hostile: def.hostile, temper: def.temper, band: e.bandId !== null, count: e.foes.length };
  }

  /** What one adventurer can see: roamers within their view, and (Rangers) tracks further out. */
  visibleTo(a: Adv): { entities: PublicEntity[]; tracks: Array<{ x: number; y: number; kind: EntityKind }> } {
    if (a.plane !== 'world' || !a.char) return { entities: [], tracks: [] };
    const c = a.char;
    const v = viewRange({ ranger: c.calling === 'ranger', notice: trainedSkills(c).includes('notice') });
    const entities: PublicEntity[] = [];
    const tracks: Array<{ x: number; y: number; kind: EntityKind }> = [];
    for (const e of this.sim.entities.values()) {
      const d = Math.max(Math.abs(e.x - a.x), Math.abs(e.y - a.y));
      if (d <= v.see) entities.push(this.publicEntity(e));
      else if (d <= v.tracks && SPECIES[e.kind].hostile) tracks.push({ x: Math.round(e.x / 3) * 3, y: Math.round(e.y / 3) * 3, kind: e.kind });
    }
    return { entities, tracks };
  }

  private send(): void {
    for (const a of this.game.allAdvs()) {
      if (a.sockets === 0) {
        this.sent.delete(a.id);
        continue;
      }
      const view = this.visibleTo(a);
      const text = JSON.stringify(view);
      if (this.sent.get(a.id) === text) continue;
      this.sent.set(a.id, text);
      this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'life', advId: a.id, ...view } });
    }
  }

  /** Counts for the admin. */
  stats(): { total: number; byKind: Record<string, number>; hostile: number; lastTickMs: number } {
    const byKind: Record<string, number> = {};
    let hostile = 0;
    for (const e of this.sim.entities.values()) {
      byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
      if (SPECIES[e.kind].hostile) hostile++;
    }
    return { total: this.sim.entities.size, byKind, hostile, lastTickMs: Math.round(this.lastTickMs * 1000) / 1000 };
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
