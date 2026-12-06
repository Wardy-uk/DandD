// Regions: theme, danger, template names, places and roads. Everything here
// is a pure function of (seed, rx, ry), so any chunk can work out what its
// neighbours contain without the database, and the result never depends on
// which chunk asked first.
import { THEMES, dungeonName, landmarkName, regionName, ruinName, settlementName } from './names.ts';
import type { Theme } from './names.ts';
import { fbm, hash4, perlin, rng } from './noise.ts';
import { REGION_TILES, T, isWalkable, regionStart } from './tiles.ts';

export type MajorKind = 'settlement' | 'dungeon' | 'ruin' | 'landmark';
/**
 * Phase 3b: the smaller places ("sites"), 3 to 4 times as many as the major
 * ones. A hamlet is a small settlement (a trader and a headman's notices);
 * farmsteads, mills, camps, shrines and watchtowers have someone there; caves,
 * wrecks, gallows and standing stones hold a find. See sites.ts.
 */
export type SiteKind = 'hamlet' | 'farmstead' | 'mill' | 'camp' | 'shrine' | 'watchtower' | 'cave' | 'wreck' | 'gallows' | 'stones';
export const SITE_KINDS: readonly SiteKind[] = ['hamlet', 'farmstead', 'mill', 'camp', 'shrine', 'watchtower', 'cave', 'wreck', 'gallows', 'stones'];
export type PlaceKind = MajorKind | SiteKind;
export const PLACE_KINDS: readonly PlaceKind[] = ['settlement', 'dungeon', 'ruin', 'landmark', ...SITE_KINDS];

export function isSiteKind(k: string): k is SiteKind {
  return (SITE_KINDS as readonly string[]).includes(k);
}

export interface Building {
  x0: number;
  y0: number;
  x1: number; // inclusive
  y1: number; // inclusive
  doorX: number;
  doorY: number;
}

export interface PlacePlan {
  id: string;
  kind: PlaceKind;
  name: string;
  /** The entrance tile: settlement square centre, dungeon mouth, etc. */
  x: number;
  y: number;
  rx: number;
  ry: number;
  start: boolean;
  buildings: Building[];
}

export interface RegionPlan {
  rx: number;
  ry: number;
  theme: Theme;
  danger: number;
  name: string;
  places: PlacePlan[];
}

export interface Road {
  id: string;
  /** 4-connected tile path, world coordinates. */
  tiles: Array<[number, number]>;
}

/** Settlement layout constants (tiles). */
export const SETTLEMENT_RADIUS = 14;
export const SQUARE_HALF = 3;
export const LANE_LENGTH = 12;
/** Places keep this far from their region's edge, so their stamps never cross into another region. */
const SETTLEMENT_MARGIN = 40;
const SMALL_MARGIN = 12;
const ROAD_BEND = 20;

// ---------------------------------------------------------------------------
// Theme parameters, blended smoothly between region centres so there are no
// straight lines at region borders.

interface ThemeParams {
  water: number;
  rock: number;
  forest: number;
  marsh: number;
}

const THEME_PARAMS: Record<Theme, ThemeParams> = {
  meadow: { water: 0, rock: 0.06, forest: 0.1, marsh: 0 },
  'old forest': { water: 0, rock: 0.03, forest: -0.2, marsh: 0 },
  marsh: { water: 0.04, rock: 0.08, forest: 0.02, marsh: 1 },
  highlands: { water: -0.06, rock: -0.13, forest: 0.05, marsh: 0 },
  lakeland: { water: 0.08, rock: 0.04, forest: -0.02, marsh: 0.15 },
};

export function regionTheme(seed: number, rx: number, ry: number): Theme {
  if (rx === 0 && ry === 0) return 'meadow';
  return THEMES[hash4(seed, rx, ry, 11) % THEMES.length];
}

