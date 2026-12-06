// Dungeon interiors (spec 5.2 step 6). Generated on first entry from (world
// seed, place id), then stored. Rooms and corridors of the same tile types
// the overworld uses, on their own plane: interior tile (x, y) lives at
// 0 <= x, y < DUNGEON_SIZE and never touches overworld tiles.
//
// The proof, like the overworld's: the exit, every room, the boss room, every
// monster group and every chest form one connected walkable area. A dungeon
// that fails is never saved.
import { makeRng } from '../rules/dice.ts';
import type { Rng } from '../rules/dice.ts';
import { bossGroup, roomGroup } from '../rules/monsters.ts';
import type { FoeSpec } from '../rules/monsters.ts';
import { hash4 } from './noise.ts';
import { F, T, isWalkable } from './tiles.ts';

export const DUNGEON_SIZE = 64;

export class DungeonProofError extends Error {}

export interface Room {
  x0: number;
  y0: number;
  x1: number; // inclusive
  y1: number; // inclusive
}

export interface DungeonGroup {
  id: string;
  room: number;
  x: number;
  y: number;
  boss: boolean;
  foes: FoeSpec[];
}

export interface DungeonChest {
  id: string;
  x: number;
  y: number;
  boss: boolean;
}

export interface DungeonPlan {
  size: number;
  terrain: Uint8Array;
  feature: Uint8Array;
  height: Uint8Array;
  /** The way back out: standing here, you can leave. */
  exit: [number, number];
  /** Where you arrive. */
  entry: [number, number];
  rooms: Room[];
  bossRoom: number;
  groups: DungeonGroup[];
  chests: DungeonChest[];
}

function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const centre = (r: Room): [number, number] => [Math.floor((r.x0 + r.x1) / 2), Math.floor((r.y0 + r.y1) / 2)];

function overlaps(a: Room, b: Room, gap: number): boolean {
  return a.x0 - gap <= b.x1 && b.x0 - gap <= a.x1 && a.y0 - gap <= b.y1 && b.y0 - gap <= a.y1;
}

function between(rng: Rng, lo: number, hi: number): number {
  return lo + Math.floor(rng.next() * (hi - lo + 1));
}

/** Flood fill (4-connected) from (x, y) over walkable tiles. */
export function floodFrom(terrain: Uint8Array, size: number, x: number, y: number): Uint8Array {
  const seen = new Uint8Array(size * size);
  if (!isWalkable(terrain[y * size + x])) return seen;
  const stack = [y * size + x];
  seen[y * size + x] = 1;
  while (stack.length) {
    const i = stack.pop() as number;
    const cx = i % size;
    const cy = (i - cx) / size;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const j = ny * size + nx;
      if (!seen[j] && isWalkable(terrain[j])) {
        seen[j] = 1;
        stack.push(j);
      }
    }
  }
  return seen;
}

/** The invariant: one connected area holding the exit, every room, every group and every chest. */
export function proveDungeon(p: DungeonPlan): { ok: true } | { ok: false; reason: string } {
  const n = p.size;
  const reach = floodFrom(p.terrain, n, p.exit[0], p.exit[1]);
  const at = (x: number, y: number): boolean => reach[y * n + x] === 1;
  if (!at(p.exit[0], p.exit[1])) return { ok: false, reason: 'the exit is not walkable' };
  if (!at(p.entry[0], p.entry[1])) return { ok: false, reason: 'the arrival tile cannot reach the exit' };
  for (let i = 0; i < n * n; i++) if (isWalkable(p.terrain[i]) && !reach[i]) return { ok: false, reason: `tile ${i % n},${Math.floor(i / n)} is cut off` };
  for (const [i, r] of p.rooms.entries()) {
    const [cx, cy] = centre(r);
    if (!at(cx, cy)) return { ok: false, reason: `room ${i} is cut off` };
  }
  for (const g of p.groups) if (!at(g.x, g.y)) return { ok: false, reason: `group ${g.id} is cut off` };
  for (const c of p.chests) if (!at(c.x, c.y)) return { ok: false, reason: `chest ${c.id} is cut off` };
  if (p.bossRoom === 0) return { ok: false, reason: 'the boss would wait at the door' };
  if (!p.groups.some((g) => g.boss && g.room === p.bossRoom)) return { ok: false, reason: 'no boss in the boss room' };
  return { ok: true };
}

