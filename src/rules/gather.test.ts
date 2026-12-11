// What the ground gives (11 Dec 2026): terrain decides, nothing on roads,
// sand or water; a passed check brings in the tuned yield, more when passed
// well, nothing on a failure. Pure.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { GATHER_NAMES, gatherSpot, gatherYield } from './gather.ts';
import { GATHER_GREAT_BONUS, GATHER_GREAT_MARGIN, GATHER_YIELD } from './tuning.ts';
import { T } from '../world/tiles.ts';

/** A ground of one terrain, with optional tiles set by "x,y". */
function ground(base: number, set: Record<string, number> = {}): (x: number, y: number) => number {
  return (x, y) => set[`${x},${y}`] ?? base;
}

describe('gatherSpot', () => {
  test('terrain decides what can be found', () => {
    assert.equal(gatherSpot(ground(T.FOREST), 0, 0, false)?.material, 'wood');
    assert.equal(gatherSpot(ground(T.MARSH), 0, 0, false)?.material, 'wood');
    assert.equal(gatherSpot(ground(T.GRASS), 0, 0, false)?.material, 'hide');
    assert.equal(gatherSpot(ground(T.STONY), 0, 0, false)?.material, 'metal');
    assert.equal(gatherSpot(ground(T.GRASS, { '1,0': T.ROCK }), 0, 0, false)?.material, 'metal', 'beside a rock face');
    assert.equal(gatherSpot(ground(T.GRASS, { '1,0': T.ROCK, '1,1': T.ROCK, '0,1': T.ROCK }), 0, 0, false)?.material, 'gem', 'where the rock crowds in');
    assert.equal(gatherSpot(ground(T.PASS), 0, 0, false)?.material, 'gem');
    assert.equal(gatherSpot(ground(T.GRASS), 0, 0, true)?.material, 'metal', 'by a ruin: old iron');
  });

  test('nothing on roads, bridges, sand, paving or water', () => {
    for (const t of [T.ROAD, T.BRIDGE, T.SAND, T.FLOOR, T.SHALLOWS, T.FORD, T.WATER, T.RIVER, T.VOID]) assert.equal(gatherSpot(ground(t), 0, 0, false), null, `terrain ${t}`);
    // Water never gives, even by a ruin.
    assert.equal(gatherSpot(ground(T.SHALLOWS), 0, 0, true), null);
  });

  test('each find names a real stat, skill and house difficulty, and its words carry no em dash', () => {
    for (const t of [T.FOREST, T.MARSH, T.GRASS, T.STONY, T.PASS]) {
      const s = gatherSpot(ground(t), 0, 0, false);
      assert.ok(s);
      assert.ok(['might', 'agility', 'wits', 'spirit'].includes(s.stat));
      assert.ok(['survival', 'notice', 'athletics'].includes(s.skill));
      assert.ok(['easy', 'normal', 'hard'].includes(s.difficulty));
      assert.ok(!s.what.includes('—'));
    }
    assert.ok(Object.values(GATHER_NAMES).every((n) => !n.includes('—')));
  });
});

describe('gatherYield', () => {
  test('nothing on a failed check, the tuned yield on a pass, a bonus when passed well', () => {
    const spot = gatherSpot(ground(T.FOREST), 0, 0, false);
    assert.ok(spot);
    assert.equal(gatherYield(spot, { passed: false, total: 7, dc: 8 }), 0);
    assert.equal(gatherYield(spot, { passed: true, total: 8, dc: 8 }), GATHER_YIELD.wood);
    assert.equal(gatherYield(spot, { passed: true, total: 8 + GATHER_GREAT_MARGIN - 1, dc: 8 }), GATHER_YIELD.wood);
    assert.equal(gatherYield(spot, { passed: true, total: 8 + GATHER_GREAT_MARGIN, dc: 8 }), GATHER_YIELD.wood + GATHER_GREAT_BONUS);
  });
});
