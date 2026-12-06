// Phase 3b: the smaller places ("sites"). Nick (6 Dec 2026): "it's dead,
// nothing there", so every region gets roughly three times as many places:
// hamlets, farmsteads, mills, camps, shrines, watchtowers, caves, wrecks,
// gallows and standing stones. Pure, from (seed, rx, ry), like the region plan.
//
// Why sites can be added to a world that already exists (the live one):
//  - Their ids live in their own namespace (`rx_ry_sN`), and they are planned
//    from their own random stream AFTER the major places, so no existing place
//    id, position or road changes.
//  - Each site's whole footprint lies inside ONE chunk, at least SITE_EDGE
//    tiles from that chunk's edges. So a site never touches a seam: the gates
//    both neighbours pick (from the edge rows) are the same with or without
//    sites, and a stored (pre-3b) chunk can be patched in place, re-proved and
//    kept (generate.ts patchSites), while its neighbours never notice.
import { hash4, rng } from './noise.ts';
import { siteName } from './names.ts';
import { SETTLEMENT_RADIUS, baseTerrain, landish, regionPlan, roadsNear } from './regions.ts';
import type { Building, PlacePlan, SiteKind } from './regions.ts';
import { CHUNK, F, REGION_TILES, T, chunkOf, isWalkable, localOf, regionStart, tileKey } from './tiles.ts';

/** Footprint radius of each kind (tiles from the entrance, Chebyshev). */
export const SITE_RADIUS: Record<SiteKind, number> = {
  hamlet: 6,
  farmstead: 4,
  mill: 3,
  camp: 2,
  shrine: 2,
  watchtower: 2,
  cave: 2,
  wreck: 1,
  gallows: 1,
  stones: 2,
};
/** A site's footprint keeps at least this far from its chunk's edges. */
export const SITE_EDGE = 2;
/** Sites keep this far apart (between footprints). */
const SITE_GAP = 10;

/** Kinds that have people (NPCs) living or working there. */
export const INHABITED: ReadonlySet<SiteKind> = new Set(['hamlet', 'farmstead', 'mill', 'camp', 'shrine', 'watchtower']);
/** Kinds placed near a road (the road is what people live along). */
const ROADSIDE: ReadonlySet<SiteKind> = new Set(['hamlet', 'farmstead', 'mill', 'watchtower', 'gallows', 'shrine']);

export const SITE_FEATURE: Record<SiteKind, number> = {
  hamlet: F.HAMLET,
  farmstead: F.FARM,
  mill: F.MILL,
  camp: F.CAMP,
  shrine: F.SHRINE,
  watchtower: F.TOWER,
  cave: F.CAVE,
  wreck: F.WRECK,
  gallows: F.GALLOWS,
  stones: F.STONES,
};

/**
 * How many of each kind a region gets. Before 3b a region held 5 to 9 places
 * (1-2 settlements, 2-4 dungeons or ruins, 2-3 landmarks; mean 7.0). Measured
 * over 169 regions (seed 1234, 6 Dec 2026): 15.5 sites a region on average, so a
 * region holds 22.6 places, 3.2x. The density along walks (places within sight
 * per 1,000 tiles) is in README and comes from scripts/measure-world.ts.
 */
function quota(theme: string, rand: () => number): SiteKind[] {
  const n = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
  const out: SiteKind[] = [];
  const add = (k: SiteKind, count: number): void => {
    for (let i = 0; i < count; i++) out.push(k);
  };
  add('hamlet', n(2, 3));
  add('farmstead', n(3, 5) - (theme === 'highlands' ? 1 : 0));
  add('mill', rand() < 0.6 ? 1 : 0);
  add('camp', n(1, 3));
  add('shrine', n(1, 2));
  add('watchtower', n(1, 2));
  add('cave', n(1, 2) + (theme === 'highlands' ? 1 : 0));
  add('wreck', theme === 'lakeland' || theme === 'marsh' ? n(1, 2) : rand() < 0.3 ? 1 : 0);
  add('gallows', rand() < 0.6 ? 1 : 0);
  add('stones', rand() < 0.8 ? 1 : 0);
  return out;
}

const siteCache = new Map<string, PlacePlan[]>();
const SITE_CACHE_MAX = 512;

/** The sites of a region: pure and cached. Ids are `${rx}_${ry}_s${k}`. */
export function regionSites(seed: number, rx: number, ry: number): PlacePlan[] {
  const key = `${seed}:${rx},${ry}`;
  const hit = siteCache.get(key);
  if (hit) return hit;
  const sites = buildSites(seed, rx, ry);
  if (siteCache.size >= SITE_CACHE_MAX) siteCache.delete(siteCache.keys().next().value as string);
  siteCache.set(key, sites);
  return sites;
}