/** 1 at the origin region, rising with distance, capped at 10. */
export function regionDanger(rx: number, ry: number): number {
  return Math.min(10, 1 + Math.floor(Math.hypot(rx, ry) * 1.5));
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function blendedParams(seed: number, x: number, y: number): ThemeParams {
  const fx = x / REGION_TILES;
  const fy = y / REGION_TILES;
  const rx0 = Math.floor(fx);
  const ry0 = Math.floor(fy);
  const tx = smooth(fx - rx0);
  const ty = smooth(fy - ry0);
  const p00 = THEME_PARAMS[regionTheme(seed, rx0, ry0)];
  const p10 = THEME_PARAMS[regionTheme(seed, rx0 + 1, ry0)];
  const p01 = THEME_PARAMS[regionTheme(seed, rx0, ry0 + 1)];
  const p11 = THEME_PARAMS[regionTheme(seed, rx0 + 1, ry0 + 1)];
  const mix = (k: keyof ThemeParams): number => {
    const a = p00[k] + (p10[k] - p00[k]) * tx;
    const b = p01[k] + (p11[k] - p01[k]) * tx;
    return a + (b - a) * ty;
  };
  return { water: mix('water'), rock: mix('rock'), forest: mix('forest'), marsh: mix('marsh') };
}

// ---------------------------------------------------------------------------
// Base terrain: noise only, before any place, road or ford is stamped on.

/** River half-width in tiles varies between these along its course. */
export const RIVER_MIN_HALF = 1.1;
export const RIVER_MAX_HALF = 2.0;

function riverField(seed: number, x: number, y: number): number {
  return fbm(seed, 3000, x / 260, y / 260, 3);
}

/** Base terrain and height band of one tile. Writes into out[0], out[1]. */
export function baseTile(seed: number, x: number, y: number, out: Uint8Array | number[]): void {
  const e = 0.5 + 0.5 * fbm(seed, 1000, x / 110, y / 110, 5);
  const m = 0.5 + 0.5 * fbm(seed, 2000, x / 85, y / 85, 3);
  // Rivers follow the zero line of a separate noise field. Dividing by the
  // gradient turns the value into a distance in tiles, so width stays even.
  const r = riverField(seed, x, y);
  const gx = (riverField(seed, x + 1, y) - riverField(seed, x - 1, y)) / 2;
  const gy = (riverField(seed, x, y + 1) - riverField(seed, x, y - 1)) / 2;
  const riverDist = Math.abs(r) / Math.sqrt(gx * gx + gy * gy + 1e-12);
  const halfWidth = RIVER_MIN_HALF + (RIVER_MAX_HALF - RIVER_MIN_HALF) * (0.5 + perlin(seed, 3500, x / 300, y / 300));
  const p = blendedParams(seed, x, y);
  const water = 0.31 + p.water;
  const rock = 0.79 + p.rock;
  const forest = 0.57 + p.forest;
  const jitter = (hash4(seed, x, y, 4000) & 0xffff) / 65536;

  let t: number;
  if (e < water - 0.03) t = T.WATER;
  else if (e < water) t = T.SHALLOWS;
  else if (e > rock) t = T.ROCK;
  else if (riverDist < halfWidth && e < rock - 0.03) t = T.RIVER;
  else if (e < water + 0.025) t = p.marsh > 0.5 ? T.MARSH : T.SAND;
  else if (riverDist < halfWidth + 1.2 && m < 0.45) t = T.SAND;
  else if (e > rock - 0.06) t = jitter < 0.06 ? T.ROCK : T.STONY;
  else if (p.marsh > 0.5 && m > 0.52 && jitter < 0.7) t = T.MARSH;
  else if (m > forest) t = T.FOREST;
  else if (m > forest - 0.07 && jitter < 0.22) t = T.FOREST;
  else if (jitter < 0.004) t = T.ROCK;
  else t = T.GRASS;

  let h = Math.max(0, Math.min(7, Math.floor(e * 8)));
  if (riverDist < halfWidth + 4 && h > 0) h -= 1;
  out[0] = t;
  out[1] = h;
}

const scratch = new Uint8Array(2);
export function baseTerrain(seed: number, x: number, y: number): number {
  baseTile(seed, x, y, scratch);
  return scratch[0];
}

export function landish(t: number): boolean {
  return isWalkable(t) && t !== T.SHALLOWS && t !== T.MARSH;
}

// ---------------------------------------------------------------------------
// Region plans (cached).

const planCache = new Map<string, RegionPlan>();
const PLAN_CACHE_MAX = 512;

export function regionPlan(seed: number, rx: number, ry: number): RegionPlan {
  const key = `${seed}:${rx},${ry}`;
  const hit = planCache.get(key);
  if (hit) return hit;
  const plan = buildPlan(seed, rx, ry);
  if (planCache.size >= PLAN_CACHE_MAX) planCache.delete(planCache.keys().next().value as string);
  planCache.set(key, plan);
  return plan;
}

function buildPlan(seed: number, rx: number, ry: number): RegionPlan {
  const theme = regionTheme(seed, rx, ry);
  const rand = rng(hash4(seed, rx, ry, 77));
  const x0 = regionStart(rx);
  const y0 = regionStart(ry);
  const places: PlacePlan[] = [];
  let n = 0;
  const id = (): string => `${rx}_${ry}_${n++}`;
  const name = (): number => hash4(seed, rx, ry, 500 + n);

  // Settlements: 1 or 2. The origin region's first one sits on tile (0, 0).
  const settlementCount = rand() < 0.5 ? 2 : 1;
  for (let s = 0; s < settlementCount; s++) {
    let sx = 0;
    let sy = 0;
    if (rx === 0 && ry === 0 && s === 0) {
      sx = 0;
      sy = 0;
    } else {
      let best: [number, number] | null = null;
      for (let attempt = 0; attempt < 24; attempt++) {
        const cx = x0 + SETTLEMENT_MARGIN + Math.floor(rand() * (REGION_TILES - 2 * SETTLEMENT_MARGIN));
        const cy = y0 + SETTLEMENT_MARGIN + Math.floor(rand() * (REGION_TILES - 2 * SETTLEMENT_MARGIN));
        if (places.some((p) => Math.hypot(p.x - cx, p.y - cy) < 70)) continue;
        best = [cx, cy];
        let land = 0;
        for (const [dx, dy] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8], [6, 6], [-6, 6], [6, -6], [-6, -6]]) {
          if (landish(baseTerrain(seed, cx + dx, cy + dy))) land++;
        }
        if (land >= 7) break;
      }
      if (!best) continue;
      [sx, sy] = best;
    }
    places.push({
      id: id(),
      kind: 'settlement',
      name: settlementName(name()),
      x: sx,
      y: sy,
      rx,
      ry,
      start: rx === 0 && ry === 0 && s === 0,
      buildings: settlementBuildings(seed, sx, sy),
    });
  }

  const farFrom = (x: number, y: number, settle: number, other: number): boolean =>
    places.every((p) => Math.hypot(p.x - x, p.y - y) >= (p.kind === 'settlement' ? settle : other));

  const placeSmall = (kind: PlaceKind, label: (h: number) => string): void => {
    let fallback: [number, number] | null = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      const x = x0 + SMALL_MARGIN + Math.floor(rand() * (REGION_TILES - 2 * SMALL_MARGIN));
      const y = y0 + SMALL_MARGIN + Math.floor(rand() * (REGION_TILES - 2 * SMALL_MARGIN));
      if (!farFrom(x, y, SETTLEMENT_RADIUS + 12, 16)) continue;
      fallback ??= [x, y];
      if (landish(baseTerrain(seed, x, y))) {
        fallback = [x, y];
        break;
      }
    }
    if (!fallback) return;
    places.push({ id: id(), kind, name: label(name()), x: fallback[0], y: fallback[1], rx, ry, start: false, buildings: [] });
  };

  const dungeons = 2 + Math.floor(rand() * 3);
  for (let i = 0; i < dungeons; i++) {
    if (rand() < 0.6) placeSmall('dungeon', dungeonName);
    else placeSmall('ruin', ruinName);
  }
  const landmarks = 2 + Math.floor(rand() * 2);
  for (let i = 0; i < landmarks; i++) placeSmall('landmark', landmarkName);

  return {
    rx,
    ry,
    theme,
    danger: regionDanger(rx, ry),
    name: regionName(theme, hash4(seed, rx, ry, 9)),
    places,
  };
}

