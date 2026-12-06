// Things drawn over the tiles: monsters and fights, reachable tiles and
// targets on my turn, graves, loot piles, dropped items and dungeon chests.
// The choices shown come from the same rules functions the server checks with.
import { chebyshev } from '../../rules/battlemap.ts';
import { attackTargets, moveOptions } from '../../rules/fight.ts';
import type { Combatant, FightState } from '../../rules/fight.ts';
import { keyX, keyY } from '../../world/tiles.ts';
import type { PublicFight, WorldStore } from './store.ts';

export interface FightView {
  fight: PublicFight;
  meId: string;
  myTurn: boolean;
  stops: Array<[number, number]>;
  targets: string[];
  /** Tiles or combatants the current selection can pick. */
  picks: { tiles: Array<[number, number]>; ids: string[] };
}

const asState = (f: PublicFight): FightState => ({ ...f, rng: 0 });

/** What my fight lets me do right now, computed the same way the server checks it. */
export function fightView(store: WorldStore): FightView | null {
  const fight = store.myFight();
  if (!fight || store.myAdvId === null) return null;
  const meId = `h${store.myAdvId}`;
  const me = fight.combatants.find((c) => c.id === meId);
  const myTurn = fight.status === 'active' && fight.turn?.id === meId && me?.status === 'up';
  const map = store.battleMap();
  const s = asState(fight);
  const stops = myTurn ? [...moveOptions(s, meId, map).stops.keys()].map((k) => [keyX(k), keyY(k)] as [number, number]) : [];
  const targets = myTurn && !fight.turn?.acted ? attackTargets(s, meId, map) : [];
  const picks: FightView['picks'] = { tiles: [], ids: [] };
  const ui = store.fightUi;
  if (myTurn && me && !fight.turn?.acted) {
    const up = fight.combatants.filter((c) => c.status === 'up');
    const range = abilityRange(store, ui.ability);
    if (ui.mode === 'attack') picks.ids = targets;
    else if (ui.mode === 'help') picks.ids = up.filter((c) => c.side === 'hero' && c.id !== meId && chebyshev(c.x, c.y, me.x, me.y) <= 1).map((c) => c.id);
    else if (ui.mode === 'stabilise') picks.ids = fight.combatants.filter((c) => c.side === 'hero' && c.status === 'down' && chebyshev(c.x, c.y, me.x, me.y) <= 1).map((c) => c.id);
    else if (ui.mode === 'item') picks.ids = fight.combatants.filter((c) => c.side === 'hero' && (c.status === 'up' || c.status === 'down') && chebyshev(c.x, c.y, me.x, me.y) <= 1).map((c) => c.id);
    else if (ui.mode === 'ability' && ui.target === 'foe') picks.ids = up.filter((c) => c.side === 'foe' && chebyshev(c.x, c.y, me.x, me.y) <= range).map((c) => c.id);
    else if (ui.mode === 'ability' && ui.target === 'ally') picks.ids = fight.combatants.filter((c) => c.side === 'hero' && c.status !== 'dead' && c.status !== 'fled' && chebyshev(c.x, c.y, me.x, me.y) <= range).map((c) => c.id);
    else if (ui.mode === 'ability' && ui.target === 'tile') {
      for (let dy = -range; dy <= range; dy++) for (let dx = -range; dx <= range; dx++) picks.tiles.push([me.x + dx, me.y + dy]);
    }
  }
  return { fight, meId, myTurn, stops, targets, picks };
}

function abilityRange(store: WorldStore, id: string | undefined): number {
  const a = store.sheet?.abilities?.find((x) => x.id === id);
  if (!a) return 1;
  if (a.range === 'weapon') return store.sheet?.derived?.attack.range ?? 1;
  return a.range;
}

function combatantAt(f: PublicFight, x: number, y: number): Combatant | undefined {
  return f.combatants.find((c) => c.x === x && c.y === y && (c.status === 'up' || c.status === 'down'));
}

