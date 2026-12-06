import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { makeRng } from './dice.ts';
import { ALL_TEMPLATES, roundLine } from './flavour.ts';
import { canRestMode, healedSoFar, potionHeal, restCheck, restPlan } from './healing.ts';
import { BASES, itemValue, lootItem, makeItem, propRank, rollLoot } from './items.ts';
import { simCharacter } from './sim.ts';
import { MEDITATE_MULT, PRAY_MULT, REST_MAX_MS, REST_MS_PER_HP } from './tuning.ts';

const mystic = simCharacter('mystic');
const warrior = simCharacter('warrior');

describe('rest', () => {
  test('rest time grows with missing HP; full HP needs no rest', () => {
    const full = restPlan(0, warrior, 'plain', false);
    assert.equal(full.ms, 0);
    assert.equal(full.rate, 0);
    const a = restPlan(2, warrior, 'plain', false);
    const b = restPlan(8, warrior, 'plain', false);
    assert.equal(a.ms, 2 * REST_MS_PER_HP);
    assert.equal(b.ms, 8 * REST_MS_PER_HP);
    assert.ok(b.ms > a.ms);
  });

  test('the cap holds: a huge wound still rests within REST_MAX_MS (the rate rises instead)', () => {
    const big = restPlan(500, warrior, 'plain', false);
    assert.equal(big.ms, REST_MAX_MS);
    assert.ok(big.rate > restPlan(10, warrior, 'plain', false).rate);
    // Control: just under the cap is not clipped.
    const under = Math.floor(REST_MAX_MS / REST_MS_PER_HP) - 1;
    assert.equal(restPlan(under, warrior, 'plain', false).ms, under * REST_MS_PER_HP);
  });

  test('meditating and praying each beat a plain rest; prayer is stronger and Mystic only', () => {
    const plain = restPlan(10, mystic, 'plain', false).ms;
    const med = restPlan(10, mystic, 'meditate', true);
    const pray = restPlan(10, mystic, 'pray', true);
    assert.equal(med.mult, MEDITATE_MULT);
    assert.equal(pray.mult, PRAY_MULT);
    assert.ok(med.ms < plain);
    assert.ok(pray.ms < med.ms);
    assert.equal(canRestMode(mystic, 'pray'), true);
    assert.equal(canRestMode(warrior, 'pray'), false);
    assert.equal(canRestMode(warrior, 'meditate'), true);
  });

  test('a failed check gives a plain rest', () => {
    assert.equal(restPlan(10, mystic, 'pray', false).ms, restPlan(10, mystic, 'plain', false).ms);
    assert.equal(restPlan(10, warrior, 'meditate', false).mult, 1);
  });

  test('the Serene talent makes prayer stronger still', () => {
    const serene = { ...mystic, talents: [...mystic.talents, 'mystic.serene'] };
    assert.ok(restPlan(10, serene, 'pray', true).ms < restPlan(10, mystic, 'pray', true).ms);
    assert.equal(restPlan(10, serene, 'meditate', true).ms, restPlan(10, mystic, 'meditate', true).ms, 'meditation is unchanged');
  });

  test('healing accrues over time; stopping part way keeps what was healed', () => {
    const plan = restPlan(10, warrior, 'plain', false);
    assert.equal(healedSoFar(plan, 10, 0), 0);
    const half = healedSoFar(plan, 10, plan.ms / 2);
    assert.ok(half >= 4 && half <= 5);
    assert.equal(healedSoFar(plan, 10, plan.ms), 10);
    assert.equal(healedSoFar(plan, 10, plan.ms * 5), 10, 'never more than was missing');
  });

  test('the Spirit check: d20 + Spirit against 12, deterministic from the seed', () => {
    const a = restCheck(makeRng(5), mystic);
    const b = restCheck(makeRng(5), mystic);
    assert.deepEqual(a, b);
    assert.equal(a.total, a.rolls[0] + mystic.stats.spirit);
    assert.equal(a.passed, a.total >= 12);
  });
});

describe('potions and loot', () => {
  test('potion tiers scale with rarity', () => {
    const avg = (r: 'common' | 'rare') => {
      const rng = makeRng(1);
      let t = 0;
      for (let i = 0; i < 500; i++) t += potionHeal(rng, r).total;
      return t / 500;
    };
    assert.ok(avg('rare') > avg('common') * 2);
    assert.equal(makeItem(makeRng(1), 'potion', 5, 'rare').name, 'Superior healing potion');
  });

  test('items: 0 to 3 properties by rarity; rare and legendary get template names', () => {
    const rng = makeRng(9);
    for (const rarity of ['common', 'uncommon', 'rare', 'legendary'] as const) {
      const it = makeItem(rng, 'longsword', 4, rarity);
      assert.equal(it.props.length, { common: 0, uncommon: 1, rare: 2, legendary: 3 }[rarity]);
      assert.equal(it.namedBy, rarity === 'rare' || rarity === 'legendary' ? 'template' : 'base');
      assert.ok(itemValue(it) >= BASES.longsword.price);
    }
    assert.equal(propRank(1), 1);
    assert.equal(propRank(5), 2);
    assert.equal(propRank(10), 3);
  });

  test('higher danger gives rarer loot on average', () => {
    const score = (danger: number) => {
      const rng = makeRng(3);
      let s = 0;
      for (let i = 0; i < 2000; i++) s += lootItem(rng, danger).props.length;
      return s;
    };
    assert.ok(score(10) > score(1) * 1.5);
  });

  test('a boss always drops a rare or better item', () => {
    for (let seed = 0; seed < 50; seed++) {
      const loot = rollLoot(makeRng(seed), 1, [{ gold: [1, 2], dropChance: 1, boss: true }]);
      assert.ok(['rare', 'legendary'].includes(loot.items[0].rarity));
      assert.ok(loot.gold >= 1 && loot.gold <= 2);
    }
  });
});

describe('flavour', () => {
  test('one varied line per round; no em dashes and nothing empty', () => {
    for (const t of ALL_TEMPLATES) {
      assert.ok(t.length > 10);
      assert.equal(t.includes('\u2014'), false, t);
    }
    const rng = makeRng(2);
    const lines = new Set<string>();
    for (let r = 1; r <= 30; r++) lines.add(roundLine(rng, { round: r, hero: 'Ada', foe: 'Wolf', heroHurt: r % 3 === 0, foeHurt: r % 4 === 0, down: null }));
    assert.ok(lines.size >= 8);
    assert.ok([...lines].every((l) => !l.includes('{')));
  });
});

describe('Paladin prayer', () => {
  test('stronger than meditating, weaker than a Mystic', () => {
    const paladin = simCharacter('paladin');
    const pal = restPlan(10, paladin, 'pray', true).ms;
    assert.ok(pal < restPlan(10, paladin, 'meditate', true).ms);
    assert.ok(pal > restPlan(10, mystic, 'pray', true).ms);
    assert.equal(canRestMode(paladin, 'pray'), true);
  });
});
