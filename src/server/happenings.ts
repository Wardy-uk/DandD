// Phase 3b: happenings on the road, on the live world. A small event is placed
// ahead on an adventurer's route now and then (src/rules/happenings.ts has
// the kinds, rates and rewards); it is a marker on that player's map; reaching
// it opens a scene through DungeonMaster.scene (source kind 'happening', with
// the facts the engine owns), and its options are buttons (and words the
// fallback parser knows, and a DM tool). Outcomes only through engine paths:
// checks, fights (FightManager), capped rewards. In memory: a restart drops
// open happenings (nothing is owed for one never resolved).
import { pick } from '../rules/dice.ts';
import { happeningChance, makeHappening, resolveOption } from '../rules/happenings.ts';
import type { HappeningFacts, OptionId, Outcome } from '../rules/happenings.ts';
import { lootItem } from '../rules/items.ts';
import { SPECIES, groupsByKind, roamerFoes } from '../rules/life.ts';
import type { EntityKind } from '../rules/life.ts';
import type { FightState } from '../rules/fight.ts';
import { checkText } from '../rules/talk.ts';
import { HAPPENING_AHEAD, HAPPENING_FORGET, HAPPENING_TTL_MS } from '../rules/tuning.ts';
import { npcName } from '../world/names.ts';
import { regionDanger } from '../world/regions.ts';
import { T, isWalkable, regionOfTile } from '../world/tiles.ts';
import { insertItem } from './characters.ts';
import { tx } from './db.ts';
import type { Adv, Game } from './game.ts';
import { strHash } from './npcs.ts';

export interface Happening {
  id: number;
  advId: number;
  x: number;
  y: number;
  facts: HappeningFacts;
  createdAt: number;
  /** Reached: the scene has opened and the options are live. */
  reached: boolean;
  done: boolean;
}

/** What the owner's client is sent: the marker, and the options once reached. */
export interface PublicHappening {
  id: number;
  x: number;
  y: number;
  kind: string;
  title: string;
  reached: boolean;
  options: Array<{ id: OptionId; label: string }>;
}

export class HappeningManager {
  private game: Game;
  private open = new Map<number, Happening>();
  private nextId = 1;
  /** Tiles each adventurer has walked since their last happening (or town). */
  private since = new Map<number, number>();
  /** Fights started by a happening: the gold its winners share. */
  private fightGold = new Map<number, number>();

  constructor(game: Game) {
    this.game = game;
    game.hooks.fightEnd.push((s) => this.onFightEnd(s));
  }

  of(advId: number): Happening | null {
    for (const h of this.open.values()) if (h.advId === advId && !h.done) return h;
    return null;
  }

  count(): { open: number; byKind: Record<string, number> } {
    const byKind: Record<string, number> = {};
    for (const h of this.open.values()) if (!h.done) byKind[h.facts.kind] = (byKind[h.facts.kind] ?? 0) + 1;
    return { open: Object.values(byKind).reduce((a, b) => a + b, 0), byKind };
  }

  publicOf(h: Happening): PublicHappening {
    return { id: h.id, x: h.x, y: h.y, kind: h.facts.kind, title: h.facts.title, reached: h.reached, options: h.reached ? h.facts.options.map((o) => ({ id: o.id, label: o.label })) : [] };
  }

  private tell(a: Adv, h: Happening | null): void {
    this.game.emit({ to: 'player', playerId: a.playerId, msg: { t: 'happening', advId: a.id, happening: h && !h.done ? this.publicOf(h) : null } });
  }

  /** In town: the count starts again. */
  resetSteps(a: Adv): void {
    this.since.set(a.id, 0);
  }

