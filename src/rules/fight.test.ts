import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { BattleMap } from './battlemap.ts';
import { derive } from './character.ts';
import { act, addLatecomer, attackTargets, autoMode, autoStep, combatant, createFight, moveOptions, parseAction, publicFight } from './fight.ts';
import type { Combatant, FightState, HeroSpec } from './fight.ts';
import { simCharacter } from './sim.ts';
import { AFTERMATH_ROUNDS } from './tuning.ts';
import type { Character, Item } from './types.ts';
import { T, tileKey } from '../world/tiles.ts';

/** A map from strings: . grass, f forest, # wall, r rock, ~ shallows, m marsh, ^ grass on high ground. Row 0 is y = 0. */
function grid(rows: string[]): BattleMap {
  const code: Record<string, number> = { '.': T.GRASS, f: T.FOREST, '#': T.WALL, r: T.ROCK, '~': T.SHALLOWS, m: T.MARSH, '^': T.GRASS };
  return {
    terrainAt: (x, y) => (y >= 0 && y < rows.length && x >= 0 && x < rows[y].length ? code[rows[y][x]] : T.VOID),
    heightAt: (x, y) => (rows[y]?.[x] === '^' ? 6 : 4),
  };
}

const OPEN = grid(Array.from({ length: 21 }, () => '.'.repeat(21)));

function hero(advId: number, x: number, y: number, char: Character = simCharacter('warrior'), hp?: number): HeroSpec {
  return { advId, name: `Hero ${advId}`, x, y, hp: hp ?? derive(char).maxHp, char, deathMode: 'normal' };
}

function fight(heroes: HeroSpec[], foes: Array<{ kind: string; x: number; y: number; maxHp?: number }>, seed = 1): FightState {
  return createFight(
    { id: 1, plane: 'test', cx: 10, cy: 10, radius: 10, danger: 1, seed, source: { kind: 'wild' } },
    heroes,
    foes.map((f) => ({ kind: f.kind, x: f.x, y: f.y, maxHp: f.maxHp ?? 7 })),
  );
}

/** Puts `id` on turn with full movement, for testing one action in isolation. */
function turnOf(s: FightState, id: string, move = 6): void {
  s.turn = { id, move, acted: false, auto: 0 };
  s.turnIndex = s.order.indexOf(id);
}

const lastLog = (s: FightState) => s.log[s.log.length - 1];

describe('starting a fight', () => {
  test('initiative orders the turns, the first turn is set, a flavour line is written', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 15, y: 10 }, { kind: 'goblin', x: 15, y: 11 }]);
    assert.equal(s.status, 'active');
    assert.equal(s.order.length, 3);
    const inits = s.order.map((id) => (combatant(s, id) as Combatant).init);
    assert.deepEqual(inits, [...inits].sort((a, b) => b - a));
    assert.ok(s.turn);
    assert.ok(s.log.some((l) => l.kind === 'flavour'));
    assert.equal(combatant(s, 'm1')?.name, 'Goblin cutthroat 1', 'several of a kind are numbered');
  });

  test('the dice state never reaches players', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 15, y: 10 }]);
    assert.equal('rng' in publicFight(s), false);
    assert.equal('rng' in s, true);
  });
});