export { combatantAt };

export function drawOverlays(g: CanvasRenderingContext2D, store: WorldStore, ts: number, ox: number, oy: number, layer: 'under' | 'over'): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const plane = store.plane;
  const at = (x: number, y: number): [number, number] => [ox + x * ts, oy + y * ts];
  const view = fightView(store);

  if (layer === 'under') {
    // Reachable tiles on my turn.
    if (view?.myTurn && store.fightUi.mode === 'move') {
      g.fillStyle = 'rgba(224,164,74,0.13)';
      g.strokeStyle = 'rgba(224,164,74,0.38)';
      g.lineWidth = Math.max(1, dpr);
      for (const [x, y] of view.stops) {
        const [sx, sy] = at(x, y);
        g.fillRect(sx + 1, sy + 1, ts - 2, ts - 2);
        g.strokeRect(sx + 1.5, sy + 1.5, ts - 3, ts - 3);
      }
    }
    if (view && view.picks.tiles.length) {
      g.fillStyle = 'rgba(120,170,255,0.18)';
      for (const [x, y] of view.picks.tiles) {
        const [sx, sy] = at(x, y);
        g.fillRect(sx + 1, sy + 1, ts - 2, ts - 2);
      }
    }
    // The battle area of fights on this plane.
    for (const f of store.fights.values()) {
      if (f.plane !== plane || f.status !== 'active') continue;
      const [sx, sy] = at(f.cx - f.radius, f.cy - f.radius);
      g.strokeStyle = 'rgba(224,97,74,0.35)';
      g.setLineDash([ts * 0.4, ts * 0.3]);
      g.lineWidth = Math.max(1.5, ts / 14);
      g.strokeRect(sx, sy, (f.radius * 2 + 1) * ts, (f.radius * 2 + 1) * ts);
      g.setLineDash([]);
    }
    for (const gr of store.graves) if (gr.plane === plane) grave(g, ...at(gr.x, gr.y), ts, gr.name, dpr);
    if (plane === 'world') for (const [x, y, label] of jobTargets(store)) jobMarker(g, ...at(x, y), ts, label, dpr);
    // Phase 3: rumour markers where my leads point.
    if (plane === 'world') {
      for (const l of store.leads) {
        if (l.area.r > 0) rumourArea(g, ...at(l.area.x, l.area.y), ts, l.area.r, dpr);
        else rumourMarker(g, ...at(l.area.x, l.area.y), ts, l.placeName ?? 'Rumour', dpr);
      }
    }
    for (const p of store.piles) if (p.plane === plane) sack(g, ...at(p.x, p.y), ts, '#c9a25a');
    for (const it of store.ground) if (it.plane === plane) sack(g, ...at(it.x, it.y), ts * 0.75, '#9fb7c9');
    if (store.dungeon && plane === `d:${store.dungeon.placeId}`) {
      for (const c of store.dungeon.chests) chest(g, ...at(c.x, c.y), ts, c.opened);
    }
    return;
  }

  // Phase 3: settlement folk, with names when zoomed in.
  if (plane === 'world') {
    const busy = new Set<string>();
    for (const f of store.fights.values()) if (f.status === 'active') for (const c of f.combatants) if (c.npcId !== undefined) busy.add(String(c.npcId));
    for (const n of store.npcs) {
      if (busy.has(String(n.id))) continue;
      const [sx, sy] = at(n.x, n.y);
      npcToken(g, sx + ts / 2, sy + ts / 2, ts, n.role, n.name, store.talkTo?.id === n.id, dpr);
    }
  }

  // Over: dungeon groups waiting, monsters and target rings.
  if (store.dungeon && plane === `d:${store.dungeon.placeId}`) {
    for (const grp of store.dungeon.groups) {
      if ([...store.fights.values()].some((f) => f.plane === plane && f.status === 'active' && chebyshev(f.cx, f.cy, grp.x, grp.y) <= 6)) continue;
      const [sx, sy] = at(grp.x, grp.y);
      token(g, sx + ts / 2, sy + ts / 2, ts, grp.boss ? '#7a1f14' : '#a33a2a', grp.boss ? '!' : String(grp.count), dpr, null);
    }
  }
  for (const f of store.fights.values()) {
    if (f.plane !== plane || f.status !== 'active') continue;
    for (const c of f.combatants) {
      if (c.side !== 'foe' || c.status !== 'up') continue;
      const [sx, sy] = at(c.x, c.y);
      const glyph = (c.name.match(/\b\w/g) ?? ['?']).slice(0, 1).join('').toUpperCase();
      token(g, sx + ts / 2, sy + ts / 2, ts, '#b8402e', glyph, dpr, c.hp / c.maxHp);
      if (f.turn?.id === c.id) ring(g, sx + ts / 2, sy + ts / 2, ts * 0.5, '#ffffff', dpr);
    }
    for (const c of f.combatants) {
      if (c.side === 'hero' && c.status === 'down') {
        const [sx, sy] = at(c.x, c.y);
        g.fillStyle = 'rgba(224,97,74,0.9)';
        g.font = `700 ${Math.round(ts * 0.45)}px Inter, system-ui, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('down', sx + ts / 2, sy - ts * 0.15);
      }
    }
  }
  if (view) {
    const ids = view.picks.ids.length ? view.picks.ids : store.fightUi.mode === 'move' ? view.targets : [];
    for (const id of ids) {
      const c = view.fight.combatants.find((x) => x.id === id);
      if (!c) continue;
      const [sx, sy] = at(c.x, c.y);
      ring(g, sx + ts / 2, sy + ts / 2, ts * 0.58, c.side === 'foe' ? '#ff5a3c' : '#6fd17a', dpr);
    }
    const turnC = view.fight.combatants.find((c) => c.id === view.fight.turn?.id);
    if (turnC && turnC.side === 'hero') {
      const [sx, sy] = at(turnC.x, turnC.y);
      ring(g, sx + ts / 2, sy + ts / 2, ts * 0.62, '#ffd27a', dpr);
    }
  }
}

/** Where my active jobs point: a dungeon to clear, a settlement to deliver to. */
export function jobTargets(store: WorldStore): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  for (const t of store.sheet?.jobs ?? []) {
    const tg = t.job.target;
    if (t.job.type === 'clear' && tg.dungeonX !== undefined && tg.dungeonY !== undefined) out.push([tg.dungeonX, tg.dungeonY, t.job.title]);
    if (t.job.type === 'delivery' && tg.destX !== undefined && tg.destY !== undefined) out.push([tg.destX, tg.destY, t.job.title]);
  }
  return out;
}

function jobMarker(g: CanvasRenderingContext2D, sx: number, sy: number, ts: number, label: string, dpr: number): void {
  const x = sx + ts / 2;
  const y = sy - ts * 0.6;
  const r = Math.max(7 * dpr, ts * 0.32);
  g.fillStyle = '#e0a44a';
  g.strokeStyle = '#3a2405';
  g.lineWidth = Math.max(2, dpr * 1.5);
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.fillStyle = '#3a2405';
  g.font = `800 ${Math.round(r * 1.4)}px Inter, system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('!', x, y + r * 0.05);
  if (ts >= 18) {
    g.font = `600 ${Math.round(11 * dpr)}px Inter, system-ui, sans-serif`;
    g.textBaseline = 'bottom';
    g.lineWidth = 3 * dpr;
    g.strokeStyle = 'rgba(17,19,24,0.9)';
    g.strokeText(label, x, y - r - 2);
    g.fillStyle = '#ffd27a';
    g.fillText(label, x, y - r - 2);
  }
}

function ring(g: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string, dpr: number): void {
  g.strokeStyle = colour;
  g.lineWidth = Math.max(2, 2 * dpr);
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.stroke();
}

function token(g: CanvasRenderingContext2D, x: number, y: number, ts: number, fill: string, glyph: string, dpr: number, hp: number | null): void {
  const r = Math.max(5 * dpr, ts * 0.36);
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.beginPath();
  g.ellipse(x + r * 0.2, y + r * 0.35, r, r * 0.6, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = fill;
  g.strokeStyle = '#2a0b06';
  g.lineWidth = Math.max(2, r * 0.2);
  g.beginPath();
  // A diamond, so monsters never look like adventurers.
  g.moveTo(x, y - r * 1.1);
  g.lineTo(x + r * 1.1, y);
  g.lineTo(x, y + r * 1.1);
  g.lineTo(x - r * 1.1, y);
  g.closePath();
  g.fill();
  g.stroke();
  g.fillStyle = '#fff3e6';
  g.font = `700 ${Math.round(r * 1.0)}px Inter, system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(glyph, x, y + r * 0.05);
  if (hp !== null) {
    const w = r * 2.2;
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(x - w / 2, y + r * 1.15, w, 4 * dpr);
    g.fillStyle = hp > 0.5 ? '#e0614a' : '#ff9a7a';
    g.fillRect(x - w / 2, y + r * 1.15, w * Math.max(0, hp), 4 * dpr);
  }
}

function grave(g: CanvasRenderingContext2D, sx: number, sy: number, ts: number, name: string, dpr: number): void {
  const x = sx + ts / 2;
  const y = sy + ts / 2;
  const w = ts * 0.5;
  const h = ts * 0.62;
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.fillRect(x - w / 2 + 2, y + h / 2 - 3, w, 4);
  g.fillStyle = '#9b978d';
  g.strokeStyle = '#4b4842';
  g.lineWidth = Math.max(1, ts / 20);
  g.beginPath();
  g.moveTo(x - w / 2, y + h / 2);
  g.lineTo(x - w / 2, y - h / 4);
  g.arc(x, y - h / 4, w / 2, Math.PI, 0);
  g.lineTo(x + w / 2, y + h / 2);
  g.closePath();
  g.fill();
  g.stroke();
  g.strokeStyle = '#4b4842';
  g.beginPath();
  g.moveTo(x, y - h * 0.38);
  g.lineTo(x, y + h * 0.1);
  g.moveTo(x - w * 0.22, y - h * 0.2);
  g.lineTo(x + w * 0.22, y - h * 0.2);
  g.stroke();
  if (ts >= 18) {
    g.font = `italic 600 ${Math.round(12 * dpr)}px "Cormorant Garamond", Georgia, serif`;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.lineWidth = 3 * dpr;
    g.strokeStyle = 'rgba(17,19,24,0.85)';
    g.strokeText(`Here lies ${name}`, x, y + h / 2 + 2);
    g.fillStyle = '#e9e6df';
    g.fillText(`Here lies ${name}`, x, y + h / 2 + 2);
  }
}

function sack(g: CanvasRenderingContext2D, sx: number, sy: number, ts: number, colour: string): void {
  const x = sx + ts / 2;
  const y = sy + ts / 2;
  const r = ts * 0.26;
  g.fillStyle = colour;
  g.strokeStyle = '#3b2814';
  g.lineWidth = Math.max(1, ts / 18);
  g.beginPath();
  g.ellipse(x, y + r * 0.3, r, r * 0.85, 0, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.beginPath();
  g.moveTo(x - r * 0.4, y - r * 0.5);
  g.lineTo(x, y - r * 0.9);
  g.lineTo(x + r * 0.4, y - r * 0.5);
  g.stroke();
}

function chest(g: CanvasRenderingContext2D, sx: number, sy: number, ts: number, opened: boolean): void {
  const w = ts * 0.62;
  const h = ts * 0.42;
  const x = sx + (ts - w) / 2;
  const y = sy + (ts - h) / 2 + ts * 0.05;
  g.fillStyle = opened ? '#5a4630' : '#8a5a2b';
  g.strokeStyle = '#2b1a0c';
  g.lineWidth = Math.max(1, ts / 18);
  g.fillRect(x, y, w, h);
  g.strokeRect(x, y, w, h);
  g.fillStyle = opened ? '#3a2d1f' : '#d8b25a';
  g.fillRect(x + w / 2 - ts * 0.05, y + h * 0.3, ts * 0.1, h * 0.35);
}

const ROLE_COLOUR: Record<string, string> = {
  smith: '#b07a4a',
  healer: '#6fae7a',
  shopkeeper: '#c9a25a',
  board_keeper: '#8aa6d6',
  innkeeper: '#c98a6a',
  local: '#a39d90',
  guard: '#7d8b99',
};

/** A settlement NPC: a small round token (adventurers are larger, monsters are diamonds), named when zoomed in. */
function npcToken(g: CanvasRenderingContext2D, x: number, y: number, ts: number, role: string, name: string, selected: boolean, dpr: number): void {
  const r = Math.max(3.5 * dpr, ts * 0.24);
  g.fillStyle = 'rgba(0,0,0,0.3)';
  g.beginPath();
  g.ellipse(x + r * 0.15, y + r * 0.5, r, r * 0.5, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = ROLE_COLOUR[role] ?? '#a39d90';
  g.strokeStyle = selected ? '#ffd27a' : '#1d1a15';
  g.lineWidth = selected ? Math.max(2, 2 * dpr) : Math.max(1, r * 0.25);
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  if (ts >= 22 || selected) {
    const label = selected ? name : name.split(' ')[0];
    g.font = `600 ${Math.round(10.5 * dpr)}px Inter, system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.lineWidth = 3 * dpr;
    g.strokeStyle = 'rgba(17,19,24,0.85)';
    g.strokeText(label, x, y + r + 2);
    g.fillStyle = selected ? '#ffd27a' : '#e9e6df';
    g.fillText(label, x, y + r + 2);
  }
}

/** A rumour about somewhere nobody has found: a faint circle it lies in, with a small "?". */
function rumourArea(g: CanvasRenderingContext2D, sx: number, sy: number, ts: number, r: number, dpr: number): void {
  const x = sx + ts / 2;
  const y = sy + ts / 2;
  g.fillStyle = 'rgba(232,220,188,0.07)';
  g.strokeStyle = 'rgba(232,220,188,0.45)';
  g.lineWidth = Math.max(1.5, dpr * 1.2);
  g.setLineDash([5 * dpr, 4 * dpr]);
  g.beginPath();
  g.arc(x, y, r * ts, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = 'rgba(232,220,188,0.85)';
  g.font = `800 ${Math.round(Math.max(12 * dpr, ts * 0.6))}px Georgia, serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('?', x, y);
}

/** Where a lead points: a "?" on a parchment disc. */
function rumourMarker(g: CanvasRenderingContext2D, sx: number, sy: number, ts: number, label: string, dpr: number): void {
  const x = sx + ts / 2;
  const y = sy - ts * 0.6;
  const r = Math.max(7 * dpr, ts * 0.32);
  g.fillStyle = '#e8dcbc';
  g.strokeStyle = '#5a4630';
  g.lineWidth = Math.max(2, dpr * 1.5);
  g.setLineDash([3 * dpr, 2 * dpr]);
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = '#5a4630';
  g.font = `800 ${Math.round(r * 1.3)}px Georgia, serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('?', x, y + r * 0.05);
  if (ts >= 18) {
    g.font = `italic 600 ${Math.round(11 * dpr)}px "Cormorant Garamond", Georgia, serif`;
    g.textBaseline = 'bottom';
    g.lineWidth = 3 * dpr;
    g.strokeStyle = 'rgba(17,19,24,0.9)';
    g.strokeText(label, x, y - r - 2);
    g.fillStyle = '#e8dcbc';
    g.fillText(label, x, y - r - 2);
  }
}