/** Buildings in the four quadrants around the square, clear of the lanes. Doors face a lane. */
function settlementBuildings(seed: number, cx: number, cy: number): Building[] {
  const out: Building[] = [];
  const rand = rng(hash4(seed, cx, cy, 31));
  for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    // A: along the east-west lane, door facing it.
    const wA = 4 + Math.floor(rand() * 3);
    const hA = 4 + Math.floor(rand() * 2);
    out.push(quadrantBuilding(cx, cy, sx, sy, 5, 2, wA, hA, 5 + Math.floor(wA / 2), 2));
    // B (sometimes): along the north-south lane, door facing it.
    if (rand() < 0.6) {
      const wB = 4 + Math.floor(rand() * 2);
      const hB = 3 + Math.floor(rand() * 2);
      out.push(quadrantBuilding(cx, cy, sx, sy, 2, 8, wB, hB, 2, 8 + Math.floor(hB / 2)));
    }
  }
  return out;
}

function quadrantBuilding(
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  u0: number,
  v0: number,
  w: number,
  h: number,
  du: number,
  dv: number,
): Building {
  const xa = cx + sx * u0;
  const xb = cx + sx * (u0 + w - 1);
  const ya = cy + sy * v0;
  const yb = cy + sy * (v0 + h - 1);
  return {
    x0: Math.min(xa, xb),
    x1: Math.max(xa, xb),
    y0: Math.min(ya, yb),
    y1: Math.max(ya, yb),
    doorX: cx + sx * du,
    doorY: cy + sy * dv,
  };
}

