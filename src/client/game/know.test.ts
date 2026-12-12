// Phase 5b: a What you know line's meta, as the approved mockup shows it: source, place and real UK time, "about" for a migrated time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { freshText, knowMeta, knowTime, threadMeta, threadOrder, threadSince, worldTimeText } from './know.ts';
import type { ThreadView } from './store.ts';

const NOW = Date.parse('2026-12-12T19:00:00.000Z');

test('times are UK time: today, or the day and month; approximate ones say about', () => {
  assert.equal(knowTime('2026-12-12T18:05:00.000Z', false, NOW), 'today 18:05');
  assert.equal(knowTime('2026-12-11T16:45:00.000Z', false, NOW), '11 Dec 16:45');
  assert.equal(knowTime('2026-12-11T16:45:00.000Z', true, NOW), 'about 11 Dec 16:45');
  assert.equal(knowTime('2026-07-01T12:00:00.000Z', false, Date.parse('2026-07-01T20:00:00.000Z')), 'today 13:00', 'British Summer Time');
});

test('the meta line: source, place, time', () => {
  assert.equal(knowMeta({ source: 'Seen', place: 'Marshby', at: '2026-12-12T17:52:00.000Z', approx: false }, NOW), 'Seen, Marshby · today 17:52');
  assert.equal(knowMeta({ source: 'Heard on the road', place: 'The Whispering Oak', at: '2026-12-11T16:45:00.000Z', approx: false }, NOW), 'Heard on the road · The Whispering Oak · 11 Dec 16:45');
  assert.equal(knowMeta({ source: 'Tamsin Reed said it', place: null, at: '2026-12-12T18:05:00.000Z', approx: false }, NOW), 'Tamsin Reed said it · today 18:05');
  assert.equal(freshText(0), null);
  assert.equal(freshText(2), '2 new');
});

test('the panel groups in the agreed order, crosses out contradicted lines, and the button sits beside Sheet and Arcs', () => {
  const view = readFileSync(new URL('./knowledge.tsx', import.meta.url), 'utf8');
  const order = ['Known', 'Suspected', 'Rumours', 'Claims', 'Contradicted'].map((t) => view.indexOf(`'${t}'`));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), 'Known, Suspected, Rumours, Claims, Contradicted');
  assert.match(view, /has seen, heard or come to believe\. Some of it may be wrong\./);
  assert.match(view, /Contradicted: \{l\.contradicted\.by\}/);
  const screen = readFileSync(new URL('./GameScreen.tsx', import.meta.url), 'utf8');
  const arcs = screen.indexOf("onPanel('arcs')");
  const know = screen.indexOf("onPanel('know')");
  assert.ok(arcs > 0 && know > arcs && know - arcs < 400, 'What you know follows Arcs');
});

test('phase 5c: the readout time runs from the epochs at the clock speed, with the phase word', () => {
  const clock = { epochAt: '2026-12-12T12:00:00.000Z', gameMs: 8 * 3_600_000, speed: 6 };
  assert.equal(worldTimeText(clock, Date.parse('2026-12-12T12:00:00.000Z')), '08:00 · Day');
  // 10 real minutes is an hour of game time.
  assert.equal(worldTimeText(clock, Date.parse('2026-12-12T12:10:00.000Z')), '09:00 · Day');
  assert.equal(worldTimeText(clock, Date.parse('2026-12-12T13:40:00.000Z')), '18:00 · Dusk');
  assert.equal(worldTimeText(clock, Date.parse('2026-12-12T14:33:00.000Z')), '23:18 · Night');
  assert.equal(worldTimeText(clock, Date.parse('2026-12-12T15:30:00.000Z')), '05:00 · Dawn');
});

test('phase 5c: a thread says where and when it began; open threads come before answered ones', () => {
  assert.equal(threadSince({ origin: 'Marshby', at: '2026-12-12T17:52:00.000Z' }, NOW), 'Since Marshby · today 17:52');
  assert.equal(threadSince({ origin: null, at: '2026-12-11T16:45:00.000Z' }, NOW), 'Since 11 Dec 16:45');
  assert.equal(threadMeta('Seen', '2026-12-12T17:52:00.000Z', NOW), 'Seen · 17:52');
  assert.equal(threadMeta('A glimpse', '2026-12-11T16:45:00.000Z', NOW), 'A glimpse · 11 Dec 16:45');
  const t = (id: number, answered: boolean): ThreadView => ({ id, question: `q${id}`, origin: null, at: '2026-12-12T17:00:00.000Z', answered: answered ? { at: '2026-12-12T18:00:00.000Z', text: 'a' } : null, found: [], nowhere: [], guesses: [] });
  assert.deepEqual(threadOrder([t(1, true), t(2, false), t(3, false)]).map((x) => x.id), [2, 3, 1]);
});

test('phase 5c: Open questions is the first group, with the agreed words', () => {
  const view = readFileSync(new URL('./knowledge.tsx', import.meta.url), 'utf8');
  const open = view.indexOf('Open questions <span>what you are trying to work out</span>');
  assert.ok(open > 0 && open < view.indexOf('GROUPS.map'), 'Open questions comes before the other groups');
  for (const words of ['>Found<', '>Went nowhere<', '>Your guesses<', 'None yet. Tell the DM what you think and it is kept here.', 'Answered · ']) assert.ok(view.includes(words), words);
  assert.ok(!/stage/i.test(view), 'nothing about stages reaches the panel');
});