/** Every place of a region: the major ones (regionPlan) and then its sites. */
export function regionPlaces(seed: number, rx: number, ry: number): PlacePlan[] {
  return [...regionPlan(seed, rx, ry).places, ...regionSites(seed, rx, ry)];
}

/** Moves a point so a footprint of radius r fits inside its chunk, SITE_EDGE from the edges. */
function fitInChunk(v: number, r: number): number {
  const lo = r + SITE_EDGE;
  const hi = CHUNK - 1 - r - SITE_EDGE;
  const l = localOf(v);
  return chunkOf(v) * CHUNK + Math.max(lo, Math.min(hi, l));
}

function buildSites(seed: number, rx: number, ry: number): PlacePlan[] {
  const plan = regionPlan(seed, rx, ry);
  const rand = rng(hash4(seed, rx, ry, 79));
  const x0 = regionStart(rx);
  const y0 = regionStart(ry);
  const inRegion = (x: number, y: number, m: number): boolean => x >= x0 + m && y >= y0 + m && x < x0 + REGION_TILES - m && y < y0 + REGION_TILES - m;
  // Road tiles in (and just around) the region: roadside sites start from one.
  const roadSet = new Set<number>();
  const roadList: Array<[number, number]> = [];
  for (const road of roadsNear(seed, rx, ry)) {
    for (const [x, y] of road.tiles) {
      if (!inRegion(x, y, -8)) continue;
      const k = tileKey(x, y);
      if (roadSet.has(k)) continue;
      roadSet.add(k);
      if (inRegion(x, y, 16)) roadList.push([x, y]);
    }
  }
  const sites: PlacePlan[] = [];
  const clearOfRoads = (x: number, y: number, r: number): boolean => {
    for (let dy = -r - 1; dy <= r + 1; dy++) for (let dx = -r - 1; dx <= r + 1; dx++) if (roadSet.has(tileKey(x + dx, y + dy))) return false;
    return true;
  };
  const clearOfPlaces = (x: number, y: number, r: number): boolean => {
    for (const p of plan.places) {
      const d = Math.max(Math.abs(p.x - x), Math.abs(p.y - y));
      if (d < (p.kind === 'settlement' ? SETTLEMENT_RADIUS + r + 4 : r + 8)) return false;
    }
    for (const s of sites) {
      const d = Math.max(Math.abs(s.x - x), Math.abs(s.y - y));
      if (d < r + SITE_RADIUS[s.kind as SiteKind] + SITE_GAP) return false;
    }
    return true;
  };
  const near = (x: number, y: number, r: number, want: (t: number) => boolean): number => {
    let n = 0;
    for (let dy = -r; dy <= r; dy += Math.max(1, r)) for (let dx = -r; dx <= r; dx += Math.max(1, r)) if (want(baseTerrain(seed, x + dx, y + dy))) n++;
    return n;
  };
  const suits = (kind: SiteKind, x: number, y: number, strict: boolean): boolean => {
    const t = baseTerrain(seed, x, y);
    if (!landish(t)) return false;
    if (kind === 'hamlet' || kind === 'farmstead') return near(x, y, 4, landish) >= 8;
    if (kind === 'cave') return !strict || near(x, y, 3, (u) => u === T.ROCK || u === T.STONY) >= 2;
    if (kind === 'wreck') return near(x, y, 3, (u) => u === T.WATER || u === T.SHALLOWS || u === T.RIVER) >= 1;
    if (kind === 'mill') return !strict || near(x, y, 5, (u) => u === T.RIVER || u === T.WATER) >= 1;
    return true;
  };

  let k = 0;
  for (const kind of quota(plan.theme, rand)) {
    const r = SITE_RADIUS[kind];
    let spot: [number, number] | null = null;
    for (let attempt = 0; attempt < 40 && !spot; attempt++) {
      let x: number;
      let y: number;
      if (ROADSIDE.has(kind) && roadList.length && attempt < 28) {
        const [rx0, ry0] = roadList[Math.floor(rand() * roadList.length)];
        const a = rand() * Math.PI * 2;
        const d = r + 3 + rand() * 10;
        x = Math.round(rx0 + Math.cos(a) * d);
        y = Math.round(ry0 + Math.sin(a) * d);
      } else {
        x = x0 + 12 + Math.floor(rand() * (REGION_TILES - 24));
        y = y0 + 12 + Math.floor(rand() * (REGION_TILES - 24));
      }
      x = fitInChunk(x, r);
      y = fitInChunk(y, r);
      if (!inRegion(x, y, 12)) continue;
      if (!clearOfRoads(x, y, r) || !clearOfPlaces(x, y, r)) continue;
      if (!suits(kind, x, y, attempt < 30)) continue;
      spot = [x, y];
    }
    if (!spot) continue;
    const [x, y] = spot;
    sites.push({
      id: `${rx}_${ry}_s${k}`,
      kind,
      name: siteName(kind, hash4(seed, rx, ry, 900 + k)),
      x,
      y,
      rx,
      ry,
      start: false,
      buildings: siteBuildings(seed, kind, x, y),
    });
    k++;
  }
  return sites;
}