describe('moving', () => {
  test('up to 6 tiles; difficult ground costs 2, water 3; further is refused', () => {
    const map = grid(['.........', '.ffff....', '.~~~~....', '.........']);
    const s = fight([hero(1, 0, 0)], [{ kind: 'rat', x: 8, y: 3 }]);
    s.cx = 4;
    s.cy = 2;
    turnOf(s, 'h1');
    const { stops } = moveOptions(s, 'h1', map);
    assert.equal(stops.get(tileKey(6, 0))?.cost, 6);
    assert.equal(stops.has(tileKey(7, 0)), false);
    // Diagonal into forest at (1,1) costs 2.
    assert.equal(stops.get(tileKey(1, 1))?.cost, 2);
    assert.equal(stops.get(tileKey(0, 2))?.cost, 2, 'grass, two straight steps');
    assert.equal(stops.get(tileKey(1, 2))?.cost, 4, 'one step to (0,1), then 3 into the shallows');
    assert.deepEqual(act(s, 'h1', { a: 'move', x: 7, y: 0 }, map), { ok: false, error: 'out_of_reach' });
    assert.ok(act(s, 'h1', { a: 'move', x: 3, y: 0 }, map).ok);
    assert.equal(s.turn?.move, 3);
    assert.deepEqual(act(s, 'h1', { a: 'move', x: 7, y: 0 }, map), { ok: false, error: 'out_of_reach' });
    assert.ok(act(s, 'h1', { a: 'move', x: 6, y: 0 }, map).ok);
    assert.deepEqual(act(s, 'h1', { a: 'move', x: 5, y: 0 }, map), { ok: false, error: 'no_movement_left' });
  });

  test('you cannot walk through a foe or stop on anyone; you can pass an ally', () => {
    const map = grid(['#####', '.....', '#####']);
    const s = fight([hero(1, 0, 1), hero(2, 1, 1)], [{ kind: 'rat', x: 3, y: 1 }]);
    s.cx = 2;
    s.cy = 1;
    turnOf(s, 'h1');
    const { stops } = moveOptions(s, 'h1', map);
    assert.equal(stops.has(tileKey(1, 1)), false, 'not on an ally');
    assert.equal(stops.has(tileKey(2, 1)), true, 'through an ally');
    assert.equal(stops.has(tileKey(3, 1)), false, 'not on a foe');
    assert.equal(stops.has(tileKey(4, 1)), false, 'not through a foe');
  });

  test('outside the battle map, not your turn and junk are refused', () => {
    const s = fight([hero(1, 10, 10), hero(2, 11, 10)], [{ kind: 'rat', x: 15, y: 10 }]);
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h2', { a: 'move', x: 11, y: 11 }, OPEN), { ok: false, error: 'not_your_turn' });
    assert.deepEqual(act(s, 'h1', { a: 'move', x: 30, y: 10 }, OPEN), { ok: false, error: 'outside_fight' });
    assert.deepEqual(act(s, 'm1', { a: 'end' }, OPEN), { ok: false, error: 'not_in_fight' });
    for (const raw of [{ a: 'move', x: '1', y: 2 }, { a: 'move', x: 1.5, y: 2 }, { a: 'fly' }, { a: 'end', extra: 1 }, { a: 'attack', target: 'x1' }, { a: 'ability', ability: 'nuke' }, { a: 'item', item: -1 }]) {
      assert.ok('error' in parseAction(raw as Record<string, unknown>), JSON.stringify(raw));
    }
    assert.deepEqual(parseAction({ a: 'move', x: 3, y: 4 }), { a: 'move', x: 3, y: 4 });
    assert.deepEqual(parseAction({ t: 'fight', a: 'attack', target: 'm2' }), { a: 'attack', target: 'm2', thrown: false });
  });
});

