// The "While you were away" card can be resized: a grip along its bottom edge
// (drag, arrow keys, double-click or Escape to reset), remembered per browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const story = readFileSync(new URL('./story.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('the recap card carries a grip that drags, steps with the arrow keys and resets', () => {
  assert.match(story, /<RecapGrip cardRef=\{cardRef\} height=\{height\} onChange=\{setHeight\} \/>/);
  assert.match(story, /className="recap-grip"\s+role="separator"/);
  assert.match(story, /e\.key === 'ArrowUp' \|\| e\.key === 'ArrowDown'/);
  assert.match(story, /onDoubleClick=\{\(\) => set\(null\)\}/);
  assert.match(story, /const RECAP_KEY = 'quest\.recapHeight'/);
});

test('a dragged card holds its height instead of shrinking back', () => {
  assert.match(story, /style=\{height !== null \? \{ height \} : undefined\}/);
  assert.match(css, /\.recap\.recap-sized,\s*\.story-compact \.recap\.recap-sized\s*\{\s*flex: 0 0 auto;\s*max-height: none;/);
  assert.match(css, /\.recap-body\s*\{[^}]*overflow-y: auto/);
  assert.match(css, /\.recap-grip\s*\{[^}]*cursor: row-resize/);
});

test('the grip never takes the room the story and the text box need', () => {
  assert.match(story, /Math\.min\(story - RECAP_LEAVE, h\)/);
});