  /** After each overworld step outside a settlement: maybe place one; maybe reach the open one. */
  onStep(a: Adv): void {
    const h = this.of(a.id);
    if (h) {
      if (!h.reached && Math.max(Math.abs(h.x - a.x), Math.abs(h.y - a.y)) <= 1) this.reach(a, h);
      return;
    }
    const n = (this.since.get(a.id) ?? 0) + 1;
    this.since.set(a.id, n);
    const t = this.game.terrainAt(a.x, a.y);
    if (this.game.rng.next() >= happeningChance({ onRoad: t === T.ROAD || t === T.BRIDGE, stepsSinceLast: n })) return;
    const spot = this.spot(a);
    if (!spot) return;
    this.since.set(a.id, 0);
    this.create(a, spot[0], spot[1]);
  }

  /** Ahead on the route if walking far enough, else somewhere in view. Walkable, outside settlements. */
  private spot(a: Adv): [number, number] | null {
    const ok = (x: number, y: number): boolean => isWalkable(this.game.terrainAt(x, y)) && this.game.settlementAt({ x, y, plane: 'world' }) === null && !this.occupied(x, y);
    const ahead = a.path.slice(a.pathIndex);
    if (ahead.length > HAPPENING_AHEAD) {
      const [x, y] = ahead[HAPPENING_AHEAD];
      if (ok(x, y)) return [x, y];
    }
    for (let tries = 0; tries < 16; tries++) {
      const ang = this.game.rng.next() * Math.PI * 2;
      const d = 8 + this.game.rng.next() * 6;
      const x = Math.round(a.x + Math.cos(ang) * d);
      const y = Math.round(a.y + Math.sin(ang) * d);
      if (ok(x, y)) return [x, y];
    }
    return null;
  }

  private occupied(x: number, y: number): boolean {
    for (const h of this.open.values()) if (h.x === x && h.y === y) return true;
    return false;
  }

  /** @internal Places a happening for an adventurer (tests call it directly). */
  create(a: Adv, x: number, y: number): Happening {
    const danger = regionDanger(regionOfTile(x), regionOfTile(y));
    const rng = this.game.rng;
    const facts = makeHappening(rng, danger, npcName(strHash(`${this.game.seed}:happening:${this.nextId}:${a.id}`)), (want) => {
      const kinds = [...groupsByKind(danger).keys()];
      const hunters = kinds.filter((k) => SPECIES[k].temper === 'chase');
      // The dead rise where there are dead at this danger; else whatever nests in a corpse (rats), else what hunts here.
      const kind: EntityKind = want === 'dead' ? ((['undead', 'vermin'] as EntityKind[]).find((k) => kinds.includes(k)) ?? pick(rng, hunters.length ? hunters : kinds)) : pick(rng, hunters.length ? hunters : kinds);
      return { foes: roamerFoes(rng, kind, danger), label: kind === 'vermin' ? 'rats' : SPECIES[kind].label };
    });
    const h: Happening = { id: this.nextId++, advId: a.id, x, y, facts, createdAt: this.game.ctx.clock().getTime(), reached: false, done: false };
    this.open.set(h.id, h);
    this.tell(a, h);
    // Phase 5a: a Go stops for it now if the way ahead misses it (else when it is reached).
    this.game.walks.onHappening(a, facts.title, a.path.slice(a.pathIndex).some(([px, py]) => px === x && py === y));
    return h;
  }

  private reach(a: Adv, h: Happening): void {
    h.reached = true;
    this.game.dm.scene(a, { kind: 'happening', happening: h.id, facts: h.facts });
    this.tell(a, h);
    this.game.walks.onHappening(a, h.facts.title, false);
  }

