// Canvas 2D tile renderer. Draws only visible tiles, blits cached sprites,
// and runs requestAnimationFrame only while something moves.
import { CHUNK, F, T, chunkKey } from '../../world/tiles.ts';
import { E, N, S, W, featureSprite, tileSprite } from './sprites.ts';
import type { ClientChunk, WorldStore } from './store.ts';
import { WORLD, getBitAt, timeAgo } from './store.ts';
import { drawOverlays } from './overlays.ts';

export const ZOOMS = [10, 14, 18, 24, 32, 40, 48];

const WATERISH = new Set<number>([T.WATER, T.RIVER, T.SHALLOWS, T.FORD, T.BRIDGE, T.VOID]);
const ROADISH = new Set<number>([T.ROAD, T.BRIDGE, T.FLOOR]);

function variantOf(t: number, x: number, y: number): number {
  let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  h = (h ^ (h >>> 15)) >>> 0;
  if (t === T.GRASS) {
    const r = h % 24;
    return r < 1 ? 4 : r < 3 ? 5 : h % 3;
  }
  return h % 6;
}

export class MapRenderer {
  canvas: HTMLCanvasElement;
  store: WorldStore;
  camX = 0;
  camY = 0;
  zoom = 4;
  follow = true;
  onTap: (x: number, y: number) => void = () => {};
  onFollowChange: (f: boolean) => void = () => {};
  private g: CanvasRenderingContext2D;
  private raf = 0;
  private unsub: () => void;
  private pointers = new Map<number, { x: number; y: number; sx: number; sy: number; t: number }>();
  private dragging = false;
  private pinchStart = 0;
  private pinchZoom = 0;
  private resizeObs: ResizeObserver;
  private wheelAt = 0;
  /** The adventurer the camera last followed; a change (or the first one) snaps instead of easing. */
  private followed: number | null = null;

  constructor(canvas: HTMLCanvasElement, store: WorldStore) {
    this.canvas = canvas;
    this.store = store;
    this.g = canvas.getContext('2d') as CanvasRenderingContext2D;
    this.zoom = window.innerWidth < 700 ? 3 : 4;
    this.unsub = store.onDraw(() => this.requestDraw());
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(canvas);
    canvas.addEventListener('pointerdown', this.down);
    canvas.addEventListener('pointermove', this.move);
    canvas.addEventListener('pointerup', this.up);
    canvas.addEventListener('pointercancel', this.cancel);
    canvas.addEventListener('wheel', this.wheel, { passive: false });
    const me = store.myAdventurer();
    if (me) {
      this.camX = me.x + 0.5;
      this.camY = me.y + 0.5;
    }
    this.resize();
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.unsub();
    this.resizeObs.disconnect();
    this.canvas.removeEventListener('pointerdown', this.down);
    this.canvas.removeEventListener('pointermove', this.move);
    this.canvas.removeEventListener('pointerup', this.up);
    this.canvas.removeEventListener('pointercancel', this.cancel);
    this.canvas.removeEventListener('wheel', this.wheel);
  }

