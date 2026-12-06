import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPath } from './pathfind.ts';
import { T, isWalkable } from './tiles.ts';

/** A grid from strings: '.' grass, '#' rock, '=' road, '~' water, ' ' ungenerated. Origin top-left. */
function grid(rows: string[]): (x: number, y: number) => number {
  const map: Record<string, number> = { '.': T.GRASS, '#': T.ROCK, '=': T.ROAD, '~': T.WATER, ' ': T.VOID };
  return (x, y) => (y >= 0 && y < rows.length && x >= 0 && x < rows[y].length ? map[rows[y][x]] : T.VOID);
}

function valid(at: (x: number, y: number) => number, sx: number, sy: number, path: Array<[number, number]>): boolean {
  let x = sx;
  let y = sy;
  for (const [nx, ny] of path) {
    if (Math.max(Math.abs(nx - x), Math.abs(ny - y)) !== 1) return false;
    if (!isWalkable(at(nx, ny))) return false;
    if (nx !== x && ny !== y && (!isWalkable(at(nx, y)) || !isWalkable(at(x, ny)))) return false;
    x = nx;
    y = ny;
  }
  return true;
}

test('open ground: the path is as short as possible (Chebyshev steps)', () => {
  const at = grid(Array.from({ length: 20 }, () => '.'.repeat(20)));
  const p = findPath(at, 1, 2, 15, 9);
  assert.ok(p);
  assert.equal(p.length, 14);
  assert.deepEqual(p[p.length - 1], [15, 9]);
  assert.ok(valid(at, 1, 2, p));
  assert.deepEqual(findPath(at, 3, 3, 3, 3), []);
});

test('it goes round walls, never through them or across a corner', () => {
  const rows = ['.....', '.###.', '.#...', '.#.#.', '...#.'];
  const at = grid(rows);
  const p = findPath(at, 2, 2, 0, 0);
  assert.ok(p);
  assert.ok(valid(at, 2, 2, p));
  for (const [x, y] of p) assert.notEqual(rows[y][x], '#');
  // Diagonal squeeze between two rocks is refused.
  const squeeze = grid(['.#', '#.']);
  assert.equal(findPath(squeeze, 0, 0, 1, 1), null);
  assert.ok(findPath(grid(['..', '#.']), 0, 0, 1, 1));
});

test('it never steps onto ungenerated ground, even when that would be shorter', () => {
  const rows = ['.....', '.   .', '.   .', '.....'];
  const at = grid(rows);
  const p = findPath(at, 0, 0, 4, 3);
  assert.ok(p);
  for (const [x, y] of p) assert.notEqual(rows[y][x], ' ');
  assert.ok(valid(at, 0, 0, p));
  assert.equal(findPath(at, 0, 0, 2, 1), null, 'an ungenerated target is refused');
});

test('it prefers roads when they are cheaper overall', () => {
  const at = grid(['..........', '==========', '..........']);
  const p = findPath(at, 0, 1, 9, 1);
  assert.ok(p);
  for (const [, y] of p) assert.equal(y, 1);
});

test('it gives up cleanly: unwalkable target, enclosed target, node budget', () => {
  const at = grid(['.....', '.###.', '.#.#.', '.###.', '.....']);
  assert.equal(findPath(at, 0, 0, 1, 1), null);
  assert.equal(findPath(at, 0, 0, 2, 2), null);
  const big = grid(Array.from({ length: 200 }, () => '.'.repeat(200)));
  assert.equal(findPath(big, 0, 0, 199, 199, { maxNodes: 50 }), null);
  assert.ok(findPath(big, 0, 0, 199, 199, { maxNodes: 100000 }));
  assert.equal(findPath(grid(['.~.']), 0, 0, 2, 0), null, 'deep water blocks');
});