describe('attacking', () => {
  test('melee needs a foe next to you; one action per turn', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 12, y: 10, maxHp: 50 }]);
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h1', { a: 'attack', target: 'm1' }, OPEN), { ok: false, error: 'not_adjacent' });
    assert.deepEqual(attackTargets(s, 'h1', OPEN), []);
    assert.ok(act(s, 'h1', { a: 'move', x: 11, y: 10 }, OPEN).ok);
    assert.deepEqual(attackTargets(s, 'h1', OPEN), ['m1']);
    assert.ok(act(s, 'h1', { a: 'attack', target: 'm1' }, OPEN).ok);
    assert.match(lastLog(s).text, /Guard 12/);
    assert.deepEqual(act(s, 'h1', { a: 'attack', target: 'm1' }, OPEN), { ok: false, error: 'already_acted' });
    assert.deepEqual(act(s, 'h1', { a: 'attack', target: 'm9' }, OPEN), { ok: false, error: 'already_acted' });
  });

  test('ranged: range and line of sight; walls block; trees give cover (+2)', () => {
    const map = grid(['..........', '..........', '....#.....', '..........', '.......f..']);
    const s = fight([hero(1, 0, 2, simCharacter('ranger'))], [{ kind: 'goblin', x: 8, y: 2, maxHp: 99 }, { kind: 'goblin', x: 8, y: 4, maxHp: 99 }]);
    s.cx = 5;
    s.cy = 2;
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h1', { a: 'attack', target: 'm1' }, map), { ok: false, error: 'out_of_range' }, 'the wall blocks the view');
    assert.ok(act(s, 'h1', { a: 'attack', target: 'm2' }, map).ok);
    assert.match(s.log.filter((l) => l.kind === 'action').pop()?.text ?? '', /cover.*Guard 14/, 'goblin Guard 12 + 2 for the tree');
  });

  test('high ground gives advantage at range (two dice)', () => {
    const map = grid(['^.........']);
    const s = fight([hero(1, 0, 0, simCharacter('ranger'))], [{ kind: 'goblin', x: 6, y: 0, maxHp: 99 }]);
    s.cx = 5;
    s.cy = 0;
    turnOf(s, 'h1');
    assert.ok(act(s, 'h1', { a: 'attack', target: 'm1' }, map).ok);
    const entry = s.log.filter((l) => l.dice).pop();
    assert.equal(entry?.dice?.[0].rolls.length, 2);
    assert.match(entry?.text ?? '', /high ground/);
    // Control: on level ground, one die.
    const flat = fight([hero(1, 1, 0, simCharacter('ranger'))], [{ kind: 'goblin', x: 7, y: 0, maxHp: 99 }]);
    flat.cx = 5;
    flat.cy = 0;
    turnOf(flat, 'h1');
    assert.ok(act(flat, 'h1', { a: 'attack', target: 'm1' }, map).ok);
    assert.equal(flat.log.filter((l) => l.dice).pop()?.dice?.[0].rolls.length, 1);
  });

  test('a natural 20 is a critical that doubles the dice', () => {
    let found = false;
    for (let seed = 1; seed < 400 && !found; seed++) {
      const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 11, y: 10, maxHp: 500 }], seed);
      turnOf(s, 'h1');
      act(s, 'h1', { a: 'attack', target: 'm1' }, OPEN);
      const e = s.log.filter((l) => l.dice).pop();
      if (e?.dice?.[0].rolls[0] === 20) {
        assert.equal(e.dice[0].result, 'crit');
        assert.equal(e.dice[1].rolls.length, 2, 'a d8 longsword rolls 2d8');
        found = true;
      }
    }
    assert.ok(found, 'some seed rolls a 20');
  });

  test('soak takes damage off every hit, never below 1', () => {
    const tough: Character = { ...simCharacter('warrior'), level: 4, talents: ['warrior.iron_hide', 'warrior.cleave', 'warrior.weapon_master', 'warrior.stubborn'] };
    let soaked = 0;
    let plain = 0;
    for (let seed = 1; seed < 200; seed++) {
      for (const [char, add] of [[tough, (n: number) => (soaked += n)], [{ ...tough, talents: tough.talents.slice(0, 3) }, (n: number) => (plain += n)]] as const) {
        const s = fight([hero(1, 10, 10, char, 999)], [{ kind: 'wolf', x: 11, y: 10 }], seed);
        const h = combatant(s, 'h1') as Combatant;
        h.hp = h.maxHp;
        turnOf(s, 'm1', 0);
        autoStep(s, OPEN, 'monster');
        autoStep(s, OPEN, 'monster');
        add(h.maxHp - h.hp);
      }
    }
    assert.ok(plain > 0);
    assert.ok(soaked < plain, `soaked ${soaked} vs plain ${plain}`);
  });
});

