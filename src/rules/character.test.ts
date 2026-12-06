import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  applyLevelChoice,
  checkBonus,
  derive,
  guardParts,
  levelForXp,
  maxHp,
  pendingLevel,
  startingGear,
  validateCreation,
  validatePointBuy,
  weaponAttack,
} from './character.ts';
import { d20, makeRng, modeFrom, rollDamage } from './dice.ts';
import { simCharacter } from './sim.ts';
import { talentChoices } from './talents.ts';
import { XP_FOR_LEVEL } from './tuning.ts';
import type { Character, Item } from './types.ts';

const good = { calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, skills: ['athletics', 'notice'], talent: 'warrior.iron_hide', deathMode: 'normal' };

describe('dice', () => {
  test('the same seed gives the same rolls; the state carries on the sequence', () => {
    const a = makeRng(42);
    const b = makeRng(42);
    const seqA = Array.from({ length: 20 }, () => a.next());
    assert.deepEqual(seqA, Array.from({ length: 20 }, () => b.next()));
    const c = makeRng(42);
    for (let i = 0; i < 10; i++) c.next();
    const resumed = makeRng(c.state());
    assert.deepEqual(Array.from({ length: 10 }, () => resumed.next()), seqA.slice(10));
    assert.notDeepEqual(Array.from({ length: 5 }, () => makeRng(43).next()), seqA.slice(0, 5));
  });

  test('advantage keeps the better of two, disadvantage the worse; they cancel', () => {
    const rng = makeRng(7);
    for (let i = 0; i < 200; i++) {
      const adv = d20(rng, 'advantage');
      assert.equal(adv.rolls.length, 2);
      assert.equal(adv.kept, Math.max(...adv.rolls));
      const dis = d20(rng, 'disadvantage');
      assert.equal(dis.kept, Math.min(...dis.rolls));
      const n = d20(rng, 'normal');
      assert.equal(n.rolls.length, 1);
      assert.ok(n.kept >= 1 && n.kept <= 20);
    }
    assert.equal(modeFrom(1, 1), 'normal');
    assert.equal(modeFrom(2, 1), 'normal');
    assert.equal(modeFrom(1, 0), 'advantage');
    assert.equal(modeFrom(0, 3), 'disadvantage');
  });

  test('a critical rolls twice the dice', () => {
    const normal = rollDamage(makeRng(3), [{ n: 1, d: 8 }], 2, false);
    const crit = rollDamage(makeRng(3), [{ n: 1, d: 8 }], 2, true);
    assert.equal(normal.rolls.length, 1);
    assert.equal(crit.rolls.length, 2);
    assert.equal(crit.total, crit.rolls[0] + crit.rolls[1] + 2);
  });
});

