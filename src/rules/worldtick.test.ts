// Phase 4b: the world tick's pure rules (when it runs, which regions, the
// small drifts, and the story moves' checks).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DAY_MS,
  PRICE_MAX,
  PRICE_STEP,
  ROAD_MAX,
  ROAD_MIN,
  activeRegions,
  londonParts,
  moveTarget,
  nextTickAt,
  owedAtBoot,
  priceDrift,
  relationDrift,
  retakeTonight,
  roadDrift,
  rulesPick,
  stanceStep,
  storyState,
  validateMoves,
} from './worldtick.ts';
import type { Move } from './worldtick.ts';

const clean = (t: unknown, max: number): string | null => (typeof t === 'string' && t.trim() ? t.trim().slice(0, max) : null);

describe('when the world turns', () => {
  test('04:00 London in winter (GMT) and in summer (BST)', () => {
    assert.equal(new Date(nextTickAt(Date.parse('2026-12-07T01:00:00Z'))).toISOString(), '2026-12-07T04:00:00.000Z');
    assert.equal(new Date(nextTickAt(Date.parse('2026-12-07T04:00:00Z'))).toISOString(), '2026-12-08T04:00:00.000Z', 'strictly after');
    assert.equal(new Date(nextTickAt(Date.parse('2026-07-01T02:59:00Z'))).toISOString(), '2026-07-01T03:00:00.000Z', '04:00 BST is 03:00 UTC');
    assert.equal(new Date(nextTickAt(Date.parse('2026-07-01T03:00:00Z'))).toISOString(), '2026-07-02T03:00:00.000Z');
  });

  test('across the clock changes (the last Sundays of March and October)', () => {
    // 29 March 2026: clocks go forward at 01:00 UTC. 04:00 BST that morning is 03:00 UTC.
    assert.equal(new Date(nextTickAt(Date.parse('2026-03-28T05:00:00Z'))).toISOString(), '2026-03-29T03:00:00.000Z');
    // 25 October 2026: clocks go back at 01:00 UTC. 04:00 GMT that morning is 04:00 UTC.
    assert.equal(new Date(nextTickAt(Date.parse('2026-10-24T04:00:00Z'))).toISOString(), '2026-10-25T04:00:00.000Z');
    const p = londonParts(Date.parse('2026-10-25T04:00:00Z'));
    assert.deepEqual([p.d, p.h, p.min], [25, 4, 0]);
  });

  test('owed at boot only when the last tick is over a day old; a world that never ticked waits', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    assert.equal(owedAtBoot(null, now), false);
    assert.equal(owedAtBoot(now - DAY_MS, now), false);
    assert.equal(owedAtBoot(now - DAY_MS - 1, now), true);
  });
});

describe('active regions', () => {
  test('Chebyshev 1 around every region an adventurer was in, the most recent first', () => {
    const out = activeRegions([
      { rx: 0, ry: 0, at: 100 },
      { rx: 5, ry: 5, at: 200 },
    ]);
    assert.equal(out.length, 18);
    assert.deepEqual(out[0], { rx: 5, ry: 5, lastAt: 200 }, 'where they stood counts before its neighbours');
    assert.ok(out.slice(1, 9).every((r) => Math.max(Math.abs(r.rx - 5), Math.abs(r.ry - 5)) === 1));
    assert.deepEqual(out[9], { rx: 0, ry: 0, lastAt: 100 });
  });

  test('overlapping rings are counted once, with the latest time', () => {
    const out = activeRegions([
      { rx: 0, ry: 0, at: 100 },
      { rx: 1, ry: 0, at: 300 },
    ]);
    assert.equal(out.length, 12);
    assert.equal(out.find((r) => r.rx === 0 && r.ry === 0)?.lastAt, 299);
  });

  test('nobody about: no active regions', () => {
    assert.deepEqual(activeRegions([]), []);
  });
});

