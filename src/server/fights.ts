// Fights on the live world. The rules engine (src/rules/fight.ts) decides
// everything; this module starts fights, feeds them player actions, plays
// monster and defend turns with a pause between steps, stores the state
// after every change (so a restart resumes it) and applies the outcome:
// XP, loot, death and graves.
import { chebyshev } from '../rules/battlemap.ts';
import { makeRng } from '../rules/dice.ts';
import { placeAround, placeFoes } from '../rules/encounters.ts';
import { act, addLatecomer, autoMode, autoStep, createFight, parseAction, publicFight } from '../rules/fight.ts';
import type { FightState, FoePlacement, HeroSpec, ItemChange } from '../rules/fight.ts';
import { rollLoot } from '../rules/items.ts';
import { MONSTERS, buildEncounter, npcHp, npcTemplate } from '../rules/monsters.ts';
import type { FoeSpec } from '../rules/monsters.ts';
import { AUTO_STEP_MS, FIGHT_RADIUS, JOIN_RANGE, LEFT_AFTER_MS } from '../rules/tuning.ts';
import type { Character } from '../rules/types.ts';
import { regionDanger } from '../world/regions.ts';
import { isWalkable, regionOfTile } from '../world/tiles.ts';
import { deleteItem, insertItem, setSlot } from './characters.ts';
import { tx } from './db.ts';
import type { DungeonState, StoredGroup } from './dungeons.ts';
import { placeOfPlane } from './dungeons.ts';
import type { Adv, Game } from './game.ts';
import type { Npc } from './npcs.ts';

export class FightManager {
  private game: Game;
  private fights = new Map<number, FightState>();
  private nextAt = new Map<number, number>();

  constructor(game: Game) {
    this.game = game;
  }

  /** On start: every fight that was going on carries on from its stored state. */
  resume(): void {
    const rows = this.game.ctx.db.prepare("SELECT id, state FROM fights WHERE status = 'active'").all() as Array<{ id: number; state: string }>;
    const now = this.game.ctx.clock().getTime();
    for (const r of rows) {
      let s: FightState;
      try {
        s = JSON.parse(r.state) as FightState;
      } catch {
        console.error(`[quest] fight ${r.id} could not be read; closing it`);
        this.game.ctx.db.prepare("UPDATE fights SET status = 'escaped' WHERE id = ?").run(r.id);
        continue;
      }
      for (const c of s.combatants) {
        if (c.side !== 'hero') continue;
        const a = this.game.adv(c.advId as number);
        if (a) a.fightId = s.id;
        else if (c.status === 'up') c.status = 'fled'; // their player was removed
      }
      if (s.source.kind === 'dungeon') this.game.dungeons.engaged.add(`${placeOfPlane(s.plane)}:${s.source.group}`);
      this.fights.set(s.id, s);
      this.nextAt.set(s.id, now + AUTO_STEP_MS);
    }
  }

  get(id: number): FightState | null {
    return this.fights.get(id) ?? null;
  }

  list(): Array<ReturnType<typeof publicFight>> {
    return [...this.fights.values()].map((s) => publicFight(s));
  }

  private heroSpec(a: Adv): HeroSpec {
    // The fight keeps its own copy of the character; changes come back through syncHero.
    return { advId: a.id, name: a.name, x: a.x, y: a.y, hp: a.hp ?? 1, char: structuredClone(a.char as Character), deathMode: a.deathMode ?? 'normal' };
  }

  /**
   * Who a fight pulls in besides the one it started on: created adventurers
   * on the plane within JOIN_RANGE who are free, whose player is playing them
   * right now (a live connection), and who are not inside a settlement's or
   * hamlet's grounds. An offline adventurer is never pulled into a fight (they
   * would fight on auto-play and could die for good); others can Join.
   */
  private nearbyHeroes(a: Adv): Adv[] {
    return this.game.allAdvs().filter(
      (o) =>
        o.id === a.id ||
        (o.char !== null && o.fightId === null && o.plane === a.plane && o.sockets > 0 && chebyshev(o.x, o.y, a.x, a.y) <= JOIN_RANGE && this.game.settlementAt(o) === null),
    );
  }