  /** A choice from a button, a typed word or the DM's tool. One per happening. */
  choose(advId: number, happeningId: unknown, option: unknown): { ok: true; outcome: Outcome } | { ok: false; error: string; message?: string } {
    const a = this.game.adv(advId);
    if (!a || !a.char) return { ok: false, error: 'create_first' };
    if (typeof happeningId !== 'number' || !Number.isInteger(happeningId)) return { ok: false, error: 'invalid_happening' };
    const h = this.open.get(happeningId);
    if (!h || h.advId !== a.id || h.done) return { ok: false, error: 'no_such_happening' };
    if (a.fightId !== null) return { ok: false, error: 'in_fight' };
    if (!h.reached || Math.max(Math.abs(h.x - a.x), Math.abs(h.y - a.y)) > 2) return { ok: false, error: 'too_far', message: 'Get closer first.' };
    if (typeof option !== 'string' || !h.facts.options.some((o) => o.id === option)) return { ok: false, error: 'invalid_option' };
    const out = resolveOption(this.game.rng, h.facts, option as OptionId, a.char, a.name);
    if (!out) return { ok: false, error: 'invalid_option' };
    h.done = true;
    const dm = this.game.dm;
    const table = dm.tableOf(a);
    if (out.check) dm.addLine(table, 'roll', a.name, checkText(a.name, out.check), null);
    if (out.fight) {
      const started = this.game.fights.startRoamFight(a, h.x, h.y, h.facts.foes, h.facts.danger, { kind: 'happening', happening: h.id });
      if (started && a.fightId !== null && out.fightGold > 0) this.fightGold.set(a.fightId, out.fightGold);
      dm.addLine(table, 'system', null, started ? out.text : `${out.text} But nothing comes after all.`, null);
    } else {
      this.pay(a, out);
      dm.addLine([a], 'system', null, out.text, null);
    }
    this.tell(a, null);
    this.open.delete(h.id);
    // Phase 5b: a happening done is something just finished: the next DM turn is a hook turn.
    dm.justFinished([a.id], false);
    return { ok: true, outcome: out };
  }

  private pay(a: Adv, out: Outcome): void {
    if (!a.char || (out.gold === 0 && out.xp === 0 && !out.item)) return;
    const nowIso = this.game.ctx.clock().toISOString();
    tx(this.game.ctx.db, () => {
      if (out.gold) a.goldUnbanked += out.gold;
      if (out.item && a.char) a.char.items.push(insertItem(this.game.ctx.db, out.item, 'adventurer', a.id, null, false, nowIso));
      this.game.saveChar(a);
    });
    if (out.xp) this.game.gainXp(a, out.xp);
    this.game.sendSheet(a);
  }

  /** A happening's fight won: its winners share what was promised (from the tables, capped). */
  private onFightEnd(s: FightState): void {
    if (s.source.kind !== 'happening') return;
    const gold = this.fightGold.get(s.id) ?? 0;
    this.fightGold.delete(s.id);
    if (s.status !== 'won' || gold <= 0) return;
    const winners = s.combatants.filter((c) => c.side === 'hero' && c.status === 'up').map((c) => this.game.adv(c.advId as number)).filter((a): a is Adv => a !== null && a.char !== null);
    if (!winners.length) return;
    const each = Math.max(1, Math.floor(gold / winners.length));
    for (const a of winners) {
      a.goldUnbanked += each;
      // A grateful traveller sometimes presses something on you too.
      if (this.game.rng.next() < 0.2 && a.char) a.char.items.push(insertItem(this.game.ctx.db, lootItem(this.game.rng, s.danger), 'adventurer', a.id, null, false, this.game.ctx.clock().toISOString()));
      this.game.saveChar(a);
      this.game.sendSheet(a);
      this.game.dm.addLine([a], 'system', null, `Those you saved press ${each} gold on you.`, null);
    }
  }

  /** Expired or left behind: gone. Cheap (a handful at most). */
  tick(now: number): void {
    for (const h of [...this.open.values()]) {
      const a = this.game.adv(h.advId);
      const far = !a || a.plane !== 'world' || Math.max(Math.abs(h.x - a.x), Math.abs(h.y - a.y)) > HAPPENING_FORGET;
      if (h.done || far || now - h.createdAt > HAPPENING_TTL_MS) {
        this.open.delete(h.id);
        if (a) this.tell(a, null);
      }
    }
  }
}
