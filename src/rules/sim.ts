// Seeded fight simulation with a simple scripted player policy. Used by the
// balance test (and handy for tuning). Not part of the game itself.
import { chebyshev, lineOfSight } from './battlemap.ts';
import type { BattleMap } from './battlemap.ts';
import { derive, startingGear } from './character.ts';
import { makeRng, pick } from './dice.ts';
import type { Rng } from './dice.ts';
import { act, attackTargets, autoStep, combatant, createFight, currentActor, moveOptions } from './fight.ts';
import type { Action, Combatant, FightState, FoePlacement } from './fight.ts';
import { buildEncounter } from './monsters.ts';
import { CALLING_DEFS, talentChoices } from './talents.ts';
import { SPAWN_MAX, SPAWN_MIN } from './tuning.ts';
import type { CallingId, Character, Item, Skill } from './types.ts';
import { T, keyX, keyY } from '../world/tiles.ts';

export const SIM_SKILLS: Record<CallingId, Skill[]> = {
  warrior: ['athletics', 'notice'],
  ranger: ['survival', 'stealth'],
  rogue: ['stealth', 'athletics'],
  mystic: ['craft', 'lore'],
  arcanist: ['lore', 'notice'],
  paladin: ['athletics', 'craft'],
};

/** A level 1 character with its calling's suggested stats and starting gear. */
export function simCharacter(calling: CallingId, talentPick: 0 | 1 = 0): Character {
  let id = 1;
  const items: Item[] = startingGear(calling).map((g) => ({ ...g, id: id++, banked: true }));
  return {
    calling,
    stats: { ...CALLING_DEFS[calling].suggested },
    scars: [],
    skills: SIM_SKILLS[calling],
    talents: [(talentChoices(calling, 1) as readonly [string, string])[talentPick]],
    level: 1,
    items,
  };
}

/** An open arena: mostly grass, scattered trees and the odd rock, a low rise. */
export function arena(seed: number, size = 15): BattleMap {
  const rng = makeRng(seed ^ 0x5eed);
  const w = size * 2 + 1;
  const terrain = new Uint8Array(w * w);
  const height = new Uint8Array(w * w);
  for (let y = -size; y <= size; y++) {
    for (let x = -size; x <= size; x++) {
      const r = rng.next();
      const i = (y + size) * w + (x + size);
      terrain[i] = Math.abs(x) + Math.abs(y) < 2 ? T.GRASS : r < 0.08 ? T.FOREST : r < 0.1 ? T.ROCK : T.GRASS;
      height[i] = rng.next() < 0.1 ? 5 : 4;
    }
  }
  const at = (x: number, y: number): number => (Math.abs(x) <= size && Math.abs(y) <= size ? (y + size) * w + (x + size) : -1);
  return {
    terrainAt: (x, y) => {
      const i = at(x, y);
      return i < 0 ? T.VOID : terrain[i];
    },
    heightAt: (x, y) => {
      const i = at(x, y);
      return i < 0 ? 4 : height[i];
    },
  };
}

/** Places foes the way the server does: a spot SPAWN_MIN..SPAWN_MAX away, the group around it. */
export function placeFoes(rng: Rng, map: BattleMap, hx: number, hy: number, kinds: Array<{ kind: string; maxHp: number }>): FoePlacement[] {
  const taken = new Set<string>([`${hx},${hy}`]);
  const walk = (x: number, y: number): boolean => {
    const t = map.terrainAt(x, y);
    return t !== T.VOID && t !== T.ROCK && t !== T.WATER && t !== T.WALL && t !== T.RIVER;
  };
  let cx = hx + SPAWN_MIN;
  let cy = hy;
  for (let tries = 0; tries < 50; tries++) {
    const d = SPAWN_MIN + Math.floor(rng.next() * (SPAWN_MAX - SPAWN_MIN + 1));
    const a = rng.next() * Math.PI * 2;
    const x = hx + Math.round(Math.cos(a) * d);
    const y = hy + Math.round(Math.sin(a) * d);
    if (walk(x, y) && lineOfSight(map, hx, hy, x, y)) {
      cx = x;
      cy = y;
      break;
    }
  }
  const out: FoePlacement[] = [];
  for (const k of kinds) {
    for (let r = 0; r < 4; r++) {
      let placed = false;
      for (let dy = -r; dy <= r && !placed; dy++) {
        for (let dx = -r; dx <= r && !placed; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (walk(x, y) && !taken.has(`${x},${y}`)) {
            taken.add(`${x},${y}`);
            out.push({ ...k, x, y });
            placed = true;
          }
        }
      }
      if (placed) break;
    }
  }
  return out;
}