  /** Monster bands whose fight is going on now (never met twice at once, even after a restart). */
  activeBandIds(): Set<number> {
    const out = new Set<number>();
    for (const s of this.fights.values()) if (s.status === 'active' && s.source.kind === 'roam' && s.source.bandId !== null) out.add(s.source.bandId);
    return out;
  }

  /** Trouble on the road (or during a rest): monsters appear in sight and the fight starts. */
  startWildFight(a: Adv, source: FightState['source']): boolean {
    if (!a.char || a.fightId !== null) return false;
    const map = this.game.mapOn(a.plane);
    const placeId = placeOfPlane(a.plane);
    const danger = placeId ? (this.game.dungeons.get(placeId)?.danger ?? 1) : regionDanger(regionOfTile(a.x), regionOfTile(a.y));
    const heroes = this.nearbyHeroes(a);
    const kinds = buildEncounter(this.game.rng, danger, heroes.length);
    const taken = new Set(this.game.allAdvs().filter((o) => o.plane === a.plane).map((o) => `${o.x},${o.y}`));
    const foes = placeFoes(this.game.rng, map, a.x, a.y, kinds, (x, y) => chebyshev(x, y, a.x, a.y) <= FIGHT_RADIUS - 2 && this.game.settlementAt({ x, y, plane: a.plane }) === null, taken);
    if (!foes || foes.length === 0) return false;
    this.begin(a, heroes, foes, danger, source);
    return true;
  }

  /**
   * Phase 3b: a fight with something you could see on the map: a roamer that
   * reached you (or you went for it), a monster band, a site's guardian, or a
   * happening's trouble. The foes stand around (cx, cy) when there is room,
   * else they come into sight as before. Everyone free within JOIN_RANGE is in
   * it (a band's fight is shared). The one place these fights start.
   */
  startRoamFight(a: Adv, cx: number, cy: number, kinds: readonly FoeSpec[], danger: number, source: FightState['source']): boolean {
    if (!a.char || a.fightId !== null || kinds.length === 0) return false;
    const map = this.game.mapOn(a.plane);
    const heroes = this.nearbyHeroes(a);
    const taken = new Set(this.game.allAdvs().filter((o) => o.plane === a.plane).map((o) => `${o.x},${o.y}`));
    const ok = (x: number, y: number): boolean => chebyshev(x, y, a.x, a.y) <= FIGHT_RADIUS - 2 && this.game.settlementAt({ x, y, plane: a.plane }) === null;
    let foes = placeAround(map, cx, cy, kinds, (x, y) => isWalkable(map.terrainAt(x, y)) && ok(x, y), new Set(taken));
    if (!foes || foes.length < kinds.length) foes = placeFoes(this.game.rng, map, a.x, a.y, kinds, ok, taken);
    if (!foes || foes.length === 0) return false;
    this.begin(a, heroes, foes, danger, source);
    return true;
  }

  /** A dungeon room's group notices you. */
  startDungeonFight(a: Adv, d: DungeonState, g: StoredGroup): boolean {
    if (!a.char || a.fightId !== null) return false;
    const map = this.game.dungeons.map(d);
    const heroes = this.nearbyHeroes(a);
    const taken = new Set(this.game.allAdvs().filter((o) => o.plane === a.plane).map((o) => `${o.x},${o.y}`));
    const foes = placeAround(map, g.x, g.y, g.foes, (x, y) => isWalkable(map.terrainAt(x, y)) && !taken.has(`${x},${y}`), new Set(taken));
    if (!foes || foes.length === 0) return false;
    this.game.dungeons.engaged.add(`${d.placeId}:${g.id}`);
    this.begin(a, heroes, foes, d.danger, { kind: 'dungeon', group: g.id });
    return true;
  }