describe('creation', () => {
  test('a good creation passes', () => {
    const r = validateCreation(good);
    assert.ok(r.ok, JSON.stringify(r));
  });

  test('a bad point buy is refused, never corrected', () => {
    for (const stats of [
      { might: 3, agility: 3, wits: 1, spirit: 0 }, // 7
      { might: 2, agility: 2, wits: 1, spirit: 0 }, // 5
      { might: 4, agility: 2, wits: 0, spirit: 0 }, // over 3
      { might: -1, agility: 3, wits: 3, spirit: 1 },
      { might: 1.5, agility: 1.5, wits: 2, spirit: 1 },
      { might: 3, agility: 3 },
      { might: 3, agility: 3, wits: 0, spirit: 0, luck: 0 },
      { might: '3', agility: 3, wits: 0, spirit: 0 },
      null,
      [3, 3, 0, 0],
    ]) {
      const r = validatePointBuy(stats);
      assert.equal(r.ok, false, JSON.stringify(stats));
    }
    // Positive control: each edge that is allowed.
    assert.ok(validatePointBuy({ might: 3, agility: 3, wits: 0, spirit: 0 }).ok);
    assert.ok(validatePointBuy({ might: 0, agility: 0, wits: 3, spirit: 3 }).ok);
  });

  test('skills, calling, talent and death mode are each checked', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...good, skills: ['athletics'] }, 'invalid_skills'],
      [{ ...good, skills: ['athletics', 'athletics'] }, 'invalid_skills'],
      [{ ...good, skills: ['athletics', 'flying'] }, 'invalid_skills'],
      [{ ...good, skills: ['athletics', 'notice', 'lore'] }, 'invalid_skills'],
      [{ ...good, calling: 'bard' }, 'invalid_calling'],
      [{ ...good, talent: 'ranger.tracker' }, 'invalid_talent'],
      [{ ...good, talent: 'warrior.cleave' }, 'invalid_talent'],
      [{ ...good, deathMode: 'easy' }, 'invalid_death_mode'],
      [{ ...good, deathMode: undefined }, 'invalid_death_mode'],
      [{ ...good, level: 5 }, 'unknown_field'],
    ];
    for (const [body, error] of cases) {
      const r = validateCreation(body);
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.error, error, JSON.stringify(body));
    }
  });

  test('starting gear: one item per slot equipped, the rest in the pack', () => {
    for (const calling of ['warrior', 'ranger', 'rogue', 'mystic', 'arcanist'] as const) {
      const gear = startingGear(calling);
      const slots = gear.filter((g) => g.slot).map((g) => g.slot);
      assert.equal(new Set(slots).size, slots.length, calling);
      assert.ok(slots.includes('weapon'), calling);
      assert.ok(gear.some((g) => g.base === 'potion' && g.slot === null), calling);
    }
  });
});

describe('derived numbers', () => {
  const plain = (over: Partial<Character> = {}): Character => ({ calling: 'warrior', stats: { might: 0, agility: 0, wits: 3, spirit: 3 }, scars: [], skills: [], talents: [], level: 1, items: [], ...over });

  test('HP: 10 + 2 x Might at level 1, then 5 + Might per level', () => {
    assert.equal(maxHp(plain()), 10);
    assert.equal(maxHp(plain({ stats: { might: 3, agility: 0, wits: 3, spirit: 0 } })), 16);
    assert.equal(maxHp(plain({ stats: { might: 3, agility: 0, wits: 3, spirit: 0 }, level: 2 })), 24);
    assert.equal(maxHp(plain({ stats: { might: 6, agility: 0, wits: 0, spirit: 0 }, level: 10 })), 10 + 12 + 9 * 11);
  });

  test('Guard: 10 + Agility (capped by armour) + armour + shield', () => {
    let id = 1;
    const it = (base: string, slot: Item['slot']): Item => ({ id: id++, base, rarity: 'common', props: [], name: base, namedBy: 'base', slot, banked: true });
    const agile = { might: 0, agility: 3, wits: 3, spirit: 0 };
    assert.equal(guardParts(plain({ stats: agile })).total, 13);
    assert.equal(guardParts(plain({ stats: agile, items: [it('leather', 'armour')] })).total, 15);
    // Mail caps Agility at 1: 10 + 1 + 4.
    assert.equal(guardParts(plain({ stats: agile, items: [it('mail', 'armour')] })).total, 15);
    assert.equal(guardParts(plain({ stats: agile, items: [it('mail', 'armour'), it('shield', 'shield')] })).total, 17);
    // An item in the pack does nothing.
    assert.equal(guardParts(plain({ stats: agile, items: [it('shield', null)] })).total, 13);
  });

  test('scars lower a stat by 1, never below 0, and that flows into HP', () => {
    const c = plain({ stats: { might: 1, agility: 0, wits: 3, spirit: 2 } });
    assert.equal(maxHp({ ...c, scars: ['might'] }), 10);
    assert.equal(maxHp({ ...c, scars: ['might', 'might'] }), 10);
    assert.equal(derive({ ...c, scars: ['spirit'] }).stats.spirit, 1);
    assert.equal(derive(c).stats.spirit, 2);
  });

  test('checks: stat + 2 if trained', () => {
    const c = plain({ stats: { might: 0, agility: 2, wits: 2, spirit: 2 }, skills: ['stealth'] });
    assert.equal(checkBonus(c, 'stealth', 'agility'), 4);
    assert.equal(checkBonus(c, 'athletics', 'agility'), 2);
  });

  test('attacks: stat + 2 if proficient; the weapon die and stat for damage', () => {
    const ranger = simCharacter('ranger', 1);
    const bow = ranger.items.find((i) => i.base === 'shortbow') as Item;
    const p = weaponAttack(ranger, bow);
    assert.equal(p.cat, 'ranged');
    assert.equal(p.hit, 3 + 2 + 1); // Agility 3, proficient, Steady Aim (talent 0)
    assert.deepEqual(p.dice, [{ n: 1, d: 6 }]);
    assert.equal(p.damage, 3);
    // An Arcanist swinging a longsword is not proficient.
    const arc = simCharacter('arcanist');
    const sword: Item = { id: 99, base: 'longsword', rarity: 'common', props: [], name: 'Longsword', namedBy: 'base', slot: 'weapon', banked: true };
    assert.equal(weaponAttack(arc, sword).hit, 0);
    // Properties: keen adds to hit, brutal to damage, vicious widens the critical range.
    const keen = weaponAttack(arc, { ...sword, props: [{ p: 'keen', r: 2 }, { p: 'brutal', r: 1 }, { p: 'vicious', r: 1 }] });
    assert.equal(keen.hit, 2);
    assert.equal(keen.damage, 1);
    assert.equal(keen.critMin, 19);
  });

  test('derive gives the calling ability with its uses', () => {
    for (const calling of ['warrior', 'ranger', 'rogue', 'mystic', 'arcanist'] as const) {
      const d = derive(simCharacter(calling));
      assert.ok(d.abilities.length >= 1, calling);
      assert.ok(d.abilities.every((a) => a.uses > 0), calling);
    }
  });
});

