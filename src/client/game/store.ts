// Client-side world state: chunks, adventurers, places and trails, fed by
// HTTP (initial load, chunk fetches) and the WebSocket (live changes).
import { BASE, api } from '../api.ts';
import { CHUNK, T, chunkKey, chunkOf, localOf } from '../../world/tiles.ts';

export interface ClientChunk {
  cx: number;
  cy: number;
  terrain: Uint8Array;
  feature: Uint8Array;
  height: Uint8Array;
  explored: Uint8Array;
  seen: Uint8Array | null;
}

export interface Adventurer {
  id: number;
  name: string;
  playerId: number;
  player: string;
  x: number;
  y: number;
  online: boolean;
  moving: boolean;
  lastSeenAt: string;
}

export interface Place {
  id: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  start: boolean;
  discoveredAt: string | null;
}

export interface Region {
  rx: number;
  ry: number;
  name: string;
  theme: string;
  danger: number;
}

/** Smooth movement between server steps. */
export interface Anim {
  fx: number;
  fy: number;
  tx: number;
  ty: number;
  start: number;
  dur: number;
}

function decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const FETCH_CONCURRENCY = 6;

export class WorldStore {
  me: { id: number; username: string } | null = null;
  maxAdventurers = 3;
  chunks = new Map<string, ClientChunk>();
  generated = new Set<string>();
  advs = new Map<number, Adventurer>();
  anims = new Map<number, Anim>();
  places = new Map<string, Place>();
  regions: Region[] = [];
  trails = new Map<number, Array<[number, number]>>();
  myAdvId: number | null = null;
  myPath: Array<[number, number]> = [];
  connected = false;
  notice: string | null = null;
  version = 0;
  private listeners = new Set<() => void>();
  private drawListeners = new Set<() => void>();
  private wanted: string[] = [];
  private inflight = new Set<string>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  onDraw(fn: () => void): () => void {
    this.drawListeners.add(fn);
    return () => this.drawListeners.delete(fn);
  }