  /**
   * A fight with settlement folk (phase 3): someone attacked an NPC through
   * the DM, or a wanted adventurer came back and the guards engaged. Only the
   * attacker is pulled in; others nearby can choose to Join. `around` decides
   * where the folk stand: around the NPC (an attack) or closing in on the
   * adventurer (guards).
   */
  startNpcFight(a: Adv, placeId: string, npcs: Npc[], danger: number, around: 'npc' | 'hero'): boolean {
    if (!a.char || a.fightId !== null || npcs.length === 0) return false;
    const map = this.game.mapOn(a.plane);
    const taken = new Set(this.game.allAdvs().filter((o) => o.plane === a.plane).map((o) => `${o.x},${o.y}`));
    const kinds = npcs.map((n) => {
      const kind = npcTemplate(n.role);
      return { kind, maxHp: npcHp(kind, danger) };
    });
    const near = (x: number, y: number): boolean => chebyshev(x, y, a.x, a.y) <= FIGHT_RADIUS - 2;
    let placed: FoePlacement[] | null = [];
    if (around === 'hero') {
      placed = placeFoes(this.game.rng, map, a.x, a.y, kinds, near, taken);
    } else {
      const used = new Set(taken);
      for (let i = 0; i < npcs.length && placed; i++) {
        const p = placeAround(map, npcs[i].x, npcs[i].y, [kinds[i]], (x, y) => isWalkable(map.terrainAt(x, y)) && near(x, y), used);
        if (p && p.length) placed.push(p[0]);
        else placed = null;
      }
    }
    if (!placed || placed.length !== npcs.length) return false;
    const foes = placed.map((f, i) => ({ ...f, name: npcs[i].name, npcId: npcs[i].id }));
    this.begin(a, [a], foes, danger, { kind: 'npc', placeId });
    return true;
  }

  private begin(trigger: Adv, heroes: Adv[], foes: FoePlacement[], danger: number, source: FightState['source']): FightState {
    const db = this.game.ctx.db;
    const nowIso = this.game.ctx.clock().toISOString();
    const id = Number(db.prepare("INSERT INTO fights (plane, status, state, created_at, updated_at) VALUES (?, 'active', '{}', ?, ?)").run(trigger.plane, nowIso, nowIso).lastInsertRowid);
    for (const h of heroes) {
      this.game.endRest(h);
      this.game.stopAdv(h);
    }
    const s = createFight(
      { id, plane: trigger.plane, cx: trigger.x, cy: trigger.y, radius: FIGHT_RADIUS, danger, seed: Math.floor(this.game.rng.next() * 2 ** 31), source },
      heroes.map((h) => this.heroSpec(h)),
      foes,
    );
    for (const h of heroes) {
      h.fightId = id;
      h.encounterSteps = 0;
      this.game.announce(h);
    }
    this.fights.set(id, s);
    this.nextAt.set(id, this.game.ctx.clock().getTime() + AUTO_STEP_MS);
    this.persist(s);
    this.broadcast(s);
    return s;
  }

  /** A player's fight action over the WebSocket. Returns an error code, or null when it was applied. */
  action(advId: number, raw: Record<string, unknown>): string | null {
    const a = this.game.adv(advId);
    if (!a || a.fightId === null) return 'not_in_fight';
    const s = this.fights.get(a.fightId);
    if (!s) return 'not_in_fight';
    const parsed = parseAction(raw);
    if ('error' in parsed) return parsed.error;
    const r = act(s, `h${advId}`, parsed, this.game.mapOn(s.plane));
    if (!r.ok) return r.error;
    this.applyItemChanges(a, r.itemChanges);
    this.nextAt.set(s.id, this.game.ctx.clock().getTime() + AUTO_STEP_MS);
    this.afterChange(s);
    return null;
  }

