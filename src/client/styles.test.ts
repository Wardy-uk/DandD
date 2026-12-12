// 6 Dec 2026: a merge dropped one closing brace in styles.css, which silently
// nested every later rule inside a phone-only @media block (desktop fight
// buttons and the desktop story layout lost their styles). This pins the
// stylesheet's structure: braces balance, and no @media opens inside another.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('styles.css: braces balance and @media blocks never nest', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  const lines = css.split('\n');
  lines.forEach((line, i) => {
    if (/^\s*@media/.test(line)) assert.equal(depth, 0, `@media opened inside another block at line ${i + 1}`);
    for (const ch of line) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      assert.ok(depth >= 0, `extra closing brace at line ${i + 1}`);
    }
  });
  assert.equal(depth, 0, 'a block is never closed');
});

test('styles.css: the phase 5b What you know rules sit at the top level, and its button keeps a 44px target on phones', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const depthAt = (selector: string): number => {
    const i = css.indexOf(`${selector} {`);
    assert.ok(i >= 0, `${selector} is styled`);
    let depth = 0;
    for (const ch of css.slice(0, i)) depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
    return depth;
  };
  for (const sel of ['.know', '.know-line', '.know-line.is-contradicted .know-text', '.fresh-badge', '.actions .action-grid .button.know-button']) assert.equal(depthAt(sel), 0, `${sel} is not inside an @media block`);
  const rule = css.slice(css.indexOf('.actions .action-grid .button.know-button {'));
  assert.match(rule.slice(0, rule.indexOf('}')), /min-height: 44px/);
  assert.match(css.slice(css.indexOf('.know-line.is-contradicted .know-text {')).split('}')[0], /line-through/);
});

test('styles.css: the phase 5c Open questions rules and the readout time sit at the top level', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const depthAt = (selector: string): number => {
    const i = css.indexOf(`${selector} {`);
    assert.ok(i >= 0, `${selector} is styled`);
    let depth = 0;
    for (const ch of css.slice(0, i)) depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
    return depth;
  };
  for (const sel of ['.know-q', '.know-q span', '.know-sub', '.know-li', '.know-li span', '.readout-pos b']) assert.equal(depthAt(sel), 0, `${sel} is not inside an @media block`);
  // The time and phase read in the brighter text colour; what went nowhere and answered questions are muted.
  assert.match(css.slice(css.indexOf('.readout-pos b {')).split('}')[0], /color: var\(--text\)/);
  assert.match(css.slice(css.indexOf('.know-thread.is-answered .know-q {')).split('}')[0], /color: var\(--muted\)/);
});