  private resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.requestDraw();
  }

  private get tile(): number {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    return Math.round(ZOOMS[this.zoom] * dpr);
  }

  setZoom(z: number): void {
    const nz = Math.max(0, Math.min(ZOOMS.length - 1, z));
    if (nz !== this.zoom) {
      this.zoom = nz;
      this.requestDraw();
    }
  }

  setFollow(f: boolean): void {
    if (this.follow !== f) {
      this.follow = f;
      this.onFollowChange(f);
    }
    this.requestDraw();
  }

  requestDraw = (): void => {
    if (this.raf) return;
    this.raf = requestAnimationFrame(this.frame);
  };

  private frame = (): void => {
    this.raf = 0;
    const now = performance.now();
    let more = false;
    if (this.follow && this.store.myAdvId !== null) {
      const [mx, my] = this.store.displayPos(this.store.myAdvId, now);
      const tx = mx + 0.5;
      const ty = my + 0.5;
      const dx = tx - this.camX;
      const dy = ty - this.camY;
      if (this.followed !== this.store.myAdvId || Math.abs(dx) > 40 || Math.abs(dy) > 40) {
        this.followed = this.store.myAdvId;
        this.camX = tx;
        this.camY = ty;
      } else if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
        this.camX += dx * 0.25;
        this.camY += dy * 0.25;
        more = true;
      }
    }
    this.draw(now);
    if (more || this.store.animating()) this.requestDraw();
  };

  /**
   * On a phone the bottom sheet covers the lower part of the map: centre on
   * the part you can see. Returns device pixels hidden at the bottom.
   */
  private hiddenBottom(): number {
    const side = this.canvas.closest('.game-body')?.querySelector('.side');
    if (!side || getComputedStyle(side).position !== 'absolute') return 0;
    const rect = this.canvas.getBoundingClientRect();
    const covered = Math.max(0, rect.bottom - side.getBoundingClientRect().top);
    return Math.min(rect.height * 0.75, covered) * (this.canvas.width / Math.max(1, rect.width));
  }

  /** Visible tile range, and a request for any chunks we are missing. */
  private view(): { x0: number; y0: number; x1: number; y1: number; ts: number; ox: number; oy: number } {
    const ts = this.tile;
    const W_ = this.canvas.width;
    const H_ = this.canvas.height;
    const ox = Math.round(W_ / 2 - this.camX * ts);
    const oy = Math.round((H_ - this.hiddenBottom()) / 2 - this.camY * ts);
    const x0 = Math.floor(-ox / ts) - 1;
    const y0 = Math.floor(-oy / ts) - 1;
    const x1 = Math.ceil((W_ - ox) / ts) + 1;
    const y1 = Math.ceil((H_ - oy) / ts) + 1;
    return { x0, y0, x1, y1, ts, ox, oy };
  }

  private draw(now: number): void {
    const g = this.g;
    const { x0, y0, x1, y1, ts, ox, oy } = this.view();
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#0b0d11';
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const cx0 = Math.floor(x0 / CHUNK);
    const cy0 = Math.floor(y0 / CHUNK);
    const cx1 = Math.floor(x1 / CHUNK);
    const cy1 = Math.floor(y1 / CHUNK);
    // Fetch what is missing, nearest the middle of the view first.
    const want: Array<[string, number]> = [];
    const mcx = this.camX / CHUNK;
    const mcy = this.camY / CHUNK;
    for (let cy = cy0 - 1; cy <= cy1 + 1; cy++) {
      for (let cx = cx0 - 1; cx <= cx1 + 1; cx++) want.push([chunkKey(cx, cy), Math.hypot(cx + 0.5 - mcx, cy + 0.5 - mcy)]);
    }
    this.store.want(want.sort((a, b) => a[1] - b[1]).map(([k]) => k));

    const features: Array<[number, number, number]> = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = this.store.chunks.get(chunkKey(cx, cy));
        if (!c) {
          if (this.store.generated.has(chunkKey(cx, cy))) {
            g.fillStyle = '#101217';
            g.fillRect(ox + cx * CHUNK * ts, oy + cy * CHUNK * ts, CHUNK * ts, CHUNK * ts);
          }
          continue;
        }
        this.drawChunk(c, x0, y0, x1, y1, ts, ox, oy, features);
      }
    }
    for (const [x, y, f] of features) {
      const spr = featureSprite(f, ts);
      if (spr) g.drawImage(spr, ox + x * ts - ts / 2, oy + y * ts - ts / 2);
    }
    if (this.store.plane === WORLD) {
      this.drawFrontier(cx0 - 1, cy0 - 1, cx1 + 1, cy1 + 1, ts, ox, oy);
      this.drawPlaces(ts, ox, oy);
    }
    drawOverlays(this.g, this.store, ts, ox, oy, 'under');
    this.drawPath(ts, ox, oy, now);
    this.drawAdventurers(ts, ox, oy, now);
    drawOverlays(this.g, this.store, ts, ox, oy, 'over');
  }

  private drawChunk(c: ClientChunk, x0: number, y0: number, x1: number, y1: number, ts: number, ox: number, oy: number, features: Array<[number, number, number]>): void {
    const g = this.g;
    const bx = c.cx * CHUNK;
    const by = c.cy * CHUNK;
    const ia = Math.max(0, x0 - bx);
    const ib = Math.min(CHUNK - 1, x1 - bx);
    const ja = Math.max(0, y0 - by);
    const jb = Math.min(CHUNK - 1, y1 - by);
    const tAt = (i: number, j: number): number =>
      i >= 0 && i < CHUNK && j >= 0 && j < CHUNK ? c.terrain[j * CHUNK + i] : this.store.terrainAt(bx + i, by + j);
    for (let j = ja; j <= jb; j++) {
      for (let i = ia; i <= ib; i++) {
        const k = j * CHUNK + i;
        const sx = ox + (bx + i) * ts;
        const sy = oy + (by + j) * ts;
        if (!getBitAt(c.explored, k)) {
          g.fillStyle = (i + j) % 2 ? '#121419' : '#111318';
          g.fillRect(sx, sy, ts, ts);
          continue;
        }
        const t = c.terrain[k];
        let mask = 0;
        if (t === T.WATER || t === T.RIVER || t === T.SHALLOWS || t === T.FORD) {
          if (!WATERISH.has(tAt(i, j - 1))) mask |= N;
          if (!WATERISH.has(tAt(i + 1, j))) mask |= E;
          if (!WATERISH.has(tAt(i, j + 1))) mask |= S;
          if (!WATERISH.has(tAt(i - 1, j))) mask |= W;
        } else if (t === T.ROAD || t === T.BRIDGE) {
          if (ROADISH.has(tAt(i, j - 1))) mask |= N;
          if (ROADISH.has(tAt(i + 1, j))) mask |= E;
          if (ROADISH.has(tAt(i, j + 1))) mask |= S;
          if (ROADISH.has(tAt(i - 1, j))) mask |= W;
        } else if (t === T.WALL) {
          if (tAt(i, j - 1) === T.WALL) mask |= N;
          if (tAt(i + 1, j) === T.WALL) mask |= E;
          if (tAt(i, j + 1) === T.WALL) mask |= S;
          if (tAt(i - 1, j) === T.WALL) mask |= W;
        }
        g.drawImage(tileSprite(t, variantOf(t, bx + i, by + j), mask, ts), sx, sy);
        const h = c.height[k];
        if (h !== 4 && t !== T.WATER && t !== T.RIVER) {
          g.fillStyle = h > 4 ? `rgba(255,240,210,${(h - 4) * 0.015})` : `rgba(0,10,20,${(4 - h) * 0.02})`;
          g.fillRect(sx, sy, ts, ts);
        }
        if (c.seen && !getBitAt(c.seen, k)) {
          g.fillStyle = 'rgba(12,14,20,0.14)';
          g.fillRect(sx, sy, ts, ts);
        }
        const f = c.feature[k];
        if (f !== F.NONE) features.push([bx + i + 0.5, by + j + 0.5, f]);
      }
    }
    // A soft edge where explored ground meets the unknown.
    g.fillStyle = 'rgba(11,13,17,0.45)';
    for (let j = ja; j <= jb; j++) {
      for (let i = ia; i <= ib; i++) {
        const k = j * CHUNK + i;
        if (!getBitAt(c.explored, k)) continue;
        const sx = ox + (bx + i) * ts;
        const sy = oy + (by + j) * ts;
        const unexplored = (ii: number, jj: number): boolean => {
          if (ii < 0 || jj < 0 || ii >= CHUNK || jj >= CHUNK) {
            const n = this.store.chunkAt(bx + ii, by + jj);
            if (!n) return true;
            const li = ((ii % CHUNK) + CHUNK) % CHUNK;
            const lj = ((jj % CHUNK) + CHUNK) % CHUNK;
            return !getBitAt(n.explored, lj * CHUNK + li);
          }
          return !getBitAt(c.explored, jj * CHUNK + ii);
        };
        const e = Math.max(2, Math.round(ts * 0.22));
        if (unexplored(i, j - 1)) g.fillRect(sx, sy, ts, e);
        if (unexplored(i, j + 1)) g.fillRect(sx, sy + ts - e, ts, e);
        if (unexplored(i - 1, j)) g.fillRect(sx, sy, e, ts);
        if (unexplored(i + 1, j)) g.fillRect(sx + ts - e, sy, e, ts);
      }
    }
  }

  /** The dashed amber "being made" edge between generated and ungenerated chunks. */
  private drawFrontier(cx0: number, cy0: number, cx1: number, cy1: number, ts: number, ox: number, oy: number): void {
    const g = this.g;
    const gen = this.store.generated;
    g.save();
    g.strokeStyle = 'rgba(224,164,74,0.85)';
    g.lineWidth = Math.max(1.5, ts / 12);
    g.setLineDash([ts * 0.6, ts * 0.45]);
    g.beginPath();
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        if (!gen.has(chunkKey(cx, cy))) continue;
        const x = ox + cx * CHUNK * ts;
        const y = oy + cy * CHUNK * ts;
        const L = CHUNK * ts;
        if (!gen.has(chunkKey(cx, cy - 1))) {
          g.moveTo(x, y);
          g.lineTo(x + L, y);
        }
        if (!gen.has(chunkKey(cx, cy + 1))) {
          g.moveTo(x, y + L);
          g.lineTo(x + L, y + L);
        }
        if (!gen.has(chunkKey(cx - 1, cy))) {
          g.moveTo(x, y);
          g.lineTo(x, y + L);
        }
        if (!gen.has(chunkKey(cx + 1, cy))) {
          g.moveTo(x + L, y);
          g.lineTo(x + L, y + L);
        }
      }
    }
    g.stroke();
    g.restore();
  }

  private drawPlaces(ts: number, ox: number, oy: number): void {
    if (ts < 14) return;
    const g = this.g;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    g.font = `italic 600 ${Math.round(15 * dpr)}px "Cormorant Garamond", Georgia, serif`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    for (const p of this.store.places.values()) {
      const sx = ox + (p.x + 0.5) * ts;
      const sy = oy + p.y * ts - ts * 0.55;
      if (sx < -200 || sy < -50 || sx > this.canvas.width + 200 || sy > this.canvas.height + 50) continue;
      g.lineWidth = 3 * dpr;
      g.strokeStyle = 'rgba(17,19,24,0.85)';
      g.strokeText(p.name, sx, sy);
      g.fillStyle = '#f0e2c2';
      g.fillText(p.name, sx, sy);
    }
  }

  private drawPath(ts: number, ox: number, oy: number, _now: number): void {
    const path = this.store.myPath;
    if (path.length === 0) return;
    const g = this.g;
    g.fillStyle = 'rgba(224,164,74,0.85)';
    for (let i = 0; i < path.length - 1; i++) {
      const [x, y] = path[i];
      g.beginPath();
      g.arc(ox + (x + 0.5) * ts, oy + (y + 0.5) * ts, Math.max(1.5, ts * 0.08), 0, Math.PI * 2);
      g.fill();
    }
    const [tx, ty] = path[path.length - 1];
    g.strokeStyle = '#e0a44a';
    g.lineWidth = Math.max(2, ts * 0.08);
    g.beginPath();
    g.arc(ox + (tx + 0.5) * ts, oy + (ty + 0.5) * ts, ts * 0.32, 0, Math.PI * 2);
    g.stroke();
  }

  private drawAdventurers(ts: number, ox: number, oy: number, now: number): void {
    const g = this.g;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const list = [...this.store.advs.values()].sort((a, b) => (a.id === this.store.myAdvId ? 1 : b.id === this.store.myAdvId ? -1 : 0));
    for (const a of list) {
      if ((a.plane ?? WORLD) !== this.store.plane) continue;
      const [x, y] = this.store.displayPos(a.id, now);
      const sx = ox + (x + 0.5) * ts;
      const sy = oy + (y + 0.5) * ts;
      if (sx < -100 || sy < -100 || sx > this.canvas.width + 100 || sy > this.canvas.height + 100) continue;
      const mine = a.id === this.store.myAdvId;
      const r = Math.max(5 * dpr, ts * 0.36);
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.beginPath();
      g.ellipse(sx + r * 0.2, sy + r * 0.35, r, r * 0.6, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = !a.online ? '#6b6a66' : mine ? '#e0a44a' : '#cfd8e3';
      g.strokeStyle = !a.online ? '#3b3b39' : mine ? '#5a3a0e' : '#2b3644';
      g.lineWidth = Math.max(2, r * 0.22);
      g.beginPath();
      g.arc(sx, sy, r, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = !a.online ? '#2a2a28' : mine ? '#3a2405' : '#1c2531';
      g.font = `700 ${Math.round(r * 1.1)}px Inter, system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(a.name.slice(0, 1).toUpperCase(), sx, sy + r * 0.05);

      g.font = `600 ${Math.round(12 * dpr)}px Inter, system-ui, sans-serif`;
      g.textBaseline = 'bottom';
      const label = a.name;
      g.lineWidth = 3 * dpr;
      g.strokeStyle = 'rgba(17,19,24,0.9)';
      g.strokeText(label, sx, sy - r - 3 * dpr);
      g.fillStyle = a.online ? '#e9e6df' : '#a7a39a';
      g.fillText(label, sx, sy - r - 3 * dpr);
      if (a.created && a.hp !== null && a.maxHp !== null && (a.fightId !== null || a.hp < a.maxHp)) {
        const w = r * 2.2;
        g.fillStyle = 'rgba(0,0,0,0.6)';
        g.fillRect(sx - w / 2, sy + r + 2 * dpr, w, 4 * dpr);
        g.fillStyle = a.hp / a.maxHp > 0.5 ? '#7fc47a' : a.hp / a.maxHp > 0.25 ? '#e0a44a' : '#e0614a';
        g.fillRect(sx - w / 2, sy + r + 2 * dpr, (w * Math.max(0, a.hp)) / a.maxHp, 4 * dpr);
      }
      if (!a.online && a.fightId === null) {
        g.font = `${Math.round(11 * dpr)}px Inter, system-ui, sans-serif`;
        g.textBaseline = 'top';
        const sub = `last here ${timeAgo(a.lastSeenAt, Date.now())}`;
        g.strokeText(sub, sx, sy + r + 3 * dpr);
        g.fillStyle = '#a7a39a';
        g.fillText(sub, sx, sy + r + 3 * dpr);
      }
    }
  }

  screenToTile(clientX: number, clientY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / rect.width;
    const { ts, ox, oy } = this.view();
    const px = (clientX - rect.left) * dpr;
    const py = (clientY - rect.top) * dpr;
    return [Math.floor((px - ox) / ts), Math.floor((py - oy) / ts)];
  }

  // ---------------------------------------------------------------------------
  // Input: drag to pan, pinch or wheel to zoom, tap to walk.

  private down = (e: PointerEvent): void => {
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
      this.pinchZoom = this.zoom;
      this.dragging = true;
    }
  };

  private move = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const steps = Math.round(Math.log(d / Math.max(1, this.pinchStart)) / Math.log(1.35));
      this.setZoom(this.pinchZoom + steps);
      return;
    }
    if (!this.dragging && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 6) {
      this.dragging = true;
      this.setFollow(false);
    }
    if (this.dragging) {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = this.canvas.width / rect.width;
      this.camX -= (dx * dpr) / this.tile;
      this.camY -= (dy * dpr) / this.tile;
      this.requestDraw();
    }
  };

  private up = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (!p) return;
    if (!this.dragging && performance.now() - p.t < 600) {
      const [x, y] = this.screenToTile(e.clientX, e.clientY);
      this.onTap(x, y);
    }
    if (this.pointers.size === 0) this.dragging = false;
  };

  private cancel = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) this.dragging = false;
  };

  private wheel = (e: WheelEvent): void => {
    e.preventDefault();
    const now = performance.now();
    if (now - this.wheelAt < 120) return;
    this.wheelAt = now;
    const before = this.screenToTile(e.clientX, e.clientY);
    this.setZoom(this.zoom + (e.deltaY < 0 ? 1 : -1));
    if (!this.follow) {
      const after = this.screenToTile(e.clientX, e.clientY);
      this.camX += before[0] - after[0];
      this.camY += before[1] - after[1];
    }
    this.requestDraw();
  };
}