// ---------------------------------------------------------------------------
// Roads: inside a region between its two settlements, and from each region to
// its east and south neighbours (so every region is linked to all four).

const roadCache = new Map<string, Road | null>();

function nearestSettlement(plan: RegionPlan, tx: number, ty: number): PlacePlan | null {
  let best: PlacePlan | null = null;
  let bestD = Infinity;
  for (const p of plan.places) {
    if (p.kind !== 'settlement') continue;
    const d = Math.hypot(p.x - tx, p.y - ty);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/** Where a road leaves settlement a towards point (tx, ty): the end of the lane that faces it. */
function laneEnd(a: PlacePlan, tx: number, ty: number): [number, number] {
  const dx = tx - a.x;
  const dy = ty - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) return [a.x + Math.sign(dx || 1) * LANE_LENGTH, a.y];
  return [a.x, a.y + Math.sign(dy || 1) * LANE_LENGTH];
}

function buildRoad(seed: number, id: string, a: PlacePlan, b: PlacePlan): Road {
  const [x0, y0] = laneEnd(a, b.x, b.y);
  const [x2, y2] = laneEnd(b, a.x, a.y);
  const len = Math.hypot(x2 - x0, y2 - y0);
  const bend = ((hash4(seed, a.x, b.y, 61) / 4294967296) * 2 - 1) * ROAD_BEND * Math.min(1, len / 120);
  const nx = len > 0 ? -(y2 - y0) / len : 0;
  const ny = len > 0 ? (x2 - x0) / len : 0;
  const x1 = (x0 + x2) / 2 + nx * bend * 2;
  const y1 = (y0 + y2) / 2 + ny * bend * 2;
  const tiles: Array<[number, number]> = [];
  const push = (x: number, y: number): void => {
    const last = tiles[tiles.length - 1];
    if (last && last[0] === x && last[1] === y) return;
    if (last && last[0] !== x && last[1] !== y) tiles.push([x, last[1]]); // keep it 4-connected
    tiles.push([x, y]);
  };
  const steps = Math.max(2, Math.ceil(len * 2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    push(Math.round(u * u * x0 + 2 * u * t * x1 + t * t * x2), Math.round(u * u * y0 + 2 * u * t * y1 + t * t * y2));
  }
  return { id, tiles };
}

function cachedRoad(key: string, make: () => Road | null): Road | null {
  if (roadCache.has(key)) return roadCache.get(key) ?? null;
  const road = make();
  if (roadCache.size >= PLAN_CACHE_MAX * 3) roadCache.delete(roadCache.keys().next().value as string);
  roadCache.set(key, road);
  return road;
}

/** The (up to three) roads a region owns: internal, east and south. */
export function regionRoads(seed: number, rx: number, ry: number): Road[] {
  const plan = regionPlan(seed, rx, ry);
  const out: Road[] = [];
  const settlements = plan.places.filter((p) => p.kind === 'settlement');
  const internal = cachedRoad(`${seed}:i:${rx},${ry}`, () =>
    settlements.length === 2 ? buildRoad(seed, `i:${rx},${ry}`, settlements[0], settlements[1]) : null,
  );
  if (internal) out.push(internal);
  for (const [dx, dy, tag] of [[1, 0, 'e'], [0, 1, 's']] as const) {
    const road = cachedRoad(`${seed}:${tag}:${rx},${ry}`, () => {
      const other = regionPlan(seed, rx + dx, ry + dy);
      const ocx = (rx + dx) * REGION_TILES;
      const ocy = (ry + dy) * REGION_TILES;
      const a = nearestSettlement(plan, ocx, ocy);
      const b = nearestSettlement(other, rx * REGION_TILES, ry * REGION_TILES);
      return a && b ? buildRoad(seed, `${tag}:${rx},${ry}`, a, b) : null;
    });
    if (road) out.push(road);
  }
  return out;
}

/** Every road that could touch a tile in region (rx, ry): owned by it or by a neighbour. */
export function roadsNear(seed: number, rx: number, ry: number): Road[] {
  const out: Road[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) out.push(...regionRoads(seed, rx + dx, ry + dy));
  }
  return out;
}