describe('abilities, items and help', () => {
  test('an ability spends a use; with none left it is refused; unknown abilities are refused', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 11, y: 10, maxHp: 500 }]);
    const h = combatant(s, 'h1') as Combatant;
    for (let i = 0; i < 2; i++) {
      turnOf(s, 'h1');
      assert.ok(act(s, 'h1', { a: 'ability', ability: 'challenge', target: 'm1' }, OPEN).ok);
    }
    assert.equal(h.uses.challenge, 0);
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h1', { a: 'ability', ability: 'challenge', target: 'm1' }, OPEN), { ok: false, error: 'no_uses_left' });
    assert.deepEqual(act(s, 'h1', { a: 'ability', ability: 'burst', x: 11, y: 10 }, OPEN), { ok: false, error: 'unknown_ability' });
  });

  test('Mend brings a downed ally back; a healer’s kit stabilises; no kit is refused', () => {
    const mystic = simCharacter('mystic');
    const s = fight([hero(1, 10, 10, mystic), hero(2, 11, 10)], [{ kind: 'goblin', x: 18, y: 18, maxHp: 99 }]);
    const down = combatant(s, 'h2') as Combatant;
    down.hp = 0;
    down.status = 'down';
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h1', { a: 'stabilise', target: 'h2' }, OPEN), { ok: false, error: 'no_kit' });
    assert.ok(act(s, 'h1', { a: 'ability', ability: 'mend', target: 'h2' }, OPEN).ok);
    assert.equal(down.status, 'up');
    assert.ok(down.hp > 0);
    // A kit: keep trying seeds until the Wits check passes; the kit is used up on success.
    let stabilised = false;
    for (let seed = 1; seed < 60 && !stabilised; seed++) {
      const kitChar: Character = { ...simCharacter('warrior'), items: [...simCharacter('warrior').items, { id: 77, base: 'kit', rarity: 'common', props: [], name: 'kit', namedBy: 'base', slot: null, banked: true }] };
      const f = fight([hero(1, 10, 10, kitChar), hero(2, 11, 10)], [{ kind: 'goblin', x: 18, y: 18 }], seed);
      const d = combatant(f, 'h2') as Combatant;
      d.hp = 0;
      d.status = 'down';
      turnOf(f, 'h1');
      const r = act(f, 'h1', { a: 'stabilise', target: 'h2' }, OPEN);
      assert.ok(r.ok);
      if ((d.status as string) === 'up') {
        stabilised = true;
        assert.equal(d.hp, 1);
        assert.deepEqual(r.ok && r.itemChanges, [{ k: 'consumed', id: 77 }]);
        assert.equal(kitChar.items.some((i) => i.id === 77), false);
      } else {
        assert.ok(kitChar.items.some((i) => i.id === 77), 'a failed check keeps the kit');
      }
    }
    assert.ok(stabilised);
  });

  test('a potion heals in a fight and is used up; a potion you do not own is refused', () => {
    const char = simCharacter('rogue');
    const s = fight([hero(1, 10, 10, char, 3)], [{ kind: 'goblin', x: 18, y: 18 }]);
    const potion = char.items.find((i) => i.base === 'potion') as Item;
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h1', { a: 'item', item: 9999 }, OPEN), { ok: false, error: 'not_your_item' });
    const r = act(s, 'h1', { a: 'item', item: potion.id }, OPEN);
    assert.ok(r.ok);
    assert.ok((combatant(s, 'h1') as Combatant).hp > 3);
    assert.equal(char.items.some((i) => i.id === potion.id), false);
  });

  test('Burst hits everything in the 3 x 3, friend or foe', () => {
    const arc = simCharacter('arcanist');
    const s = fight([hero(1, 5, 10, arc), hero(2, 10, 11)], [{ kind: 'goblin', x: 10, y: 10, maxHp: 99 }, { kind: 'goblin', x: 14, y: 10, maxHp: 99 }]);
    turnOf(s, 'h1');
    assert.ok(act(s, 'h1', { a: 'ability', ability: 'burst', x: 10, y: 10 }, OPEN).ok);
    assert.ok((combatant(s, 'm1') as Combatant).hp < 99);
    assert.ok((combatant(s, 'h2') as Combatant).hp < (combatant(s, 'h2') as Combatant).maxHp, 'the ally in the blast is hurt too');
    assert.equal((combatant(s, 'm2') as Combatant).hp, 99, 'outside the blast');
  });

  test('help gives an ally advantage on their next attack', () => {
    const s = fight([hero(1, 10, 10), hero(2, 11, 10)], [{ kind: 'goblin', x: 12, y: 10, maxHp: 99 }]);
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h1', { a: 'help', target: 'h1' }, OPEN), { ok: false, error: 'invalid_target' });
    assert.ok(act(s, 'h1', { a: 'help', target: 'h2' }, OPEN).ok);
    turnOf(s, 'h2');
    assert.ok(act(s, 'h2', { a: 'attack', target: 'm1' }, OPEN).ok);
    assert.equal(s.log.filter((l) => l.dice).pop()?.dice?.[0].rolls.length, 2);
  });
});

