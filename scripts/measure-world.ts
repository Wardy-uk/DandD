// Place density, encounter rate and life on the map along a walk:
//   node scripts/measure-world.ts [seed] [tiles]
// A bot leaves the start in each of 8 directions (as walk.test.ts does) at
// walking pace (4 tiles a second) and counts, per 1,000 tiles walked:
//  - distinct places whose entrance came within sight (VISION tiles) of the
//    route, before 3b (major places) and with the 3b sites;
//  - encounters: the old invisible roll (its expected value, and a sample),
//    and contacts with visible hostile roamers (the same LifeSim the server
//    runs), for an ordinary walker and for a sneaky one who never dodges;
//  - how often a roamer is in view (ENTITY_VIEW tiles), sampled every 20 tiles;
//  - happenings placed on the route (src/rules/happenings.ts).
// Phase 3b ("A living world") wrote the first half before changing anything.
import { d20, makeRng } from '../src/rules/dice.ts';
import type { Rng } from '../src/rules/dice.ts';
import { encounterChance } from '../src/rules/encounters.ts';
import { happeningChance } from '../src/rules/happenings.ts';
import { LifeSim, SPECIES, siteGuarded } from '../src/rules/life.ts';
import type { LifeAdv, LifeWorld } from '../src/rules/life.ts';
import { ENCOUNTER_GRACE_STEPS, ENTITY_VIEW } from '../src/rules/tuning.ts';
import { findPath } from '../src/world/pathfind.ts';
import { SETTLEMENT_RADIUS, regionDanger, regionPlan } from '../src/world/regions.ts';
import { SITE_RADIUS, regionSites } from '../src/world/sites.ts';
import { T, VISION, chunkOf, isWalkable, regionOfTile } from '../src/world/tiles.ts';
import { MemoryWorld } from '../src/world/test-world.ts';

const seed = Number(process.argv[2] ?? 20261206);
const DISTANCE = Number(process.argv[3] ?? 2000);
const DIRS: Array<[number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const STEP_MS = 250;
const TICK_MS = 100;

function nearestWalkable(world: MemoryWorld, gx: number, gy: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let r = 0; r <= 24 && out.length < 6; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) === r && isWalkable(world.terrainAt(gx + dx, gy + dy))) out.push([gx + dx, gy + dy]);
    }
  }
  return out;
}

function isTown(x: number, y: number): boolean {
  const rx = regionOfTile(x);
  const ry = regionOfTile(y);
  if (regionPlan(seed, rx, ry).places.some((p) => p.kind === 'settlement' && Math.hypot(p.x - x, p.y - y) <= SETTLEMENT_RADIUS)) return true;
  return regionSites(seed, rx, ry).some((p) => p.kind === 'hamlet' && Math.hypot(p.x - x, p.y - y) <= SITE_RADIUS.hamlet + 2);
}

interface Walker {
  name: string;
  sneak: number;
  stealthBonus: number;
}

interface Tally {
  tiles: number;
  contacts: number;
  samples: number;
  inView: number;
  hostileInView: number;
  roadFolkInView: number;
  happenings: number;
  peak: number;
  roadTiles: number;
}

