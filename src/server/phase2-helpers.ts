// Fixtures for the phase 2 server tests. Not a test file itself.
import { maxHp } from '../rules/character.ts';
import type { CreationInput } from '../rules/character.ts';
import { AUTO_STEP_MS } from '../rules/tuning.ts';
import { findPath } from '../world/pathfind.ts';
import { isWalkable } from '../world/tiles.ts';
import type { Adv, Game } from './game.ts';
import type { TestEnv } from './test-helpers.ts';

export function addPlayer(env: TestEnv, username: string): number {
  const r = env.ctx.db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run(username, 'x', env.clock().toISOString());
  return Number(r.lastInsertRowid);
}

export const WARRIOR: CreationInput = { calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, skills: ['athletics', 'notice'], talent: 'warrior.iron_hide', deathMode: 'normal' };

/** A name-only adventurer, then fully created. */
export function hero(game: Game, playerId: number, name: string, input: Partial<CreationInput> = {}): Adv {
  const r = game.createAdventurer(playerId, name, name);
  if (!r.ok) throw new Error(r.error);
  const c = game.createCharacter(r.adventurer.id, { ...WARRIOR, ...input });
  if (!c.ok) throw new Error(c.error);
  return game.adv(r.adventurer.id) as Adv;
}

/** Puts an adventurer straight onto a tile (test set-up only). */
export function teleport(game: Game, a: Adv, x: number, y: number): void {
  a.x = x;
  a.y = y;
  a.trailX = x;
  a.trailY = y;
  a.moved = true;
  game.ensureRing(x, y);
  game.flush();
}

/** A walkable, reachable tile outside the start settlement, roughly `d` tiles east of the origin. */
export function wildTile(game: Game, d = 30): [number, number] {
  for (let r = d; r < d + 40; r++) {
    for (const [x, y] of [[r, 0], [0, r], [-r, 0], [0, -r], [r, r], [-r, -r]]) {
      if (!isWalkable(game.terrainAt(x, y)) || game.settlementAt({ x, y, plane: 'world' })) continue;
      if (findPath(game.terrainAt, 0, 0, x, y, { maxNodes: 60000 })) return [x, y];
    }
  }
  throw new Error('no wild tile');
}

export function heal(a: Adv): void {
  if (a.char) a.hp = maxHp(a.char);
}

/** Ticks the game in AUTO_STEP_MS steps until `done` or the budget runs out. */
export function runUntil(env: TestEnv, game: Game, done: () => boolean, steps = 2000): boolean {
  for (let i = 0; i < steps; i++) {
    if (done()) return true;
    env.clock.advance(AUTO_STEP_MS);
    game.tick();
  }
  return done();
}

/** Every item row and every coin, wherever it is: for conservation checks. */
export function census(env: TestEnv): { items: number; gold: number } {
  const db = env.ctx.db;
  const items = Number((db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n);
  const g = db.prepare('SELECT COALESCE(SUM(gold + gold_unbanked), 0) AS n FROM adventurers').get() as { n: number };
  const p = db.prepare('SELECT COALESCE(SUM(gold), 0) AS n FROM parcels WHERE delivered_at IS NULL AND returned_at IS NULL').get() as { n: number };
  const pl = db.prepare('SELECT COALESCE(SUM(gold), 0) AS n FROM piles WHERE taken_at IS NULL').get() as { n: number };
  const gr = db.prepare('SELECT COALESCE(SUM(gold), 0) AS n FROM graves').get() as { n: number };
  return { items, gold: Number(g.n) + Number(p.n) + Number(pl.n) + Number(gr.n) };
}
