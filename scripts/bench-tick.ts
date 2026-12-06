// Server tick cost with N adventurers walking the open world and phase 3b's
// roamers, happenings and bands: `node scripts/bench-tick.ts [adventurers...]`
// (default 1 4 10). A temp database, a pinned clock moved 100 ms a tick (the
// server's TICK_MS), every adventurer online and walking to fresh targets, for
// 60 simulated seconds after a 10 second warm-up. Reports ms per tick (mean,
// p95, max), the roamers' share of it, and how many roamers there were.
// Run it on the Pi too: a Pi 4 is perhaps 3 to 5 times slower than a laptop.
import { Game } from '../src/server/game.ts';
import type { Adv } from '../src/server/game.ts';
import { addPlayer, hero, wildTile } from '../src/server/phase2-helpers.ts';
import { makeEnv } from '../src/server/test-helpers.ts';
import { isWalkable } from '../src/world/tiles.ts';

const counts = process.argv.slice(2).map(Number).filter((n) => n > 0);
const runs = counts.length ? counts : [1, 4, 10];
const TICK_MS = 100;

function pct(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

for (const n of runs) {
  const env = makeEnv();
  const quiet = console.log;
  console.log = () => {};
  const game = new Game(env.ctx, { seed: 20261206, rngSeed: 7 });
  console.log = quiet;
  game.openingScenes = false;
  const advs: Adv[] = [];
  game.ensureRing(0, 0);
  const [wx, wy] = wildTile(game, 40);
  for (let i = 0; i < n; i++) {
    const pid = addPlayer(env, `bench${i}`);
    const a = hero(game, pid, `Bench ${String.fromCharCode(65 + (i % 26))}`);
    game.playerConnection(pid, 1);
    game.attach(a.id, 1);
    // Half of them walk together (a shared table), the rest spread out.
    const ox = i % 2 === 0 ? 0 : (i - 4) * 70;
    const x = wx + ox;
    const y = wy + (i % 2 === 0 ? i : 0);
    game.ensureRing(x, y);
    if (isWalkable(game.terrainAt(x, y))) game.leaveTo(a, 'world', x, y);
    a.hp = 999; // nobody dies during the bench
    advs.push(a);
  }
  const retarget = (a: Adv, k: number): void => {
    for (let t = 0; t < 8; t++) {
      const ang = ((k * 7 + t) % 16) * (Math.PI / 8);
      const tx = Math.round(a.x + Math.cos(ang) * 40);
      const ty = Math.round(a.y + Math.sin(ang) * 40);
      if (game.requestMove(a.id, tx, ty).ok) return;
    }
  };
  const times: number[] = [];
  const life: number[] = [];
  let peak = 0;
  let fights = 0;
  for (let tick = 0; tick < 700; tick++) {
    env.clock.advance(TICK_MS);
    for (const a of advs) {
      if (a.fightId !== null) {
        // End fights at once (the bench measures walking, not fighting).
        const f = game.fights.get(a.fightId);
        if (f) {
          for (const c of f.combatants) if (c.side === 'foe') c.status = 'dead';
          f.status = 'won';
          fights++;
        }
      } else if (a.pathIndex >= a.path.length) retarget(a, tick);
    }
    const t0 = performance.now();
    game.tick();
    const ms = performance.now() - t0;
    if (tick >= 100) {
      times.push(ms);
      life.push(game.life.lastTickMs);
    }
    peak = Math.max(peak, game.life.sim.entities.size);
  }
  await game.dm.idle();
  const sorted = [...times].sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const lifeMean = life.reduce((a, b) => a + b, 0) / life.length;
  console.log(
    `${n} adventurer${n === 1 ? '' : 's'}: tick mean ${mean.toFixed(2)} ms, p95 ${pct(sorted, 0.95).toFixed(2)} ms, max ${sorted[sorted.length - 1].toFixed(2)} ms; roamers ${lifeMean.toFixed(3)} ms of it on average; up to ${peak} roamers; ${fights} fights ended`,
  );
  env.cleanup();
}