/** Walks the 8 routes once, with roamers, for one kind of walker. */
function walkWithLife(w: Walker, rng: Rng, old: { places: Set<string>; sites: Set<string>; expected: number; sampled: number } | null): Tally {
  const t: Tally = { tiles: 0, contacts: 0, samples: 0, inView: 0, hostileInView: 0, roadFolkInView: 0, happenings: 0, peak: 0, roadTiles: 0 };
  for (const [dx, dy] of DIRS) {
    const world = new MemoryWorld(seed);
    const lw: LifeWorld = {
      terrainAt: world.terrainAt,
      isTown,
      danger: (x, y) => regionDanger(regionOfTile(x), regionOfTile(y)),
      isRoad: (x, y) => {
        const tt = world.terrainAt(x, y);
        return tt === T.ROAD || tt === T.BRIDGE;
      },
    };
    const sim = new LifeSim(rng);
    const src = {
      guardians: (x: number, y: number, r: number) =>
        regionSites(seed, regionOfTile(x), regionOfTile(y)).filter((s) => Math.hypot(s.x - x, s.y - y) <= r && ['cave', 'stones', 'gallows', 'wreck'].includes(s.kind) && siteGuarded(seed, s.id, 0)),
      bands: () => [],
      folkName: () => 'Someone',
    };
    let x = 0;
    let y = 0;
    let now = 0;
    world.ensureRing(x, y);
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    let since = 0;
    let hsince = 0;
    let oldSince = 0;
    let steps = 0;
    while (x * ux + y * uy < DISTANCE) {
      let path: Array<[number, number]> | null = null;
      for (const [tx, ty] of nearestWalkable(world, Math.round(x + ux * 40), Math.round(y + uy * 40))) {
        path = findPath(world.terrainAt, x, y, tx, ty, { maxNodes: 80000 });
        if (path && path.length) break;
      }
      if (!path || !path.length) break;
      for (const [nx, ny] of path) {
        const changed = chunkOf(nx) !== chunkOf(x) || chunkOf(ny) !== chunkOf(y);
        x = nx;
        y = ny;
        steps++;
        if (changed) world.ensureRing(x, y);
        const town = isTown(x, y);
        since = town ? 0 : since + 1;
        if (old) {
          const rx = regionOfTile(x);
          const ry = regionOfTile(y);
          for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
            for (const p of regionPlan(seed, rx + ox, ry + oy).places) if (Math.hypot(p.x - x, p.y - y) <= VISION) old.places.add(p.id);
            for (const p of regionSites(seed, rx + ox, ry + oy)) if (Math.hypot(p.x - x, p.y - y) <= VISION) old.sites.add(p.id);
          }
          const oldTown = regionPlan(seed, rx, ry).places.some((p) => p.kind === 'settlement' && Math.hypot(p.x - x, p.y - y) <= SETTLEMENT_RADIUS);
          oldSince = oldTown ? 0 : oldSince + 1;
          const c = encounterChance({ danger: regionDanger(rx, ry), terrain: world.terrainAt(x, y), stepsSince: oldSince, inSettlement: oldTown, survival: false });
          old.expected += c;
          if (c > 0 && rng.next() < c) {
            old.sampled++;
            oldSince = 0;
          }
        }
        // Happenings: placed ahead on the route.
        const road = lw.isRoad(x, y);
        hsince = town ? 0 : hsince + 1;
        if (road) t.roadTiles++;
        if (!town && rng.next() < happeningChance({ onRoad: road, stepsSinceLast: hsince })) {
          t.happenings++;
          hsince = 0;
        }
        // Time passes while we take this step.
        const adv: LifeAdv = { id: 1, x, y, active: true, calm: town || since < ENCOUNTER_GRACE_STEPS, sneak: w.sneak, see: ENTITY_VIEW };
        for (let tick = 0; tick < STEP_MS / TICK_MS; tick++) {
          now += TICK_MS;
          const events = sim.tick(now, 0, [adv], lw, src, (_id, _e, dc) => d20(rng, 'normal').kept + w.stealthBonus >= dc);
          for (const ev of events) {
            if (ev.k !== 'contact') continue;
            t.contacts++;
            sim.remove(ev.entity.id);
            since = 0; // a fight, then the usual grace
            adv.calm = true;
          }
        }
        t.peak = Math.max(t.peak, sim.entities.size);
        if (steps % 20 === 0) {
          t.samples++;
          const seen = [...sim.entities.values()].filter((e) => Math.max(Math.abs(e.x - x), Math.abs(e.y - y)) <= ENTITY_VIEW);
          if (seen.length) t.inView++;
          if (seen.some((e) => SPECIES[e.kind].hostile)) t.hostileInView++;
          if (seen.some((e) => SPECIES[e.kind].temper === 'peaceful')) t.roadFolkInView++;
        }
      }
    }
    t.tiles += steps;
  }
  return t;
}

const rng = makeRng(seed);
const old = { places: new Set<string>(), sites: new Set<string>(), expected: 0, sampled: 0 };
const plain = walkWithLife({ name: 'an ordinary walker (Agility 1, no Stealth)', sneak: 0, stealthBonus: 1 }, rng, old);
const sneaky = walkWithLife({ name: 'a sneaky Rogue (Agility 3, Stealth)', sneak: 3, stealthBonus: 5 }, rng, null);
const per = (n: number, tiles: number): string => ((n * 1000) / tiles).toFixed(2);
const pct = (n: number, d: number): string => `${Math.round((100 * n) / Math.max(1, d))}%`;
console.log(`seed ${seed}: ${plain.tiles} tiles walked (8 directions x ${DISTANCE})`);
console.log(`places within sight, before 3b (major places only): ${old.places.size} (${per(old.places.size, plain.tiles)} per 1,000 tiles)`);
console.log(`places within sight, with 3b sites: ${old.places.size + old.sites.size} (${per(old.places.size + old.sites.size, plain.tiles)} per 1,000 tiles; ${old.sites.size} sites)`);
console.log(`old invisible encounters: expected ${per(old.expected, plain.tiles)} per 1,000 tiles, sampled ${old.sampled} (${per(old.sampled, plain.tiles)})`);
for (const [label, t] of [['ordinary walker', plain], ['sneaky Rogue', sneaky]] as const) {
  console.log(
    `${label}: hostile contacts ${t.contacts} (${per(t.contacts, t.tiles)} per 1,000 tiles); a roamer in view ${pct(t.inView, t.samples)} of samples, a hostile ${pct(t.hostileInView, t.samples)}, road folk ${pct(t.roadFolkInView, t.samples)}; happenings ${t.happenings} (${per(t.happenings, t.tiles)} per 1,000); most roamers at once ${t.peak}; ${pct(t.roadTiles, t.tiles)} of the route on roads`,
  );
}
