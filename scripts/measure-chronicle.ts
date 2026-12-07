// Phase 4a: how many chronicle facts real play writes, for the pruning
// constants (src/rules/chronicle.ts). `node scripts/measure-chronicle.ts [seed] [tiles]`.
// One online adventurer on a temp database with a pinned clock leaves the
// start in each of 8 directions for `tiles` tiles (default 1,000) at walking
// pace, through the real server: roamers, contact fights (won at once by this
// harness, so the walk goes on), places found, sites, happenings, bands and
// raids, standing and arc offers all write what they write. Reports facts and
// tags per 1,000 tiles by weight and kind. DM talk facts (a discount, a lead,
// what an NPC thinks) need the AI and are not in this count: at most one per
// talk effect, and at most 3 tool rounds a turn.
import type { FightState } from '../src/rules/fight.ts';
import { Game } from '../src/server/game.ts';
import { addPlayer, hero } from '../src/server/phase2-helpers.ts';
import { makeEnv } from '../src/server/test-helpers.ts';
import { directionTarget } from '../src/world/direction.ts';

const seed = Number(process.argv[2] ?? 20261206);
const TILES = Number(process.argv[3] ?? 1000);
const DIRS: Array<[number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

const env = makeEnv();
const quiet = console.log;
const warn = console.warn;
console.log = () => {};
console.warn = () => {};
const game = new Game(env.ctx, { seed, rngSeed: 11, openingScenes: false });
const pid = addPlayer(env, 'measure');
const a = hero(game, pid, 'Measure');
game.playerConnection(pid, 1);
game.attach(a.id, 1);
let walked = 0;
let fights = 0;
for (const [dx, dy] of DIRS) {
  game.leaveTo(a, 'world', 0, 0);
  game.ensureRing(0, 0);
  let leg = 0;
  let stuck = 0;
  while (leg < TILES && stuck < 50) {
    if (a.fightId !== null) {
      const s = game.fights.get(a.fightId) as FightState;
      for (const c of s.combatants) if (c.side === 'foe') {
        c.status = 'dead';
        c.hp = 0;
      }
      s.status = 'won';
      (game.fights as unknown as { finish(s: FightState): void }).finish(s);
      fights++;
      if (a.char) a.hp = 999;
      continue;
    }
    if (a.pathIndex >= a.path.length) {
      const { target } = directionTarget(game.mapOn('world').terrainAt, a.x, a.y, dx, dy, 40);
      if (!target || !game.requestMove(a.id, target[0], target[1]).ok) {
        stuck++;
        env.clock.advance(1000);
        game.tick();
        continue;
      }
    }
    const before = [a.x, a.y];
    env.clock.advance(250);
    game.tick();
    const step = Math.max(Math.abs(a.x - before[0]), Math.abs(a.y - before[1]));
    leg += step;
    walked += step;
  }
}
await game.arcs.idle();
await game.dm.idle();
console.log = quiet;
console.warn = warn;
const db = env.ctx.db;
const per = (n: number) => ((n * 1000) / walked).toFixed(1);
const byWeight = db.prepare('SELECT weight, COUNT(*) AS n FROM world_events GROUP BY weight ORDER BY weight').all() as Array<{ weight: number; n: number }>;
const byKind = db.prepare('SELECT kind, COUNT(*) AS n FROM world_events GROUP BY kind ORDER BY n DESC').all() as Array<{ kind: string; n: number }>;
const facts = byWeight.reduce((s, r) => s + Number(r.n), 0);
const tags = Number((db.prepare('SELECT COUNT(*) AS n FROM event_tags').get() as { n: number }).n);
const arcs = db.prepare('SELECT status, COUNT(*) AS n FROM arcs GROUP BY status').all() as Array<{ status: string; n: number }>;
console.log(`seed ${seed}: ${walked} tiles walked, ${fights} fights won, ${Math.round((env.clock().getTime() - Date.parse('2026-12-06T12:00:00Z')) / 60000)} game minutes`);
console.log(`facts: ${facts} (${per(facts)} per 1,000 tiles); tags: ${tags} (${(tags / Math.max(1, facts)).toFixed(1)} a fact)`);
console.log(`by weight: ${byWeight.map((r) => `w${r.weight} ${r.n} (${per(Number(r.n))}/1,000 tiles)`).join(', ')}`);
console.log(`by kind: ${byKind.map((r) => `${r.kind} ${r.n}`).join(', ')}`);
console.log(`arcs: ${arcs.map((r) => `${r.status} ${r.n}`).join(', ') || 'none'}`);
env.cleanup();
