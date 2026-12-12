import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLOCK_SPEED, CLOCK_START_MS, GAME_DAY_MS, clockText, gameDay, gameTime, midnightsBetween, nthMidnightAfter, phaseOf, realAt } from './clock.ts';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-12T09:00:00.000Z');
const e = { epochAt: T0, gameMs: CLOCK_START_MS };

test('the clock starts at day 1, 08:00 and runs at one game day per 4 real hours', () => {
  assert.equal(CLOCK_SPEED, 6);
  assert.equal(clockText(gameTime(e, T0)), '08:00');
  assert.equal(gameDay(gameTime(e, T0)), 1);
  assert.equal(gameTime(e, T0 + 4 * HOUR) - gameTime(e, T0), GAME_DAY_MS);
  // 10 real seconds is one game minute.
  assert.equal(clockText(gameTime(e, T0 + 10_000)), '08:01');
  assert.equal(clockText(gameTime(e, T0 + 9_999)), '08:00');
  assert.equal(realAt(e, gameTime(e, T0 + 123_456)), T0 + 123_456);
});

test('phases change exactly at their boundaries', () => {
  const at = (h: number, m = 0): number => h * HOUR + m * 60_000;
  assert.equal(phaseOf(at(4, 59)), 'night');
  assert.equal(phaseOf(at(5)), 'dawn');
  assert.equal(phaseOf(at(6, 59)), 'dawn');
  assert.equal(phaseOf(at(7)), 'day');
  assert.equal(phaseOf(at(17, 59)), 'day');
  assert.equal(phaseOf(at(18)), 'dusk');
  assert.equal(phaseOf(at(19, 59)), 'dusk');
  assert.equal(phaseOf(at(20)), 'night');
  assert.equal(phaseOf(at(23, 59)), 'night');
  assert.equal(phaseOf(GAME_DAY_MS), 'night');
  assert.equal(phaseOf(GAME_DAY_MS + at(12)), 'day');
  assert.equal(clockText(GAME_DAY_MS + at(23, 18)), '23:18');
  assert.equal(gameDay(GAME_DAY_MS + at(23, 18)), 2);
});

test('midnights between two real moments', () => {
  // 08:00 to 23:59 on day 1: none. 16 game hours later is 00:00 of day 2: one.
  assert.equal(midnightsBetween(e, T0, T0 + (16 * HOUR) / 6 - 1), 0);
  assert.equal(midnightsBetween(e, T0, T0 + (16 * HOUR) / 6), 1);
  // Three real days is 18 game days.
  assert.equal(midnightsBetween(e, T0, T0 + 3 * 24 * HOUR), 18);
  assert.equal(midnightsBetween(e, T0 + HOUR, T0), 0);
  assert.equal(nthMidnightAfter(CLOCK_START_MS, 1), GAME_DAY_MS);
  assert.equal(nthMidnightAfter(CLOCK_START_MS, 3), 3 * GAME_DAY_MS);
  assert.equal(nthMidnightAfter(GAME_DAY_MS, 1), 2 * GAME_DAY_MS);
});

test('the clock is the same after a restart: it depends only on the stored epochs and real time', () => {
  const later = T0 + 7 * HOUR + 1234;
  const before = gameTime(e, later);
  const reloaded = JSON.parse(JSON.stringify(e)) as typeof e;
  assert.equal(gameTime(reloaded, later), before);
});