describe('down, fled, won and lost', () => {
  test('every adventurer down: the fight is lost', () => {
    const s = fight([hero(1, 10, 10, simCharacter('arcanist'), 1)], [{ kind: 'wolf', x: 11, y: 10 }, { kind: 'wolf', x: 9, y: 10 }]);
    for (let i = 0; i < 200 && s.status === 'active'; i++) {
      const mode = autoMode(s, () => true);
      if (mode) autoStep(s, OPEN, mode);
    }
    assert.equal(s.status, 'lost');
    assert.equal((combatant(s, 'h1') as Combatant).status, 'down');
    assert.ok((combatant(s, 'h1') as Combatant).downedBy?.startsWith('Mangy wolf'));
  });

  test('fleeing: free with no foe within 2 tiles; everyone fled = escaped', () => {
    const s = fight([hero(1, 2, 2)], [{ kind: 'rat', x: 15, y: 15 }]);
    turnOf(s, 'h1');
    assert.ok(act(s, 'h1', { a: 'flee' }, OPEN).ok);
    assert.equal((combatant(s, 'h1') as Combatant).status, 'fled');
    assert.equal(s.status, 'escaped');
  });

  test('all foes dead and nobody down: won', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'rat', x: 11, y: 10, maxHp: 1 }]);
    for (let seed = 0; seed < 50 && s.status === 'active'; seed++) {
      turnOf(s, 'h1');
      act(s, 'h1', { a: 'attack', target: 'm1' }, OPEN);
    }
    assert.equal(s.status, 'won');
  });

  test('won with an ally down: standing allies get AFTERMATH_ROUNDS rounds to stabilise them', () => {
    const s = fight([hero(1, 10, 10), hero(2, 11, 10)], [{ kind: 'rat', x: 12, y: 10, maxHp: 1 }]);
    const down = combatant(s, 'h1') as Combatant;
    down.status = 'down';
    down.hp = 0;
    (combatant(s, 'm1') as Combatant).status = 'dead';
    turnOf(s, 'h2');
    act(s, 'h2', { a: 'end' }, OPEN);
    assert.equal(s.status, 'active', 'not over while someone is down');
    for (let i = 0; i < 10 && s.status === 'active'; i++) act(s, 'h2', { a: 'end' }, OPEN);
    assert.equal(s.status, 'won');
    assert.ok(s.aftermath >= AFTERMATH_ROUNDS);
  });

  test('a hurt goblin runs; a rat never does', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 11, y: 10, maxHp: 10 }, { kind: 'rat', x: 9, y: 10, maxHp: 10 }]);
    (combatant(s, 'm1') as Combatant).hp = 2;
    (combatant(s, 'm2') as Combatant).hp = 1;
    turnOf(s, 'm1', 6);
    autoStep(s, OPEN, 'monster');
    assert.ok((combatant(s, 'm1') as Combatant).x - 10 >= 4, 'the goblin moved away');
    turnOf(s, 'm2', 6);
    autoStep(s, OPEN, 'monster');
    const rat = combatant(s, 'm2') as Combatant;
    assert.equal(Math.max(Math.abs(rat.x - 10), Math.abs(rat.y - 10)), 1, 'the rat stays on you');
  });
});

