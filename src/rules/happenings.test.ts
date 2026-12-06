// Phase 3b: happenings on the road (pure). Where and how often they come, the
// options each kind offers, outcomes only through checks, fights and capped
// table rewards, and the words the fallback parser maps to options.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { startingGear } from './character.ts';
import type { Rng } from './dice.ts';
import { makeRng } from './dice.ts';
import { HAPPENING_KINDS, happeningChance, happeningGold, happeningTemplate, makeHappening, matchOption, resolveOption } from './happenings.ts';
import type { HappeningFacts } from './happenings.ts';
import { roamerFoes } from './life.ts';
import { HAPPENING_GOLD_MAX, HAPPENING_GRACE, HAPPENING_PER_TILE_OFFROAD, HAPPENING_PER_TILE_ROAD } from './tuning.ts';
import type { Character } from './types.ts';

const HIGH: Rng = { next: () => 0.999, state: () => 1 };
const LOW: Rng = { next: () => 0, state: () => 1 };

function warrior(): Character {
  return { calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, scars: [], skills: ['athletics', 'notice'], talents: ['warrior.iron_hide'], level: 1, items: startingGear('warrior').map((g, i) => ({ ...g, id: i + 1, banked: true, slot: g.slot })), pool: 0 };
}

const foesFor = (want: 'hunters' | 'dead') => ({ foes: roamerFoes(makeRng(3), want === 'dead' ? 'undead' : 'bandits', 3), label: want === 'dead' ? 'the restless dead' : 'bandits' });

function ofKind(kind: string): HappeningFacts {
  for (let seed = 1; seed < 500; seed++) {
    const f = makeHappening(makeRng(seed), 3, 'Agna Hale', foesFor);
    if (f.kind === kind) return f;
  }
  throw new Error(`no ${kind}`);
}

describe('where and how often', () => {
  test('none within the grace; more on roads than off them', () => {
    assert.equal(happeningChance({ onRoad: true, stepsSinceLast: HAPPENING_GRACE - 1 }), 0);
    assert.equal(happeningChance({ onRoad: true, stepsSinceLast: HAPPENING_GRACE }), HAPPENING_PER_TILE_ROAD);
    assert.equal(happeningChance({ onRoad: false, stepsSinceLast: 500 }), HAPPENING_PER_TILE_OFFROAD);
    assert.ok(HAPPENING_PER_TILE_ROAD > HAPPENING_PER_TILE_OFFROAD);
  });

  test('every kind can come up, with its own options; fights only where a fight belongs', () => {
    for (const k of HAPPENING_KINDS) {
      const f = ofKind(k);
      assert.ok(f.options.some((o) => o.id === 'leave'), `${k} can always be left`);
      assert.ok(f.options.length >= 2);
      assert.equal(f.foes.length > 0, k === 'ambush' || k === 'fleeing' || k === 'body', `${k} foes`);
      const t = happeningTemplate(f);
      for (const o of f.options) assert.ok(t.includes(o.label), `${k}: the template names "${o.label}"`);
    }
  });
});

describe('outcomes come only from the engine', () => {
  test('a passed check pays from the tables (capped); a failed one pays nothing', () => {
    const cart = ofKind('cart');
    const won = resolveOption(HIGH, cart, 'help', warrior(), 'Ada');
    assert.ok(won && won.passed && won.check?.passed);
    assert.ok(won && won.gold > 0 && won.gold <= HAPPENING_GOLD_MAX);
    assert.ok(won && won.xp > 0);
    assert.equal(won?.fight, false);
    const lost = resolveOption(LOW, cart, 'help', warrior(), 'Ada');
    assert.ok(lost && !lost.passed);
    assert.deepEqual([lost?.gold, lost?.xp, lost?.item], [0, 0, null]);
    for (let d = 1; d <= 50; d++) assert.ok(happeningGold(HIGH, d) <= HAPPENING_GOLD_MAX);
  });

  test('joining an ambush always starts its fight; hiding a runner starts it only on a failed check; searching a body only on a natural 1', () => {
    const amb = resolveOption(HIGH, ofKind('ambush'), 'join', warrior(), 'Ada');
    assert.ok(amb?.fight && amb.fightGold > 0 && amb.gold === 0, 'the reward waits for the win');
    assert.equal(resolveOption(HIGH, ofKind('fleeing'), 'hide', warrior(), 'Ada')?.fight, false);
    assert.equal(resolveOption(LOW, ofKind('fleeing'), 'hide', warrior(), 'Ada')?.fight, true);
    assert.equal(resolveOption(LOW, ofKind('body'), 'search', warrior(), 'Ada')?.fight, true, 'a 1: the dead (or the rats) stir');
    assert.equal(resolveOption(HIGH, ofKind('body'), 'search', warrior(), 'Ada')?.fight, false);
    assert.equal(resolveOption(HIGH, ofKind('cart'), 'leave', warrior(), 'Ada')?.fight, false);
  });

  test('an option the happening does not offer is refused', () => {
    assert.equal(resolveOption(HIGH, ofKind('cart'), 'join', warrior(), 'Ada'), null);
  });
});

describe('typed words choose options when there is no AI', () => {
  test('natural phrasings map to the right option, and nonsense to none', () => {
    const cart = ofKind('cart');
    assert.equal(matchOption('I help him lift the cart', cart), 'help');
    assert.equal(matchOption('Let me rummage through the load', cart), 'search');
    assert.equal(matchOption('not my problem, walk on', cart), 'leave');
    assert.equal(matchOption('sing a song', cart), null);
    const amb = ofKind('ambush');
    assert.equal(matchOption('Charge in and save them!', amb), 'join');
    const body = ofKind('body');
    assert.equal(matchOption('we should bury the poor soul', body), 'bury');
  });
});