  /** Something visible changed: React panels re-render and the map redraws. */
  changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
    this.redraw();
  }

  redraw(): void {
    for (const fn of this.drawListeners) fn();
  }

  async load(): Promise<boolean> {
    const r = await api<{
      you: { id: number; username: string };
      maxAdventurers: number;
      adventurers: Adventurer[];
      places: Place[];
      chunks: Array<[number, number]>;
      regions: Region[];
    }>('GET', 'world');
    if (r.status !== 200 || !r.data) return false;
    this.me = r.data.you;
    this.maxAdventurers = r.data.maxAdventurers;
    this.advs = new Map(r.data.adventurers.map((a) => [a.id, a]));
    this.places = new Map(r.data.places.map((p) => [p.id, p]));
    this.generated = new Set(r.data.chunks.map(([cx, cy]) => chunkKey(cx, cy)));
    this.regions = r.data.regions;
    if (this.myAdvId !== null && !this.advs.has(this.myAdvId)) this.myAdvId = null;
    this.changed();
    return true;
  }

  async loadTrails(): Promise<void> {
    const r = await api<{ trails: Array<{ id: number; points: Array<[number, number]> }> }>('GET', 'world/trails');
    if (r.status === 200 && r.data) {
      this.trails = new Map(r.data.trails.map((t) => [t.id, t.points]));
      this.changed();
    }
  }

  mine(): Adventurer[] {
    return [...this.advs.values()].filter((a) => a.playerId === this.me?.id);
  }

  myAdventurer(): Adventurer | null {
    return this.myAdvId === null ? null : (this.advs.get(this.myAdvId) ?? null);
  }

  // ---------------------------------------------------------------------------
  // Chunks.

  chunkAt(x: number, y: number): ClientChunk | undefined {
    return this.chunks.get(chunkKey(chunkOf(x), chunkOf(y)));
  }

  terrainAt = (x: number, y: number): number => {
    const c = this.chunkAt(x, y);
    return c ? c.terrain[localOf(y) * CHUNK + localOf(x)] : T.VOID;
  };

  /** Queue fetches for generated chunks we do not hold yet (nearest first, as given). */
  want(keys: string[]): void {
    // The newest request wins the queue order (it is what is on screen now).
    const fresh = keys.filter((k) => this.generated.has(k) && !this.chunks.has(k) && !this.inflight.has(k));
    if (fresh.length === 0) return;
    const rest = this.wanted.filter((k) => !fresh.includes(k));
    this.wanted = [...fresh, ...rest];
    this.pump();
  }

  private pump(): void {
    while (this.inflight.size < FETCH_CONCURRENCY && this.wanted.length > 0) {
      const k = this.wanted.shift() as string;
      this.inflight.add(k);
      void this.fetchChunk(k).finally(() => {
        this.inflight.delete(k);
        this.pump();
      });
    }
  }

  private async fetchChunk(k: string): Promise<void> {
    const [cx, cy] = k.split(',').map(Number);
    const q = this.myAdvId !== null ? `?a=${this.myAdvId}` : '';
    const r = await api<{ terrain: string; feature: string; height: string; explored: string; seen?: string }>('GET', `world/chunk/${cx}/${cy}${q}`);
    if (r.status !== 200 || !r.data) return;
    this.chunks.set(k, {
      cx,
      cy,
      terrain: decode(r.data.terrain),
      feature: decode(r.data.feature),
      height: decode(r.data.height),
      explored: decode(r.data.explored),
      seen: r.data.seen ? decode(r.data.seen) : null,
    });
    this.changed();
  }

  /** Switching adventurer changes "seen by me": refetch what we hold. */
  refetchAll(): void {
    const keys = [...this.chunks.keys()];
    this.chunks.clear();
    this.want(keys);
  }

  // ---------------------------------------------------------------------------
  // Live messages.

  handle(msg: Record<string, any>, now: number): void {
    switch (msg.t) {
      case 'chunk':
        this.generated.add(chunkKey(msg.cx, msg.cy));
        this.changed();
        break;
      case 'explored': {
        const c = this.chunks.get(chunkKey(msg.cx, msg.cy));
        if (c) {
          const bits = decode(msg.bits);
          c.explored = bits;
          // What the world explored around my adventurer, I have seen too.
          if (c.seen && this.myAdvId !== null) {
            const me = this.advs.get(this.myAdvId);
            if (me && Math.abs(chunkOf(me.x) - msg.cx) <= 1 && Math.abs(chunkOf(me.y) - msg.cy) <= 1) markSeenAround(c, me.x, me.y);
          }
          this.changed();
        }
        break;
      }
      case 'pos': {
        const a = this.advs.get(msg.id);
        if (!a) break;
        const cur = this.displayPos(a.id, now);
        const dist = Math.max(Math.abs(msg.x - cur[0]), Math.abs(msg.y - cur[1]));
        const stepMs = 1000 / (msg.speed || 4);
        this.anims.set(a.id, { fx: cur[0], fy: cur[1], tx: msg.x, ty: msg.y, start: now, dur: Math.min(1200, Math.max(stepMs, dist * stepMs)) });
        a.x = msg.x;
        a.y = msg.y;
        a.moving = msg.moving;
        if (a.id === this.myAdvId) {
          const i = this.myPath.findIndex(([x, y]) => x === msg.x && y === msg.y);
          if (i >= 0) this.myPath = this.myPath.slice(i + 1);
          if (!msg.moving) this.myPath = [];
          const t = this.trails.get(a.id) ?? [];
          const last = t[t.length - 1];
          if (!last || Math.max(Math.abs(last[0] - a.x), Math.abs(last[1] - a.y)) >= 6 || !msg.moving) t.push([a.x, a.y]);
          this.trails.set(a.id, t);
        }
        this.changed();
        break;
      }
      case 'path':
        if (msg.id === this.myAdvId) {
          this.myPath = msg.path;
          this.changed();
        }
        break;
      case 'adventurer':
        this.advs.set(msg.adventurer.id, msg.adventurer);
        this.changed();
        break;
      case 'gone':
        this.advs.delete(msg.id);
        this.changed();
        break;
      case 'place':
        this.places.set(msg.place.id, msg.place);
        this.notice = `Discovered: ${msg.place.name}`;
        this.changed();
        break;
      case 'error':
        this.notice = errorText(msg.error);
        this.changed();
        break;
      default:
        break;
    }
  }

  displayPos(id: number, now: number): [number, number] {
    const a = this.advs.get(id);
    if (!a) return [0, 0];
    const anim = this.anims.get(id);
    if (!anim) return [a.x, a.y];
    const t = Math.min(1, (now - anim.start) / anim.dur);
    if (t >= 1) {
      this.anims.delete(id);
      return [anim.tx, anim.ty];
    }
    return [anim.fx + (anim.tx - anim.fx) * t, anim.fy + (anim.ty - anim.fy) * t];
  }

  animating(): boolean {
    return this.anims.size > 0;
  }

  wsUrl(): string {
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${BASE}ws`;
  }
}

function markSeenAround(c: ClientChunk, x: number, y: number): void {
  if (!c.seen) return;
  for (let j = 0; j < CHUNK; j++) {
    for (let i = 0; i < CHUNK; i++) {
      const wx = c.cx * CHUNK + i;
      const wy = c.cy * CHUNK + j;
      const dx = wx - x;
      const dy = wy - y;
      if (dx * dx + dy * dy <= 72) {
        const k = j * CHUNK + i;
        c.seen[k >> 3] |= 1 << (k & 7);
      }
    }
  }
}

export function errorText(code: string): string {
  switch (code) {
    case 'blocked':
      return "You can't stand there.";
    case 'not_generated':
      return 'That land has not been made yet. Walk closer.';
    case 'unreachable':
      return 'No way there from here (yet).';
    case 'unknown_place':
      return 'Nobody has found that place yet.';
    case 'too_fast':
      return 'Slow down a little.';
    default:
      return 'Something went wrong.';
  }
}

export function getBitAt(bits: Uint8Array | null, i: number): boolean {
  return bits ? (bits[i >> 3] & (1 << (i & 7))) !== 0 : false;
}

export function timeAgo(iso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

export function direction(dx: number, dy: number): string {
  if (dx === 0 && dy === 0) return 'here';
  const a = (Math.atan2(dy, dx) * 180) / Math.PI; // 0 = east, 90 = south
  const names = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
  return names[(Math.round(a / 45) + 8) % 8];
}
