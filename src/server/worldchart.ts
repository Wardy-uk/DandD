// Phase 4b: the whole world's chart for the admin (GET /admin/world/chart),
// drawn by the same shared module as the players' Chart view: every chunk,
// explored ground in full ink, the rest faded. Over it, an overlay the admin
// can use: the region grid with each region's name and coordinates (data-rx,
// data-ry on each cell), the active regions marked, adventurers (online or
// not) and the war bands on the march. viewBox is in tile coordinates.
import { bandPosition } from '../rules/living.ts';
import { buildChart } from '../world/chart.ts';
import type { ChartInput } from '../world/chart.ts';
import { CHUNK, chunkKey } from '../world/tiles.ts';
import type { Game } from './game.ts';

const REGION = 256;
const HALF = 128;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/** The text styles the client keeps in its stylesheet, inside the SVG (it is served on its own). */
const STYLE = `<style>
.q-label{font:italic 600 4.5px Georgia,serif;fill:#3b2f22;text-anchor:middle;paint-order:stroke;stroke:#e8dcbc;stroke-width:.6px}
.q-label.q-town{font-size:6.5px}
.q-region{font:600 7px Georgia,serif;letter-spacing:1.6px;fill:#3b2f22;opacity:.55;text-anchor:middle}
.q-person{font:italic 600 4px Georgia,serif;fill:#3b2f22}
.q-cell{fill:none;stroke:#3b2f22;stroke-opacity:.35;stroke-width:1;vector-effect:non-scaling-stroke}
.q-cell.q-active{fill:#e0a44a;fill-opacity:.12;stroke:#b5761e;stroke-opacity:.9;stroke-width:2}
.q-cell-name{font:600 9px Georgia,serif;fill:#3b2f22;opacity:.8;text-anchor:middle}
.q-cell-xy{font:600 6px Georgia,serif;fill:#3b2f22;opacity:.6;text-anchor:middle}
.q-online{fill:#2f7a3a}
.q-offline{fill:#8a8070}
.q-band{fill:#8c2f1c}
.q-band-name{font:italic 700 4.5px Georgia,serif;fill:#8c2f1c}
</style>`;

/** The SVG document (image/svg+xml), or null when no chunk has been made yet. */
export function adminChartSvg(game: Game): string | null {
  const db = game.ctx.db;
  const rows = db.prepare('SELECT cx, cy, terrain, explored FROM chunks').all() as Array<{ cx: number; cy: number; terrain: Uint8Array; explored: Uint8Array }>;
  if (!rows.length) return null;
  const chunks = new Map(rows.map((r) => [chunkKey(Number(r.cx), Number(r.cy)), { cx: Number(r.cx), cy: Number(r.cy), terrain: new Uint8Array(r.terrain), explored: new Uint8Array(r.explored) }]));
  const advs = game.allAdvs();
  const input: ChartInput = {
    generated: new Set(chunks.keys()),
    chunks,
    trails: new Map(),
    myAdvId: null,
    places: new Map(game.discoveredPlaces().map((p) => [p.id, p])),
    // Every region is named in the overlay below.
    regions: [],
    advs: new Map(),
    graves: [],
    sheet: null,
    fights: new Map(),
  };
  const model = buildChart(input);
  if (!model) return null;
  // The region grid over the chunks there are.
  const regionsMade = new Map((db.prepare('SELECT rx, ry, name FROM regions').all() as Array<{ rx: number; ry: number; name: string }>).map((r) => [`${r.rx},${r.ry}`, r.name]));
  const active = new Set(game.worldTick.activeRegions().map((r) => `${r.rx},${r.ry}`));
  const cells = new Set<string>();
  for (const c of chunks.values()) {
    for (const [x, y] of [[c.cx * CHUNK, c.cy * CHUNK], [c.cx * CHUNK + CHUNK - 1, c.cy * CHUNK + CHUNK - 1]]) cells.add(`${Math.floor((x + HALF) / REGION)},${Math.floor((y + HALF) / REGION)}`);
  }
  for (const k of regionsMade.keys()) cells.add(k);
  let grid = '';
  for (const k of [...cells].sort()) {
    const [rx, ry] = k.split(',').map(Number);
    const x = rx * REGION - HALF;
    const y = ry * REGION - HALF;
    const name = regionsMade.get(k) ?? null;
    grid += `<g data-rx="${rx}" data-ry="${ry}"><rect class="q-cell${active.has(k) ? ' q-active' : ''}" x="${x}" y="${y}" width="${REGION}" height="${REGION}" data-rx="${rx}" data-ry="${ry}"/>`;
    grid += `<text class="q-cell-name" x="${rx * REGION}" y="${y + 14}">${esc(name ?? 'Unnamed')}</text><text class="q-cell-xy" x="${rx * REGION}" y="${y + 22}">(${rx}, ${ry})${active.has(k) ? ' active' : ''}</text></g>`;
  }
  // Adventurers where they are on the map (a dungeon's entrance while inside one).
  let people = '';
  for (const a of advs) {
    const p = game.worldPos(a);
    const on = a.sockets > 0;
    people += `<g data-adv="${a.id}"><circle class="${on ? 'q-online' : 'q-offline'}" cx="${p.x + 0.5}" cy="${p.y + 0.5}" r="2" stroke="#e8dcbc" stroke-width="0.5"/><text class="q-person" x="${p.x + 3.5}" y="${p.y + 2}">${esc(a.name)}${on ? ' (online)' : ''}</text></g>`;
  }
  // War bands on the march.
  let bands = '';
  const now = game.worldTick.livingNow(game.ctx.clock().getTime());
  for (const b of game.living.activeBands()) {
    const [x, y] = bandPosition({ ox: b.ox, oy: b.oy, tx: b.tx, ty: b.ty, formedAt: b.formedAt, arriveAt: b.arriveAt }, now);
    bands += `<g data-band="${b.id}"><path class="q-band" d="M${x + 0.5} ${y - 2.2}l2.2 4.4h-4.4z"/><text class="q-band-name" x="${x + 3.5}" y="${y + 2}">${esc(b.name)}</text></g>`;
  }
  const { x0, y0, w, h } = model;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0 - 64} ${y0 - 64} ${w + 128} ${h + 128}" width="${w + 128}" height="${h + 128}">${STYLE}${model.svg}<g class="q-overlay">${grid}${bands}${people}</g></svg>`;
}