function hut(x0: number, y0: number, w: number, h: number, doorX: number, doorY: number): Building {
  return { x0, y0, x1: x0 + w - 1, y1: y0 + h - 1, doorX, doorY };
}

/** Huts and houses, each with a door facing the entrance tile. Inside the footprint by construction. */
function siteBuildings(seed: number, kind: SiteKind, x: number, y: number): Building[] {
  if (kind === 'hamlet') {
    // Three of the four corners round a small yard; doors face the yard.
    const skip = hash4(seed, x, y, 81) % 4;
    const out: Building[] = [];
    [[1, 1], [-1, 1], [1, -1], [-1, -1]].forEach(([sx, sy], i) => {
      if (i === skip) return;
      const xa = sx > 0 ? x + 2 : x - 5;
      const ya = sy > 0 ? y + 2 : y - 5;
      out.push(hut(xa, ya, 4, 4, sx > 0 ? x + 3 : x - 3, sy > 0 ? y + 2 : y - 2));
    });
    return out;
  }
  if (kind === 'farmstead') return [hut(x + 1, y - 2, 4, 4, x + 1, y)];
  if (kind === 'mill') return [hut(x - 1, y - 3, 4, 3, x, y - 1)];
  if (kind === 'watchtower') return [hut(x - 1, y - 1, 3, 3, x, y + 1)];
  return [];
}

/**
 * Stamps a site onto tiles. `set` and `get` work in world coordinates and
 * ignore tiles outside whatever is being drawn. Every tile touched is inside
 * the site's footprint, so inside its own chunk and clear of its edges.
 */
export function stampSite(seed: number, p: PlacePlan, set: (x: number, y: number, t: number, f?: number) => void, get: (x: number, y: number) => number): void {
  const kind = p.kind as SiteKind;
  const r = SITE_RADIUS[kind];
  const clear = (rad: number): void => {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy > rad * rad + rad) continue;
        const t = get(p.x + dx, p.y + dy);
        if (t === T.FOREST || t === T.STONY || t === T.MARSH || t === T.SAND) set(p.x + dx, p.y + dy, T.GRASS, F.NONE);
      }
    }
  };
  const building = (b: Building, floor: number): void => {
    for (let yy = b.y0; yy <= b.y1; yy++) {
      for (let xx = b.x0; xx <= b.x1; xx++) {
        const edge = xx === b.x0 || xx === b.x1 || yy === b.y0 || yy === b.y1;
        set(xx, yy, edge ? T.WALL : floor, F.NONE);
      }
    }
    set(b.doorX, b.doorY, T.FLOOR, F.DOOR);
  };
  const entranceTerrain = (): number => {
    const t = get(p.x, p.y);
    return isWalkable(t) && t !== T.SHALLOWS && t !== T.FORD ? t : T.GRASS;
  };
  switch (kind) {
    case 'hamlet':
      clear(r);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) set(p.x + dx, p.y + dy, T.FLOOR, F.NONE);
      for (const b of p.buildings) building(b, T.FLOOR);
      break;
    case 'farmstead':
      clear(r);
      for (let dy = -1; dy <= 2; dy++) for (let dx = -4; dx <= -2; dx++) set(p.x + dx, p.y + dy, T.SAND, F.NONE); // a tilled field
      for (const b of p.buildings) building(b, T.FLOOR);
      break;
    case 'mill':
    case 'watchtower':
      clear(r);
      for (const b of p.buildings) building(b, T.FLOOR);
      break;
    case 'camp':
      clear(r);
      break;
    case 'shrine':
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) set(p.x + dx, p.y + dy, T.FLOOR, F.NONE);
      break;
    case 'cave':
      // A mouth in a little crag: rock behind (north), open in front.
      for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-2, -1], [2, -1], [-1, -2], [0, -2], [1, -2]]) set(p.x + dx, p.y + dy, T.ROCK, F.NONE);
      set(p.x, p.y + 1, T.STONY, F.NONE);
      break;
    case 'stones': {
      clear(r);
      const ring: Array<[number, number]> = [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, 2], [2, -2], [-2, -2]];
      const gap = hash4(seed, p.x, p.y, 83) % 4; // one side always open
      ring.forEach(([dx, dy], i) => {
        if (i === gap) return;
        set(p.x + dx, p.y + dy, T.ROCK, F.NONE);
      });
      break;
    }
    default:
      break;
  }
  const t = kind === 'cave' ? T.STONY : kind === 'watchtower' || kind === 'shrine' || kind === 'hamlet' ? T.FLOOR : entranceTerrain();
  set(p.x, p.y, t, SITE_FEATURE[kind]);
}