describe('shared fights and leaving', () => {
  test('a latecomer joins at the start of the next round, not before', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 15, y: 10, maxHp: 99 }]);
    assert.deepEqual(addLatecomer(s, hero(2, 12, 12), OPEN), { ok: true });
    assert.deepEqual(addLatecomer(s, hero(2, 12, 12), OPEN), { ok: false, error: 'already_in_fight' });
    assert.deepEqual(addLatecomer(s, hero(3, 40, 40), OPEN), { ok: false, error: 'too_far' });
    assert.equal(s.order.includes('h2'), false);
    const round = s.round;
    for (let i = 0; i < 20 && s.round === round; i++) {
      const mode = autoMode(s, () => true);
      if (mode) autoStep(s, OPEN, mode);
    }
    assert.equal(s.round, round + 1);
    assert.ok(s.order.includes('h2'));
  });

  test('defend: an absent player’s adventurer holds still and attacks what is next to it, else braces', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 16, y: 10, maxHp: 99 }]);
    turnOf(s, 'h1');
    assert.equal(autoMode(s, () => false), null, 'a connected player is waited for');
    assert.equal(autoMode(s, () => true), 'defend');
    autoStep(s, OPEN, 'defend');
    const h = combatant(s, 'h1') as Combatant;
    assert.deepEqual([h.x, h.y], [10, 10]);
    assert.ok(h.effects.some((e) => e.k === 'braced'));
    const t = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 11, y: 10, maxHp: 99 }]);
    turnOf(t, 'h1');
    autoStep(t, OPEN, 'defend');
    assert.match(t.log.filter((l) => l.dice).pop()?.text ?? '', /defends with Longsword at Goblin/);
  });

  test('a fight stored as JSON carries on exactly as the original would (restart)', () => {
    const play = (s: FightState): string => {
      for (let i = 0; i < 300 && s.status === 'active'; i++) {
        const mode = autoMode(s, () => true);
        if (mode) autoStep(s, OPEN, mode);
      }
      return JSON.stringify(s.log);
    };
    const a = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 13, y: 10 }, { kind: 'slinger', x: 16, y: 12 }], 99);
    for (let i = 0; i < 3; i++) {
      const mode = autoMode(a, () => true);
      if (mode) autoStep(a, OPEN, mode);
    }
    const copy = JSON.parse(JSON.stringify(a)) as FightState;
    assert.equal(play(a), play(copy));
    assert.ok(a.status !== 'active');
  });
});

