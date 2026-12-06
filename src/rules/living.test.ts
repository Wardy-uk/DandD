// Phase 3b: the band timeline and the news (pure). Every time is an anchored
// number passed in; nothing reads a clock.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { makeRng } from './dice.ts';
import { DAY_MS, agoText, bandFormsAt, bandFormsOn, bandName, bandPosition, buildNews, raidDead, travelMs } from './living.ts';
import type { NewsInput } from './living.ts';
import { BAND_FORM_CHANCE, BAND_TRAVEL_MAX_DAYS, BAND_TRAVEL_MIN_DAYS, RAID_KILL_SHARE } from './tuning.ts';

const T0 = Date.parse('2026-12-06T12:00:00.000Z');
const DAY0 = Math.floor(T0 / DAY_MS);

describe('bands form, march and arrive', () => {
  test('formation is deterministic per (seed, region, day), at about the tuned rate, at a time inside that day', () => {
    let n = 0;
    for (let day = DAY0; day < DAY0 + 2000; day++) {
      const f = bandFormsOn(7, 2, -1, day);
      assert.equal(f, bandFormsOn(7, 2, -1, day));
      if (f) n++;
      const at = bandFormsAt(7, 2, -1, day);
      assert.ok(at >= day * DAY_MS && at < (day + 1) * DAY_MS);
    }
    const rate = n / 2000;
    assert.ok(Math.abs(rate - BAND_FORM_CHANCE) < 0.04, `measured ${rate}`);
    assert.notDeepEqual([0, 1, 2, 3, 4, 5].map((d) => bandFormsOn(7, 2, -1, DAY0 + d)), [0, 1, 2, 3, 4, 5].map((d) => bandFormsOn(7, 3, -1, DAY0 + d)), 'regions differ');
  });

  test('travel takes between the minimum and maximum days; the march is a straight line, clamped to its ends', () => {
    assert.equal(travelMs(0), BAND_TRAVEL_MIN_DAYS * DAY_MS);
    assert.equal(travelMs(100000), BAND_TRAVEL_MAX_DAYS * DAY_MS);
    const b = { ox: 0, oy: 0, tx: 100, ty: 50, formedAt: T0, arriveAt: T0 + 2 * DAY_MS };
    assert.deepEqual(bandPosition(b, T0 - DAY_MS), [0, 0]);
    assert.deepEqual(bandPosition(b, T0 + DAY_MS), [50, 25]);
    assert.deepEqual(bandPosition(b, T0 + 9 * DAY_MS), [100, 50]);
  });

  test('a raid kills a share of the living (at least one, never everyone when there are several)', () => {
    const rng = makeRng(5);
    assert.deepEqual(raidDead([], () => rng.next()), []);
    assert.equal(raidDead([1], () => rng.next()).length, 1);
    const two = raidDead([1, 2], () => rng.next());
    assert.equal(two.length, 1, 'someone lives to tell it');
    const five = raidDead([1, 2, 3, 4, 5], () => rng.next());
    assert.equal(five.length, Math.ceil(5 * RAID_KILL_SHARE));
    assert.equal(new Set(five).size, five.length);
    assert.match(bandName('wolves', 123), /^the \w+ (Pack|Fangs|Howl)$/);
  });
});

describe('news and rumours', () => {
  const base: NewsInput = {
    seed: 9,
    placeId: '0_0_0',
    placeName: 'Brackwell',
    day: DAY0,
    now: T0,
    events: [{ ts: new Date(T0 - 2 * DAY_MS).toISOString(), kind: 'boss', text: 'Wren killed the master of The Drowned Barrow.' }],
    bands: [{ name: 'the Red Hand', targetName: 'Ashcote', arriveAt: T0 + DAY_MS, distance: 63, dir: 'north-east' }],
    raids: [{ placeName: 'Fernend', at: T0 - 3 * DAY_MS, recoversAt: T0 + 7 * DAY_MS }],
    people: ['Agna the smith', 'Odo the local'],
    unfound: { kindLabel: 'a cave', dir: 'south', distance: 77 },
    theme: 'meadow',
  };

  test('real events come first: bands on the way, raids, deeds; then local colour', () => {
    const lines = buildNews(base);
    assert.match(lines[0], /The Red Hand were seen about 60 tiles north-east of here, heading for Ashcote/);
    assert.match(lines[1], /Fernend was raided\. .*\(3 days ago\)$/);
    assert.match(lines[2], /Wren killed the master of The Drowned Barrow\. \(2 days ago\)/);
    assert.ok(lines.some((l) => /a cave somewhere south/.test(l)), 'a rumour that points somewhere real');
    assert.ok(lines.length <= 8);
  });

  test('a band coming here is told as a warning; a rebuilt hamlet as rebuilt', () => {
    const here = buildNews({ ...base, placeName: 'Ashcote', bands: [{ ...base.bands[0], targetName: 'Ashcote' }], raids: [{ placeName: 'Fernend', at: T0 - 12 * DAY_MS, recoversAt: T0 - DAY_MS }] });
    assert.match(here[0], /coming here/);
    assert.match(here[1], /Fernend has been rebuilt/);
  });

  test('the same day gives the same news; the colour changes from day to day', () => {
    const quiet = { ...base, events: [], bands: [], raids: [] };
    assert.deepEqual(buildNews(quiet), buildNews(quiet));
    const days = new Set<string>();
    for (let d = 0; d < 8; d++) days.add(buildNews({ ...quiet, day: DAY0 + d }).join('|'));
    assert.ok(days.size >= 4, `${days.size} different days of news`);
    assert.equal(agoText(T0 - 30 * 60_000, T0), 'within the hour');
    assert.equal(agoText(T0 - DAY_MS - 1, T0), 'yesterday');
  });
});