/** Generates (and proves) the interior of a dungeon place. Pure: same inputs, same dungeon. */
export function generateDungeon(seed: number, placeId: string, danger: number): DungeonPlan {
  const n = DUNGEON_SIZE;
  const rng = makeRng(hash4(seed, strHash(placeId), 0x0d0d, 7));
  const terrain = new Uint8Array(n * n).fill(T.WALL);
  const feature = new Uint8Array(n * n);
  const height = new Uint8Array(n * n).fill(4);

  // Rooms: up to 10, none touching.
  const rooms: Room[] = [];
  const target = between(rng, 7, 10);
  for (let tries = 0; tries < 400 && rooms.length < target; tries++) {
    const w = between(rng, 5, 11);
    const h = between(rng, 5, 9);
    const x0 = between(rng, 2, n - w - 3);
    const y0 = between(rng, 2, n - h - 3);
    const r = { x0, y0, x1: x0 + w - 1, y1: y0 + h - 1 };
    if (rooms.some((o) => overlaps(o, r, 2))) continue;
    rooms.push(r);
  }
  for (const r of rooms) {
    const hBand = between(rng, 3, 5);
    for (let y = r.y0; y <= r.y1; y++) {
      for (let x = r.x0; x <= r.x1; x++) {
        terrain[y * n + x] = T.FLOOR;
        height[y * n + x] = hBand;
      }
    }
  }

  // Corridors: a spanning tree over the room centres (Prim), plus a couple of loops.
  const carve = (ax: number, ay: number, bx: number, by: number): void => {
    const horizontalFirst = rng.next() < 0.5;
    const pts: Array<[number, number]> = horizontalFirst ? [[bx, ay]] : [[ax, by]];
    let [x, y] = [ax, ay];
    for (const [tx, ty] of [...pts, [bx, by] as [number, number]]) {
      while (x !== tx || y !== ty) {
        if (x !== tx) x += Math.sign(tx - x);
        else y += Math.sign(ty - y);
        if (terrain[y * n + x] === T.WALL) terrain[y * n + x] = T.FLOOR;
      }
    }
  };
  const inTree = new Set<number>([0]);
  const edges: Array<[number, number]> = [];
  while (inTree.size < rooms.length) {
    let best: [number, number, number] | null = null;
    for (const a of inTree) {
      for (let b = 0; b < rooms.length; b++) {
        if (inTree.has(b)) continue;
        const [ax, ay] = centre(rooms[a]);
        const [bx, by] = centre(rooms[b]);
        const d = Math.abs(ax - bx) + Math.abs(ay - by);
        if (!best || d < best[2]) best = [a, b, d];
      }
    }
    if (!best) break;
    inTree.add(best[1]);
    edges.push([best[0], best[1]]);
  }
  for (let k = 0; k < 2 && rooms.length > 3; k++) edges.push([between(rng, 0, rooms.length - 1), between(rng, 0, rooms.length - 1)]);
  for (const [a, b] of edges) {
    if (a === b) continue;
    const [ax, ay] = centre(rooms[a]);
    const [bx, by] = centre(rooms[b]);
    carve(ax, ay, bx, by);
  }

  // The way out sits in the first room; you arrive next to it.
  const first = rooms[0];
  const exit: [number, number] = [first.x0, first.y0];
  feature[exit[1] * n + exit[0]] = F.DUNGEON;
  const entry: [number, number] = [first.x0 + 1, first.y0 + 1];

  // The boss waits in the room furthest (by walking) from the exit.
  const dist = new Int32Array(n * n).fill(-1);
  const queue = [exit[1] * n + exit[0]];
  dist[queue[0]] = 0;
  for (let qi = 0; qi < queue.length; qi++) {
    const i = queue[qi];
    const x = i % n;
    const y = (i - x) / n;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = (y + dy) * n + (x + dx);
      if (x + dx < 0 || y + dy < 0 || x + dx >= n || y + dy >= n || dist[j] >= 0 || !isWalkable(terrain[j])) continue;
      dist[j] = dist[i] + 1;
      queue.push(j);
    }
  }
  let bossRoom = rooms.length - 1;
  let far = -1;
  for (let i = 1; i < rooms.length; i++) {
    const [cx, cy] = centre(rooms[i]);
    if (dist[cy * n + cx] > far) {
      far = dist[cy * n + cx];
      bossRoom = i;
    }
  }

  const groups: DungeonGroup[] = [];
  const chests: DungeonChest[] = [];
  const [bx, by] = centre(rooms[bossRoom]);
  groups.push({ id: 'g0', room: bossRoom, x: bx, y: by, boss: true, foes: bossGroup(rng, danger) });
  chests.push({ id: 'c0', x: rooms[bossRoom].x1, y: rooms[bossRoom].y1, boss: true });
  for (let i = 1; i < rooms.length; i++) {
    if (i === bossRoom) continue;
    const r = rooms[i];
    const [cx, cy] = centre(r);
    if (rng.next() < 0.6) groups.push({ id: `g${groups.length}`, room: i, x: cx, y: cy, boss: false, foes: roomGroup(rng, danger) });
    if (rng.next() < 0.35) chests.push({ id: `c${chests.length}`, x: r.x0 + between(rng, 0, r.x1 - r.x0), y: r.y1, boss: false });
  }

  const plan: DungeonPlan = { size: n, terrain, feature, height, exit, entry, rooms, bossRoom, groups, chests };
  const proof = proveDungeon(plan);
  if (!proof.ok) throw new DungeonProofError(`dungeon ${placeId} (seed ${seed}) failed the connectivity proof: ${proof.reason}`);
  return plan;
}