  /** An adventurer arriving during a fight joins at the start of the next round. */
  join(advId: number, fightId: unknown): string | null {
    const a = this.game.adv(advId);
    if (!a) return 'unknown_adventurer';
    if (!a.char) return 'create_first';
    if (a.fightId !== null) return 'already_in_fight';
    if (typeof fightId !== 'number' || !Number.isInteger(fightId)) return 'no_such_fight';
    const s = this.fights.get(fightId);
    if (!s || s.status !== 'active') return 'no_such_fight';
    if (s.plane !== a.plane || !s.combatants.some((c) => c.status === 'up' && chebyshev(c.x, c.y, a.x, a.y) <= JOIN_RANGE)) return 'too_far';
    this.game.endRest(a);
    this.game.stopAdv(a);
    const r = addLatecomer(s, this.heroSpec(a), this.game.mapOn(s.plane));
    if (!r.ok) return r.error;
    a.fightId = s.id;
    this.game.announce(a);
    this.afterChange(s);
    return null;
  }

  /** Plays automated turns (monsters, and adventurers whose players have left) one step at a time. */
  tick(now: number): void {
    for (const s of [...this.fights.values()]) {
      if (s.status !== 'active') {
        this.finish(s);
        continue;
      }
      const mode = autoMode(s, (advId) => {
        const a = this.game.adv(advId);
        return !a || this.game.playerAbsent(a.playerId, LEFT_AFTER_MS);
      });
      if (!mode) continue;
      if (now < (this.nextAt.get(s.id) ?? 0)) continue;
      autoStep(s, this.game.mapOn(s.plane), mode);
      this.nextAt.set(s.id, now + AUTO_STEP_MS);
      this.afterChange(s);
    }
  }

  private afterChange(s: FightState): void {
    this.persist(s);
    this.broadcast(s);
    if (s.status !== 'active') this.finish(s);
  }

  private applyItemChanges(a: Adv, changes: ItemChange[]): void {
    if (!a.char || changes.length === 0) return;
    const db = this.game.ctx.db;
    for (const ch of changes) {
      if (ch.k === 'consumed') {
        a.char.items = a.char.items.filter((i) => i.id !== ch.id);
        deleteItem(db, ch.id);
      } else {
        const item = a.char.items.find((i) => i.id === ch.id);
        if (item) item.slot = ch.slot;
        setSlot(db, ch.id, ch.slot);
      }
    }
    this.game.sendSheet(a);
  }

  /** Copies what a fight changed about each adventurer back to them: HP, position, the Lay on Hands pool. */
  private syncHeroes(s: FightState): void {
    for (const c of s.combatants) {
      if (c.side !== 'hero') continue;
      const a = this.game.adv(c.advId as number);
      if (!a || !a.char || a.fightId !== s.id) continue;
      const changed = a.hp !== c.hp || a.x !== c.x || a.y !== c.y;
      a.hp = c.hp;
      a.char.pool = (c.char as Character).pool ?? 0;
      if (a.x !== c.x || a.y !== c.y) {
        a.x = c.x;
        a.y = c.y;
        a.moved = true;
      }
      if (changed) this.game.announce(a);
    }
  }

  private persist(s: FightState): void {
    this.syncHeroes(s);
    const db = this.game.ctx.db;
    tx(db, () => {
      db.prepare('UPDATE fights SET status = ?, state = ?, updated_at = ? WHERE id = ?').run(s.status, JSON.stringify(s), this.game.ctx.clock().toISOString(), s.id);
      for (const c of s.combatants) {
        if (c.side !== 'hero') continue;
        const a = this.game.adv(c.advId as number);
        if (a && a.fightId === s.id) this.game.saveChar(a);
      }
    });
  }

  private broadcast(s: FightState): void {
    this.game.emit({ to: 'all', msg: { t: 'fight', fight: publicFight(s) } });
  }

  /** A fled adventurer is out at once; a removed player's adventurer leaves every fight. */
  removeHero(a: Adv): void {
    if (a.fightId === null) return;
    const s = this.fights.get(a.fightId);
    const c = s?.combatants.find((x) => x.id === `h${a.id}`);
    if (s && c && c.status === 'up') {
      c.status = 'fled';
      this.persist(s);
      this.broadcast(s);
    }
    a.fightId = null;
  }