describe('the Paladin', () => {
  const paladin = (talents: string[] = ['paladin.devotion']): Character => ({ ...simCharacter('paladin'), talents });

  test('Lay on Hands heals by touch from a pool, revives a downed ally, and the pool runs dry', () => {
    const p = paladin();
    const s = fight([hero(1, 10, 10, p), hero(2, 11, 10)], [{ kind: 'goblin', x: 18, y: 18, maxHp: 99 }]);
    const me = combatant(s, 'h1') as Combatant;
    assert.equal(me.uses.lay_on_hands, 10, '5 per level + 5 from Devotion');
    const ally = combatant(s, 'h2') as Combatant;
    ally.hp = 0;
    ally.status = 'down';
    turnOf(s, 'h1');
    assert.ok(act(s, 'h1', { a: 'ability', ability: 'lay_on_hands', target: 'h2' }, OPEN).ok);
    assert.equal(ally.status, 'up');
    assert.equal(ally.hp, 10);
    assert.equal(me.uses.lay_on_hands, 0);
    assert.equal(p.pool, 10, 'the spend is recorded on the character, refilled by a rest');
    ally.hp = 1;
    turnOf(s, 'h1');
    assert.deepEqual(act(s, 'h1', { a: 'ability', ability: 'lay_on_hands', target: 'h2' }, OPEN), { ok: false, error: 'no_uses_left' }, 'an empty pool is refused');
    assert.equal(ally.hp, 1);
    // Out of reach: two tiles away.
    const far = fight([hero(1, 10, 10, paladin()), hero(2, 12, 10, simCharacter('warrior'), 3)], [{ kind: 'goblin', x: 18, y: 18 }]);
    turnOf(far, 'h1');
    assert.deepEqual(act(far, 'h1', { a: 'ability', ability: 'lay_on_hands', target: 'h2' }, OPEN), { ok: false, error: 'not_adjacent' });
  });

  test('an aura gives allies next to the Paladin more Guard, but not the Paladin', () => {
    const s = fight([hero(1, 10, 10, paladin(['paladin.protector'])), hero(2, 11, 10)], [{ kind: 'slinger', x: 16, y: 10, maxHp: 99 }]);
    turnOf(s, 'm1', 0);
    autoStep(s, OPEN, 'monster');
    autoStep(s, OPEN, 'monster');
    const shot = s.log.filter((l) => l.dice).pop()?.text ?? '';
    const base = derive(simCharacter('warrior')).guard.total;
    assert.match(shot, new RegExp(`Guard ${base + 1}`), shot);
  });

  test('Intercept: the Paladin takes a melee hit meant for an ally next to them, once a round', () => {
    let tested = false;
    for (let seed = 1; seed < 80 && !tested; seed++) {
      const s = fight([hero(1, 10, 10, paladin(['paladin.devotion', 'paladin.intercept'])), hero(2, 11, 10)], [{ kind: 'goblin', x: 12, y: 10, maxHp: 99 }], seed);
      const ally = combatant(s, 'h2') as Combatant;
      const me = combatant(s, 'h1') as Combatant;
      const round = s.round;
      turnOf(s, 'm1', 0);
      autoStep(s, OPEN, 'monster');
      autoStep(s, OPEN, 'monster');
      if (s.log.some((l) => /steps in and takes/.test(l.text))) {
        assert.equal(ally.hp, ally.maxHp);
        assert.ok(me.hp < me.maxHp);
        assert.equal(me.reacted, round);
        tested = true;
      }
    }
    assert.ok(tested, 'some seed lands a hit');
  });

  test('Holy Strike adds 2d8, and more against a boss', () => {
    const p = paladin(['paladin.devotion', 'paladin.holy_strike']);
    let found = false;
    for (let seed = 1; seed < 60 && !found; seed++) {
      const s = fight([hero(1, 10, 10, p)], [{ kind: 'warchief', x: 11, y: 10, maxHp: 999 }], seed);
      turnOf(s, 'h1');
      assert.ok(act(s, 'h1', { a: 'ability', ability: 'holy_strike', target: 'm1' }, OPEN).ok);
      const e = s.log.filter((l) => l.dice).pop();
      if (e?.dice?.[0].result === 'hit') {
        assert.equal(e.dice[1].rolls.length, 4, 'd8 longsword + 2d8 + 1d8 against the boss');
        found = true;
      }
    }
    assert.ok(found);
  });
});

describe('ending a turn (hotfix 6 Dec 2026)', () => {
  test('ending a turn with the action unused is said in the log; after acting it is not', () => {
    const s = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 16, y: 10 }]);
    turnOf(s, 'h1');
    assert.equal(act(s, 'h1', { a: 'end' }, OPEN).ok, true);
    assert.ok(s.log.some((l) => l.text === 'Hero 1 holds back and does nothing this turn.'));
    const t = fight([hero(1, 10, 10)], [{ kind: 'goblin', x: 16, y: 10 }]);
    turnOf(t, 'h1');
    assert.equal(act(t, 'h1', { a: 'brace' }, OPEN).ok, true);
    const before = t.log.length;
    act(t, 'h1', { a: 'end' }, OPEN);
    assert.ok(!t.log.slice(before).some((l) => l.text.includes('holds back')));
  });
});
