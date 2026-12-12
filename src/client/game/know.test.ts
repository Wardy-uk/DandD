// Phase 5b: a What you know line's meta, as the approved mockup shows it: source, place and real UK time, "about" for a migrated time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { freshText, knowMeta, knowTime } from './know.ts';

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
