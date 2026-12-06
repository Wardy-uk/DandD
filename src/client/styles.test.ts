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