  /** The end of a fight: XP and loot for the standing, death for the fallen. */
  private finish(s: FightState): void {
    if (!this.fights.has(s.id)) return;
    this.fights.delete(s.id);
    this.nextAt.delete(s.id);
    const game = this.game;
    const db = game.ctx.db;
    const nowIso = game.ctx.clock().toISOString();
    const rng = makeRng(s.rng ^ 0x10075);
    const heroes = s.combatants.filter((c) => c.side === 'hero');
    const dead = s.combatants.filter((c) => c.side === 'foe' && c.status === 'dead');
    const fled = s.combatants.filter((c) => c.side === 'foe' && c.status === 'fled');
    const xpTotal = dead.reduce((n, c) => n + MONSTERS[c.kind as string].xp, 0) + Math.floor(fled.reduce((n, c) => n + MONSTERS[c.kind as string].xp, 0) / 2);
    const earners = heroes.filter((c) => c.status !== 'fled');
    const winners = s.status === 'won' ? heroes.filter((c) => c.status === 'up') : [];
    const loot = winners.length ? rollLoot(rng, s.danger, dead.map((c) => MONSTERS[c.kind as string])) : { gold: 0, items: [] };
    const results: Array<{ advId: number; name: string; text: string }> = [];

    this.syncHeroes(s);
    // XP: everyone who stayed in the fight shares it.
    const each = earners.length && s.status === 'won' ? Math.ceil(xpTotal / earners.length) : 0;
    const goldEach = winners.length ? Math.floor(loot.gold / winners.length) : 0;
    tx(db, () => {
      winners.forEach((c, i) => {
        const a = game.adv(c.advId as number);
        if (!a || !a.char) return;
        a.goldUnbanked += goldEach + (i === 0 ? loot.gold - goldEach * winners.length : 0);
        a.deeds.fightsWon += 1;
        a.deeds.kills += c.kills;
      });
      loot.items.forEach((spec, i) => {
        const w = winners[i % winners.length];
        const a = game.adv(w.advId as number);
        if (a && a.char) a.char.items.push(insertItem(db, spec, 'adventurer', a.id, null, false, nowIso));
      });
    });
    for (const c of heroes) {
      const a = game.adv(c.advId as number);
      if (!a) continue;
      a.fightId = null;
      a.encounterSteps = 0;
      if (each > 0 && c.status !== 'fled') game.gainXp(a, each);
      const mine = loot.items.filter((_, i) => winners.length && winners[i % winners.length].id === c.id).map((x) => x.name);
      let text: string;
      if (c.status === 'down') {
        const at = { plane: s.plane, x: c.x, y: c.y };
        text = c.deathMode === 'hardcore' ? game.fallHardcore(a, at, c.downedBy ?? null) : game.fallNormal(a, at);
      } else if (c.status === 'fled') {
        text = `${a.name} got away.`;
      } else if (s.status === 'won') {
        text = `${a.name} won: +${each} XP, ${goldEach} gold${mine.length ? `, ${mine.join(', ')}` : ''}.`;
      } else {
        text = `${a.name} lived through it.`;
      }
      results.push({ advId: a.id, name: a.name, text });
      if (a.char && game.adv(a.id)) {
        game.saveChar(a);
        game.announce(a);
        game.sendSheet(a);
      }
    }
    if (s.source.kind === 'dungeon') {
      const placeId = placeOfPlane(s.plane) as string;
      game.dungeons.engaged.delete(`${placeId}:${s.source.group}`);
      const d = game.dungeons.get(placeId);
      if (d && s.status === 'won') game.dungeons.setCleared(d, s.source.group, nowIso);
      game.emit({ to: 'all', msg: { t: 'dungeon', placeId } });
    }
    game.jobs.onFightEnd(s);
    for (const fn of game.hooks.fightEnd) {
      try {
        fn(s, results);
      } catch (err) {
        console.error('[quest] fight end hook failed:', err);
      }
    }
    db.prepare('UPDATE fights SET status = ?, state = ?, updated_at = ? WHERE id = ?').run(s.status, JSON.stringify(s), nowIso, s.id);
    game.flush();
    game.emit({ to: 'all', msg: { t: 'fightEnd', id: s.id, status: s.status, results } });
  }
}