function tilesOf(stops: Map<number, { cost: number }>): Array<{ x: number; y: number; cost: number }> {
  return [...stops.entries()].map(([k, r]) => ({ x: keyX(k), y: keyY(k), cost: r.cost }));
}

function tryAct(s: FightState, id: string, a: Action, map: BattleMap): boolean {
  return act(s, id, a, map).ok;
}

/** The scripted policy: heal when low, use the calling's ability, close or keep range, attack. */
export function playHeroTurn(s: FightState, id: string, map: BattleMap): void {
  const me = combatant(s, id) as Combatant;
  const char = me.char as Character;
  const d = derive(char);
  const foes = () => s.combatants.filter((c) => c.side === 'foe' && c.status === 'up');
  const nearest = (): Combatant | undefined => foes().sort((a, b) => chebyshev(me.x, me.y, a.x, a.y) - chebyshev(me.x, me.y, b.x, b.y) || a.hp - b.hp)[0];
  const potion = char.items.find((i) => i.base === 'potion');
  const turnOf = (): boolean => s.status === 'active' && s.turn?.id === id;

  if (me.hp < me.maxHp * 0.35 && potion && tryAct(s, id, { a: 'item', item: potion.id }, map)) return void (turnOf() && tryAct(s, id, { a: 'end' }, map));
  if (char.calling === 'mystic' && me.hp < me.maxHp * 0.5 && tryAct(s, id, { a: 'ability', ability: 'mend' }, map)) {
    /* healed */
  } else if (char.calling === 'paladin' && me.hp < me.maxHp * 0.45 && (me.uses.lay_on_hands ?? 0) > 0 && tryAct(s, id, { a: 'ability', ability: 'lay_on_hands' }, map)) {
    /* healed */
  } else if (char.calling === 'warrior' && me.hp < me.maxHp * 0.4 && (me.uses.second_wind ?? 0) > 0) {
    tryAct(s, id, { a: 'ability', ability: 'second_wind' }, map);
  }

  const ranged = d.attack.cat === 'ranged';
  const target = nearest();
  if (!target || !turnOf()) return;

  // Movement.
  const { stops } = moveOptions(s, id, map);
  const tiles = tilesOf(stops);
  if (ranged) {
    const adjacent = foes().some((f) => chebyshev(f.x, f.y, me.x, me.y) === 1);
    const inRange = (x: number, y: number): boolean => chebyshev(x, y, target.x, target.y) <= d.attack.range && lineOfSight(map, x, y, target.x, target.y);
    if (adjacent || !inRange(me.x, me.y)) {
      const safe = tiles.filter((t) => inRange(t.x, t.y) && foes().every((f) => chebyshev(f.x, f.y, t.x, t.y) >= 2));
      const pickFrom = safe.length ? safe : tiles.filter((t) => inRange(t.x, t.y));
      const best = pickFrom.sort((a, b) => Math.min(...foes().map((f) => chebyshev(f.x, f.y, b.x, b.y))) - Math.min(...foes().map((f) => chebyshev(f.x, f.y, a.x, a.y))) || a.cost - b.cost)[0];
      if (best && (best.x !== me.x || best.y !== me.y)) tryAct(s, id, { a: 'move', x: best.x, y: best.y }, map);
    }
  } else if (chebyshev(me.x, me.y, target.x, target.y) > 1) {
    const next = tiles.filter((t) => chebyshev(t.x, t.y, target.x, target.y) === 1).sort((a, b) => a.cost - b.cost)[0];
    const closer = next ?? tiles.sort((a, b) => chebyshev(a.x, a.y, target.x, target.y) - chebyshev(b.x, b.y, target.x, target.y))[0];
    if (closer && (closer.x !== me.x || closer.y !== me.y)) tryAct(s, id, { a: 'move', x: closer.x, y: closer.y }, map);
  }
  if (!turnOf()) return;

  // Action.
  if (!s.turn?.acted) {
    const targets = attackTargets(s, id, map);
    const t = targets.map((x) => combatant(s, x) as Combatant).sort((a, b) => a.hp - b.hp)[0];
    const own = CALLING_DEFS[char.calling].ability;
    let done = false;
    if (own === 'burst' && (me.uses.burst ?? 0) > 0) {
      // Aim at the foe with most company, never at a spot that catches me.
      const spots = foes().filter((f) => chebyshev(f.x, f.y, me.x, me.y) <= 6 && chebyshev(f.x, f.y, me.x, me.y) >= 2);
      const best = spots.sort((a, b) => foes().filter((f) => chebyshev(f.x, f.y, b.x, b.y) <= 1).length - foes().filter((f) => chebyshev(f.x, f.y, a.x, a.y) <= 1).length)[0];
      if (best) done = tryAct(s, id, { a: 'ability', ability: 'burst', x: best.x, y: best.y }, map);
    }
    if (!done && t) {
      if (own !== 'burst' && own !== 'mend' && own !== 'lay_on_hands' && (me.uses[own] ?? 0) > 0) done = tryAct(s, id, { a: 'ability', ability: own, target: t.id }, map);
      if (!done && (me.uses.holy_strike ?? 0) > 0) done = tryAct(s, id, { a: 'ability', ability: 'holy_strike', target: t.id }, map);
      if (!done) done = tryAct(s, id, { a: 'attack', target: t.id }, map);
    }
    if (!done && turnOf() && !s.turn?.acted) tryAct(s, id, { a: 'dash' }, map);
  }
  if (turnOf()) tryAct(s, id, { a: 'end' }, map);
}

