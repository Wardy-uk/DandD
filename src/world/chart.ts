// The Chart: an inked map drawn from the same chunk data as the tiles. No
// storage of its own and no AI, so it can never disagree with the tile map.
// Shared (phase 4b): the client's Chart view draws it from its store, the
// admin API (GET /admin/world/chart) from the server's whole world.
import { CHUNK, T, chunkKey, getBit } from './tiles.ts';

export const INK = '#3b2f22';
export const PARCHMENT = '#e8dcbc';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function hash(x: number, y: number, salt: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(salt, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const WATER = new Set<number>([T.WATER, T.RIVER, T.SHALLOWS, T.FORD, T.BRIDGE]);

/** Joins unit segments (lattice edges) into polylines. */
function joinSegments(segs: Array<[number, number, number, number]>): Array<Array<[number, number]>> {
  const key = (x: number, y: number): string => `${x},${y}`;
  const ends = new Map<string, number[]>();
  segs.forEach(([x0, y0, x1, y1], i) => {
    for (const k of [key(x0, y0), key(x1, y1)]) {
      const list = ends.get(k) ?? [];
      list.push(i);
      ends.set(k, list);
    }
  });
  const used = new Uint8Array(segs.length);
  const lines: Array<Array<[number, number]>> = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const [ax, ay, bx, by] = segs[i];
    const line: Array<[number, number]> = [[ax, ay], [bx, by]];
    for (const dir of [1, 0]) {
      for (;;) {
        const [px, py] = dir ? line[line.length - 1] : line[0];
        const next = (ends.get(key(px, py)) ?? []).find((j) => !used[j]);
        if (next === undefined) break;
        used[next] = 1;
        const [x0, y0, x1, y1] = segs[next];
        const pt: [number, number] = x0 === px && y0 === py ? [x1, y1] : [x0, y0];
        if (dir) line.push(pt);
        else line.unshift(pt);
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Keeps every k-th point (and the ends), so tile staircases become slopes. */
function decimate(line: Array<[number, number]>, k: number): Array<[number, number]> {
  if (line.length <= k + 1) return line;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < line.length - 1; i += k) out.push(line[i]);
  out.push(line[line.length - 1]);
  return out;
}

/** Chaikin corner cutting: turns lattice steps into soft inked curves. */
function smooth(line: Array<[number, number]>, rounds: number): Array<[number, number]> {
  let pts = line;
  const closed = pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
  for (let r = 0; r < rounds; r++) {
    const out: Array<[number, number]> = closed ? [] : [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[i + 1];
      out.push([x0 * 0.75 + x1 * 0.25, y0 * 0.75 + y1 * 0.25], [x0 * 0.25 + x1 * 0.75, y0 * 0.25 + y1 * 0.75]);
    }
    if (closed) out.push(out[0]);
    else out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

function pathOf(lines: Array<Array<[number, number]>>): string {
  let d = '';
  for (const l of lines) {
    if (l.length < 2) continue;
    d += `M${l[0][0].toFixed(2)} ${l[0][1].toFixed(2)}`;
    for (let i = 1; i < l.length; i++) d += `L${l[i][0].toFixed(2)} ${l[i][1].toFixed(2)}`;
  }
  return d;
}

export interface ChartModel {
  x0: number;
  y0: number;
  w: number;
  h: number;
  svg: string;
}

/** What the chart is drawn from: the client's store satisfies this as it is. */
export interface ChartInput {
  generated: ReadonlySet<string>;
  chunks: ReadonlyMap<string, { cx: number; cy: number; terrain: Uint8Array; explored: Uint8Array }>;
  trails: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>;
  myAdvId: number | null;
  places: ReadonlyMap<string, { x: number; y: number; kind: string; name: string }>;
  regions: ReadonlyArray<{ rx: number; ry: number; name: string }>;
  advs: ReadonlyMap<number, { id: number; x: number; y: number; name: string; plane?: string }>;
  graves: ReadonlyArray<{ x: number; y: number; name: string; plane: string }>;
  sheet?: { jobs?: ReadonlyArray<{ job: { type: string; title: string; target: { dungeonX?: number; dungeonY?: number; destX?: number; destY?: number } } }> } | null;
  fights: ReadonlyMap<number, { plane: string | number; status: string; cx: number; cy: number }>;
}

export function buildChart(store: ChartInput): ChartModel | null {
  const keys = [...store.generated];
  if (keys.length === 0) return null;
  let minCx = Infinity;
  let minCy = Infinity;
  let maxCx = -Infinity;
  let maxCy = -Infinity;
  for (const k of keys) {
    const [cx, cy] = k.split(',').map(Number);
    minCx = Math.min(minCx, cx);
    minCy = Math.min(minCy, cy);
    maxCx = Math.max(maxCx, cx);
    maxCy = Math.max(maxCy, cy);
  }
  const x0 = minCx * CHUNK;
  const y0 = minCy * CHUNK;
  const w = (maxCx - minCx + 1) * CHUNK;
  const h = (maxCy - minCy + 1) * CHUNK;
  const terr = new Uint8Array(w * h);
  const expl = new Uint8Array(w * h);
  for (const c of store.chunks.values()) {
    if (c.cx < minCx || c.cy < minCy || c.cx > maxCx || c.cy > maxCy) continue;
    for (let j = 0; j < CHUNK; j++) {
      for (let i = 0; i < CHUNK; i++) {
        const gi = (c.cy * CHUNK + j - y0) * w + (c.cx * CHUNK + i - x0);
        terr[gi] = c.terrain[j * CHUNK + i];
        expl[gi] = getBit(c.explored, j * CHUNK + i) ? 1 : 0;
      }
    }
  }
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= w || y >= h ? T.VOID : terr[y * w + x]);

  // Water wash (row runs) and the coast/river line (tile edges between water and land, smoothed).
  let water = '';
  let walls = '';
  const segs: Array<[number, number, number, number]> = [];
  for (let y = 0; y < h; y++) {
    let run = -1;
    let wallRun = -1;
    for (let x = 0; x <= w; x++) {
      const t = x < w ? terr[y * w + x] : T.VOID;
      const isW = WATER.has(t);
      if (isW && run < 0) run = x;
      if (!isW && run >= 0) {
        water += `M${x0 + run} ${y0 + y}h${x - run}v1h${run - x}z`;
        run = -1;
      }
      const isWall = t === T.WALL;
      if (isWall && wallRun < 0) wallRun = x;
      if (!isWall && wallRun >= 0) {
        walls += `M${x0 + wallRun + 0.1} ${y0 + y + 0.1}h${x - wallRun - 0.2}v0.8h${wallRun - x + 0.2}z`;
        wallRun = -1;
      }
      if (x >= w || t === T.VOID) continue;
      const right = at(x + 1, y);
      const down = at(x, y + 1);
      if (right !== T.VOID && isW !== WATER.has(right)) segs.push([x0 + x + 1, y0 + y, x0 + x + 1, y0 + y + 1]);
      if (down !== T.VOID && isW !== WATER.has(down)) segs.push([x0 + x, y0 + y + 1, x0 + x + 1, y0 + y + 1]);
    }
  }
  const coast = pathOf(joinSegments(segs).map((l) => smooth(decimate(l, 3), 3)));

  // Roads: centre to centre between neighbouring road tiles.
  const roadSegs: Array<[number, number, number, number]> = [];
  const roadish = (t: number): boolean => t === T.ROAD || t === T.BRIDGE;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!roadish(terr[y * w + x])) continue;
      if (roadish(at(x + 1, y))) roadSegs.push([x0 + x + 0.5, y0 + y + 0.5, x0 + x + 1.5, y0 + y + 0.5]);
      if (roadish(at(x, y + 1))) roadSegs.push([x0 + x + 0.5, y0 + y + 0.5, x0 + x + 0.5, y0 + y + 1.5]);
    }
  }
  const roads = pathOf(joinSegments(roadSegs).map((l) => smooth(decimate(l, 4), 2)));

  // Symbols: sparse and deterministic.
  let symbols = '';
  for (let y = 0; y < h; y += 3) {
    for (let x = 0; x < w; x += 3) {
      const jx = x + Math.floor(hash(x0 + x, y0 + y, 1) * 3);
      const jy = y + Math.floor(hash(x0 + x, y0 + y, 2) * 3);
      if (jx >= w || jy >= h) continue;
      const t = terr[jy * w + jx];
      const px = x0 + jx + 0.5;
      const py = y0 + jy + 0.5;
      if (t === T.FOREST && hash(jx + x0, jy + y0, 3) < 0.8) symbols += `<use href="#q-tree" x="${px}" y="${py}"/>`;
      else if (t === T.ROCK && (x + y) % 6 === 0) symbols += `<use href="#q-mount" x="${px}" y="${py}"/>`;
      else if (t === T.STONY && (x + y) % 6 === 0) symbols += `<use href="#q-hill" x="${px}" y="${py}"/>`;
      else if (t === T.MARSH && hash(jx, jy, 4) < 0.6) symbols += `<use href="#q-reed" x="${px}" y="${py}"/>`;
    }
  }

  // Explored mask as row runs, for the ink clip.
  let clip = '';
  for (let y = 0; y < h; y++) {
    let run = -1;
    for (let x = 0; x <= w; x++) {
      const e = x < w && expl[y * w + x] === 1;
      if (e && run < 0) run = x;
      if (!e && run >= 0) {
        clip += `M${x0 + run - 0.3} ${y0 + y - 0.3}h${x - run + 0.6}v1.6h${run - x - 0.6}z`;
        run = -1;
      }
    }
  }

  // Frontier: chunk edges next to ungenerated chunks.
  let frontier = '';
  for (const k of keys) {
    const [cx, cy] = k.split(',').map(Number);
    const X = cx * CHUNK;
    const Y = cy * CHUNK;
    if (!store.generated.has(chunkKey(cx, cy - 1))) frontier += `M${X} ${Y}h${CHUNK}`;
    if (!store.generated.has(chunkKey(cx, cy + 1))) frontier += `M${X} ${Y + CHUNK}h${CHUNK}`;
    if (!store.generated.has(chunkKey(cx - 1, cy))) frontier += `M${X} ${Y}v${CHUNK}`;
    if (!store.generated.has(chunkKey(cx + 1, cy))) frontier += `M${X + CHUNK} ${Y}v${CHUNK}`;
  }

  // Travel routes.
  let routes = '';
  for (const [id, pts] of store.trails) {
    if (pts.length < 2) continue;
    const mine = id === store.myAdvId;
    routes += `<path d="${pathOf([smooth(decimate(pts.map(([x, y]) => [x + 0.5, y + 0.5] as [number, number]), 2), 2)])}" fill="none" stroke="${mine ? '#8c2f1c' : '#5b4a7a'}" stroke-width="1.4" stroke-dasharray="4 3" vector-effect="non-scaling-stroke" stroke-linecap="round"/>`;
  }

  // Places.
  let places = '';
  for (const p of store.places.values()) {
    const px = p.x + 0.5;
    const py = p.y + 0.5;
    const glyph = p.kind === 'settlement' ? '#q-town' : p.kind === 'dungeon' ? '#q-cave' : p.kind === 'ruin' ? '#q-ruin' : '#q-stone';
    places += `<use href="${glyph}" x="${px}" y="${py}"/>`;
    places += `<text x="${px}" y="${py - (p.kind === 'settlement' ? 4 : 3)}" class="q-label${p.kind === 'settlement' ? ' q-town' : ''}">${esc(p.name)}</text>`;
  }

  // Region names, where anything in the region has been explored.
  let regions = '';
  for (const r of store.regions) {
    const cx = r.rx * 256;
    const cy = r.ry * 256;
    const gx = cx - x0;
    const gy = cy - y0;
    let any = false;
    for (let y = Math.max(0, gy - 128); y < Math.min(h, gy + 128) && !any; y += 4) {
      for (let x = Math.max(0, gx - 128); x < Math.min(w, gx + 128); x += 4) {
        if (expl[y * w + x]) {
          any = true;
          break;
        }
      }
    }
    if (any) regions += `<text x="${cx}" y="${cy - 40}" class="q-region">${esc(r.name.toUpperCase())}</text>`;
  }

  // Adventurers' current positions.
  let people = '';
  for (const a of store.advs.values()) {
    if (a.plane && a.plane !== 'world') continue;
    const mine = a.id === store.myAdvId;
    people += `<circle cx="${a.x + 0.5}" cy="${a.y + 0.5}" r="1.6" fill="${mine ? '#8c2f1c' : '#5b4a7a'}" stroke="${PARCHMENT}" stroke-width="0.5"/>`;
    people += `<text x="${a.x + 3}" y="${a.y + 2}" class="q-person">${esc(a.name)}</text>`;
  }
  // Graves (a small cross) and fights going on now (red crossed blades).
  for (const g of store.graves) {
    if (g.plane !== 'world') continue;
    people += `<g transform="translate(${g.x + 0.5} ${g.y + 0.5})"><path d="M0 -2.2V2.2M-1.4 -0.9H1.4" stroke="#3b2f22" stroke-width="0.7"/></g>`;
    people += `<text x="${g.x + 2.5}" y="${g.y + 2}" class="q-person">${esc(g.name)} (fell)</text>`;
  }
  // Job targets: a dungeon to clear, a settlement to deliver to.
  for (const t of store.sheet?.jobs ?? []) {
    const tg = t.job.target;
    const p = t.job.type === 'clear' ? [tg.dungeonX, tg.dungeonY] : t.job.type === 'delivery' ? [tg.destX, tg.destY] : null;
    if (!p || p[0] === undefined || p[1] === undefined) continue;
    people += `<g transform="translate(${p[0] + 0.5} ${p[1] - 2})"><circle r="2.2" fill="#e0a44a" stroke="#3b2f22" stroke-width="0.4"/><text y="1.2" text-anchor="middle" style="font: 800 3.2px Inter, sans-serif" fill="#3b2f22">!</text></g>`;
    people += `<text x="${p[0] + 3}" y="${p[1] - 3}" class="q-person">${esc(t.job.title)}</text>`;
  }
  for (const f of store.fights.values()) {
    if (f.plane !== 'world' || f.status !== 'active') continue;
    people += `<g transform="translate(${f.cx + 0.5} ${f.cy + 0.5})"><path d="M-2 -2L2 2M2 -2L-2 2" stroke="#8c2f1c" stroke-width="0.8"/></g>`;
  }

  const geo = `<g id="q-geo">
    <path d="${coast}" fill="none" stroke="currentColor" stroke-width="1.3" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    <path d="${roads}" fill="none" stroke="currentColor" stroke-width="1.1" stroke-dasharray="5 2" vector-effect="non-scaling-stroke" stroke-linecap="round"/>
    <path d="${walls}" fill="currentColor"/>
    <g color="inherit">${symbols}</g>
  </g>`;

  const svg = `
  <defs>
    <symbol id="q-tree" overflow="visible"><path d="M0 0.9v-0.9" stroke="currentColor" stroke-width="0.35"/><path d="M-1 0.1a1 1 0 0 1 0.3 -1.3a1 1 0 0 1 1.4 -0.2a1 1 0 0 1 0.3 1.4z" fill="${PARCHMENT}" stroke="currentColor" stroke-width="0.3"/></symbol>
    <symbol id="q-mount" overflow="visible"><path d="M-2.4 1l2.2 -3.4l2.4 3.4" fill="${PARCHMENT}" stroke="currentColor" stroke-width="0.4" stroke-linejoin="round"/><path d="M-0.2 -2.4l0.6 1.2l-0.7 0.9l0.9 1.3" fill="none" stroke="currentColor" stroke-width="0.3"/></symbol>
    <symbol id="q-hill" overflow="visible"><path d="M-1.6 0.6q1.6 -2 3.2 0" fill="none" stroke="currentColor" stroke-width="0.35"/></symbol>
    <symbol id="q-reed" overflow="visible"><path d="M0 0.6v-1.4M-0.6 0.6l-0.4 -1M0.6 0.6l0.4 -1M-1.4 0.6h2.8" fill="none" stroke="currentColor" stroke-width="0.25"/></symbol>
    <symbol id="q-town" overflow="visible"><rect x="-1.8" y="-1.8" width="3.6" height="3.6" fill="${INK}"/><rect x="-0.9" y="-0.9" width="1.8" height="1.8" fill="${PARCHMENT}"/></symbol>
    <symbol id="q-cave" overflow="visible"><path d="M-1.8 1.4l1.8 -3.2l1.8 3.2z" fill="${INK}"/></symbol>
    <symbol id="q-ruin" overflow="visible"><path d="M-1.6 1.4v-2.8h1.2v1M0.4 -1.4h1.2v2.8" fill="none" stroke="${INK}" stroke-width="0.5"/></symbol>
    <symbol id="q-stone" overflow="visible"><path d="M0 -1.8l0.5 1.3l1.3 0.5l-1.3 0.5l-0.5 1.3l-0.5 -1.3l-1.3 -0.5l1.3 -0.5z" fill="${INK}"/></symbol>
    <clipPath id="q-explored"><path d="${clip}"/></clipPath>
    <filter id="q-paper" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 0.42  0 0 0 0 0.33  0 0 0 0 0.2  0 0 0 0.09 0"/>
      <feComposite in2="SourceGraphic" operator="in"/>
    </filter>
    ${geo}
  </defs>
  <rect x="${x0 - 64}" y="${y0 - 64}" width="${w + 128}" height="${h + 128}" fill="${PARCHMENT}"/>
  <rect x="${x0 - 64}" y="${y0 - 64}" width="${w + 128}" height="${h + 128}" fill="${PARCHMENT}" filter="url(#q-paper)"/>
  <g class="q-pencil" color="${INK}" opacity="0.22"><use href="#q-geo"/></g>
  <g clip-path="url(#q-explored)">
    <path d="${water}" fill="#7f9aa3" fill-opacity="0.45"/>
    <g color="${INK}"><use href="#q-geo"/></g>
  </g>
  <path d="${frontier}" fill="none" stroke="#e0a44a" stroke-width="2" stroke-dasharray="7 5" vector-effect="non-scaling-stroke"/>
  ${regions}
  ${routes}
  <g color="${INK}">${places}</g>
  ${people}`;
  return { x0, y0, w, h, svg };
}