describe('levels', () => {
  test('XP thresholds give levels 1 to 10', () => {
    assert.equal(levelForXp(0), 1);
    assert.equal(levelForXp(XP_FOR_LEVEL[2] - 1), 1);
    assert.equal(levelForXp(XP_FOR_LEVEL[2]), 2);
    assert.equal(levelForXp(XP_FOR_LEVEL[10]), 10);
    assert.equal(levelForXp(10 ** 9), 10);
  });

  test('a level-up choice: a talent from that level, plus a stat point at 3, 6 and 9', () => {
    let c: Character = { ...simCharacter('warrior'), level: 3 };
    assert.equal(pendingLevel(c), 2);
    const [a] = talentChoices('warrior', 2) as readonly [string, string];
    assert.equal(applyLevelChoice(c, 'warrior.toughness', undefined).ok, false, 'a talent from another level');
    assert.equal(applyLevelChoice(c, a, 'might').ok, false, 'level 2 gives no stat point');
    let r = applyLevelChoice(c, a, undefined);
    assert.ok(r.ok);
    c = r.character;
    assert.equal(pendingLevel(c), 3);
    const [b] = talentChoices('warrior', 3) as readonly [string, string];
    assert.equal(applyLevelChoice(c, b, undefined).ok, false, 'level 3 needs a stat');
    assert.equal(applyLevelChoice(c, b, 'luck').ok, false);
    r = applyLevelChoice(c, b, 'wits');
    assert.ok(r.ok);
    assert.equal(r.character.stats.wits, c.stats.wits + 1);
    assert.equal(pendingLevel(r.character), null);
    assert.equal(applyLevelChoice(r.character, b, undefined).ok, false, 'nothing pending');
  });

  test('a stat never goes above 6', () => {
    const c: Character = { ...simCharacter('warrior'), level: 3, stats: { might: 6, agility: 0, wits: 0, spirit: 0 }, talents: ['warrior.iron_hide', 'warrior.cleave'] };
    const [b] = talentChoices('warrior', 3) as readonly [string, string];
    const r = applyLevelChoice(c, b, 'might');
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'stat_at_max');
    assert.ok(applyLevelChoice(c, b, 'agility').ok);
  });
});