export type SimResult = 'won' | 'lost' | 'escaped' | 'stalled';

/** One solo fight at a danger level. */
export function simulateFight(seed: number, calling: CallingId, danger: number, talentPick: 0 | 1 = 0): { result: SimResult; rounds: number; hpLeft: number } {
  const rng = makeRng(seed);
  const map = arena(seed);
  const char = simCharacter(calling, talentPick);
  const hp = derive(char).maxHp;
  const kinds = buildEncounter(rng, danger, 1);
  const foes = placeFoes(rng, map, 0, 0, kinds);
  const s = createFight(
    { id: 1, plane: 'sim', cx: 0, cy: 0, radius: 14, danger, seed: Math.floor(rng.next() * 2 ** 31), source: { kind: 'wild' } },
    [{ advId: 1, name: 'Hero', x: 0, y: 0, hp, char, deathMode: 'normal' }],
    foes,
  );
  for (let steps = 0; steps < 4000 && s.status === 'active'; steps++) {
    if (s.round > 60) return { result: 'stalled', rounds: s.round, hpLeft: 0 };
    const c = currentActor(s);
    if (!c) break;
    if (c.side === 'foe') autoStep(s, map, 'monster');
    else playHeroTurn(s, c.id, map);
  }
  const hero = combatant(s, 'h1') as Combatant;
  return { result: s.status === 'active' ? 'stalled' : s.status, rounds: s.round, hpLeft: hero.hp };
}

export function winRate(calling: CallingId, danger: number, fights: number, seedBase = 1): number {
  let won = 0;
  for (let i = 0; i < fights; i++) if (simulateFight(seedBase + i * 7919, calling, danger, (i % 2) as 0 | 1).result === 'won') won++;
  return won / fights;
}

export { pick };