describe('the small rules', () => {
  test('roads: worse after a raid or a band on the march, better after a band is broken, back to usual when quiet; bounded', () => {
    assert.equal(roadDrift(0, { raids: 1, bandsMarching: 0, bandsBroken: 0 }), 1);
    assert.equal(roadDrift(0, { raids: 0, bandsMarching: 1, bandsBroken: 0 }), 1);
    assert.equal(roadDrift(0, { raids: 0, bandsMarching: 0, bandsBroken: 1 }), -1);
    assert.equal(roadDrift(2, { raids: 0, bandsMarching: 0, bandsBroken: 0 }), 1);
    assert.equal(roadDrift(-1, { raids: 0, bandsMarching: 0, bandsBroken: 0 }), 0);
    assert.equal(roadDrift(0, { raids: 0, bandsMarching: 0, bandsBroken: 0 }), 0);
    assert.equal(roadDrift(ROAD_MAX, { raids: 3, bandsMarching: 0, bandsBroken: 0 }), ROAD_MAX);
    assert.equal(roadDrift(ROAD_MIN, { raids: 0, bandsMarching: 0, bandsBroken: 2 }), ROAD_MIN);
  });

  test('prices: dearer after raids and while hamlets are burnt, at most one step a night, back as they recover', () => {
    assert.equal(priceDrift(0, { recentRaids: 1, burnt: 1 }), PRICE_STEP, '7% wanted, one step of 4');
    assert.equal(priceDrift(4, { recentRaids: 1, burnt: 1 }), 7);
    assert.equal(priceDrift(7, { recentRaids: 0, burnt: 0 }), 3);
    assert.equal(priceDrift(3, { recentRaids: 0, burnt: 0 }), 0);
    assert.equal(priceDrift(PRICE_MAX, { recentRaids: 9, burnt: 9 }), PRICE_MAX);
  });

  test('stances step one at a time and stop at the ends', () => {
    assert.equal(stanceStep('neutral', -1), 'rival');
    assert.equal(stanceStep('war', -1), 'war');
    assert.equal(stanceStep('ally', 1), 'ally');
    assert.equal(stanceStep('rival', 1), 'neutral');
  });

  test('relations: a clash steps towards war; a quiet pair sometimes thaws towards neutral; deterministic', () => {
    assert.equal(relationDrift(1, 'a', 'b', 10, 'neutral', 1), 'rival');
    assert.equal(relationDrift(1, 'a', 'b', 10, 'neutral', 0), 'neutral', 'neutral stays neutral when quiet');
    const thaws = Array.from({ length: 200 }, (_, day) => relationDrift(1, 'a', 'b', day, 'war', 0)).filter((s) => s === 'rival').length;
    assert.ok(thaws > 5 && thaws < 45, `about one night in ten (${thaws} of 200)`);
    assert.equal(relationDrift(1, 'a', 'b', 77, 'war', 0), relationDrift(1, 'a', 'b', 77, 'war', 0));
    const cool = Array.from({ length: 200 }, (_, day) => relationDrift(1, 'a', 'b', day, 'ally', 0)).filter((s) => s === 'neutral').length;
    assert.ok(cool > 5, 'allies drift back to neutral too');
  });

  test('a ruler retakes on about one night in three', () => {
    const n = Array.from({ length: 300 }, (_, day) => retakeTonight(9, '0_0_p1', day)).filter(Boolean).length;
    assert.ok(n > 70 && n < 130, `${n} of 300`);
  });
});

describe('story moves', () => {
  const cands: Move[] = [
    { id: 'm1', k: 'npc_dies', npcId: 7, placeId: '0_0_p0', why: 'of a fever' },
    { id: 'm2', k: 'holding', placeId: '0_0_p3', from: 'f1', to: 'f2' },
    { id: 'm3', k: 'lair_cleared', placeId: '0_0_p3', from: 'f2' },
    { id: 'm4', k: 'road', delta: 1, by: 'f2' },
  ];
  const byId = new Map(cands.map((c) => [c.id, c]));

  test('the planner may pick only from the list, once per target, with text', () => {
    const ok = validateMoves({ moves: [{ id: 'm1', text: ' A death. ' }, { id: 'm4', text: 'Roads worse.' }] }, byId, 3, clean);
    assert.ok(ok.ok);
    assert.deepEqual(ok.moves.map((m) => [m.move.id, m.text]), [['m1', 'A death.'], ['m4', 'Roads worse.']]);
    for (const [raw, why] of [
      [null, 'not an object'],
      [[], 'not an object'],
      [{}, 'no moves'],
      [{ moves: [] }, '0 moves'],
      [{ moves: [{ id: 'm1', text: 'a' }, { id: 'm2', text: 'b' }, { id: 'm4', text: 'c' }, { id: 'm3', text: 'd' }] }, '4 moves'],
      [{ moves: [{ id: 'm9', text: 'x' }] }, 'move m9 is not a candidate'],
      [{ moves: [{ id: 'm2', text: 'x' }, { id: 'm3', text: 'y' }] }, 'two moves on place:0_0_p3'],
      [{ moves: [{ id: 'm1', text: '   ' }] }, 'a move without text'],
    ] as const) {
      const r = validateMoves(raw, byId, 3, clean);
      assert.ok(!r.ok);
      assert.equal(r.why, why);
    }
  });

  test('targets: a place, an NPC, a pair, the road', () => {
    assert.deepEqual(cands.map(moveTarget), ['npc:7', 'place:0_0_p3', 'place:0_0_p3', 'road']);
    assert.equal(moveTarget({ id: 'm5', k: 'stance', a: 'f1', b: 'f2', from: 'neutral', to: 'rival' }), 'pair:f1:f2');
  });

  test('the rules pick zero or one move, about half the nights, the same pick for the same night', () => {
    assert.equal(rulesPick(1, 0, 0, 5, []), null);
    const picks = Array.from({ length: 200 }, (_, day) => rulesPick(1, 0, 0, day, cands));
    const some = picks.filter(Boolean).length;
    assert.ok(some > 70 && some < 130, `${some} of 200`);
    assert.ok(picks.every((p) => p === null || cands.includes(p)));
    assert.equal(rulesPick(1, 0, 0, 11, cands), rulesPick(1, 0, 0, 11, cands));
  });

  test('story state: no AI, paused at the cap, paused past twice the day, otherwise on', () => {
    assert.equal(storyState({ ai: false, band: 'full', spentTodayGbp: 0, allowanceGbp: 1 }), 'no_ai');
    assert.equal(storyState({ ai: true, band: 'capped', spentTodayGbp: 0, allowanceGbp: 1 }), 'paused_cap');
    assert.equal(storyState({ ai: true, band: 'lean', spentTodayGbp: 2, allowanceGbp: 1 }), 'paused_band');
    assert.equal(storyState({ ai: true, band: 'lean', spentTodayGbp: 1.5, allowanceGbp: 1 }), 'on', 'lean keeps the story moves (spec 6.5)');
    assert.equal(storyState({ ai: true, band: 'full', spentTodayGbp: 0, allowanceGbp: 1 }), 'on');
  });
});
