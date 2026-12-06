// Tile art, drawn in code. Each (terrain, variant, edge mask, size) is drawn
// once to an offscreen canvas and then blitted; nothing is redrawn from paths
// per frame.
import { F, T } from '../../world/tiles.ts';

const cache = new Map<string, HTMLCanvasElement>();

/** Edge mask bits. */
export const N = 1;
export const E = 2;
export const S = 4;
export const W = 8;

export const VARIANTS = 6;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  return [c, g];
}

const GRASS = ['#5a7a3a', '#557436', '#5f8040'];

function grass(g: CanvasRenderingContext2D, s: number, v: number, base?: string): void {
  const r = rng(1000 + v);
  g.fillStyle = base ?? GRASS[v % 3];
  g.fillRect(0, 0, s, s);
  // soft mottling
  for (let i = 0; i < 5; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(40,60,20,0.18)' : 'rgba(140,170,80,0.12)';
    g.beginPath();
    g.ellipse(r() * s, r() * s, s * (0.12 + r() * 0.15), s * (0.08 + r() * 0.1), r() * Math.PI, 0, Math.PI * 2);
    g.fill();
  }
  // blades
  g.lineWidth = Math.max(1, s / 24);
  g.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const x = r() * s;
    const y = r() * s;
    g.strokeStyle = r() < 0.5 ? 'rgba(35,55,20,0.55)' : 'rgba(150,180,90,0.45)';
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (r() - 0.5) * s * 0.08, y - s * (0.07 + r() * 0.06));
    g.stroke();
  }
  if (base) return;
  if (v === 4) {
    // flowers
    const colours = ['#f1e08a', '#e7a3b8', '#f4f1e6', '#b9a6e8'];
    for (let i = 0; i < 4; i++) {
      g.fillStyle = colours[Math.floor(r() * colours.length)];
      g.beginPath();
      g.arc(s * (0.15 + r() * 0.7), s * (0.15 + r() * 0.7), Math.max(1, s / 22), 0, Math.PI * 2);
      g.fill();
    }
  } else if (v === 5) {
    // a tuft
    const cx = s * (0.3 + r() * 0.4);
    const cy = s * (0.4 + r() * 0.35);
    g.strokeStyle = '#3e5a26';
    g.lineWidth = Math.max(1, s / 18);
    for (let k = -2; k <= 2; k++) {
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + k * s * 0.05, cy - s * (0.16 - Math.abs(k) * 0.03));
      g.stroke();
    }
  }
}

function shadowBlob(g: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number): void {
  g.fillStyle = 'rgba(10,20,5,0.35)';
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  g.fill();
}

function tree(g: CanvasRenderingContext2D, x: number, y: number, rad: number, tone: number): void {
  shadowBlob(g, x + rad * 0.35, y + rad * 0.45, rad * 1.05, rad * 0.75);
  const dark = ['#2c4a22', '#2f5126', '#36552a'][tone % 3];
  const mid = ['#3e6630', '#447034', '#4a6d33'][tone % 3];
  g.fillStyle = dark;
  g.beginPath();
  g.arc(x, y, rad, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = mid;
  for (const [ox, oy, rr] of [[-0.35, -0.2, 0.55], [0.3, -0.3, 0.5], [0, 0.25, 0.55]]) {
    g.beginPath();
    g.arc(x + ox * rad, y + oy * rad, rr * rad, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = 'rgba(180,210,120,0.35)';
  g.beginPath();
  g.arc(x - rad * 0.3, y - rad * 0.35, rad * 0.3, 0, Math.PI * 2);
  g.fill();
}

function pine(g: CanvasRenderingContext2D, x: number, y: number, h: number): void {
  shadowBlob(g, x + h * 0.25, y + h * 0.35, h * 0.45, h * 0.25);
  g.fillStyle = '#29442a';
  g.beginPath();
  g.moveTo(x, y - h * 0.6);
  g.lineTo(x + h * 0.38, y + h * 0.3);
  g.lineTo(x - h * 0.38, y + h * 0.3);
  g.closePath();
  g.fill();
  g.fillStyle = '#365a34';
  g.beginPath();
  g.moveTo(x, y - h * 0.6);
  g.lineTo(x + h * 0.38, y + h * 0.3);
  g.lineTo(x, y + h * 0.3);
  g.closePath();
  g.fill();
}

function forest(g: CanvasRenderingContext2D, s: number, v: number): void {
  grass(g, s, v % 3, '#465f30');
  const r = rng(2000 + v);
  if (v % 3 === 0) {
    tree(g, s * 0.5, s * 0.48, s * 0.4, v);
  } else if (v % 3 === 1) {
    tree(g, s * 0.32, s * 0.36, s * 0.27, v);
    tree(g, s * 0.66, s * 0.62, s * 0.3, v + 1);
  } else {
    pine(g, s * (0.35 + r() * 0.1), s * 0.5, s * 0.62);
    pine(g, s * (0.68 + r() * 0.1), s * 0.62, s * 0.5);
  }
}

const WATER_DEEP = '#2b5170';
const WATER_RIVER = '#2f5a78';
const SHALLOW = '#4f8299';

function waterTile(g: CanvasRenderingContext2D, s: number, v: number, mask: number, deep: string): void {
  g.fillStyle = deep;
  g.fillRect(0, 0, s, s);
  const r = rng(3000 + v);
  g.strokeStyle = 'rgba(160,200,220,0.22)';
  g.lineWidth = Math.max(1, s / 28);
  for (let i = 0; i < 2; i++) {
    const y = s * (0.25 + r() * 0.5);
    const x = s * r() * 0.5;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + s * 0.12, y - s * 0.05, x + s * 0.25, y);
    g.stroke();
  }
  shore(g, s, mask);
}

/** Shallow strip, sand lip and foam on every edge that meets land. */
function shore(g: CanvasRenderingContext2D, s: number, mask: number): void {
  if (!mask) return;
  const band = s * 0.3;
  const lip = s * 0.1;
  const edges: Array<[number, number, number, number, number]> = [];
  if (mask & N) edges.push([0, 0, s, band, N]);
  if (mask & S) edges.push([0, s - band, s, band, S]);
  if (mask & W) edges.push([0, 0, band, s, W]);
  if (mask & E) edges.push([s - band, 0, band, s, E]);
  for (const [x, y, w, h, side] of edges) {
    const grad =
      side === N ? g.createLinearGradient(0, 0, 0, h) : side === S ? g.createLinearGradient(0, s, 0, s - h) : side === W ? g.createLinearGradient(0, 0, w, 0) : g.createLinearGradient(s, 0, s - w, 0);
    grad.addColorStop(0, SHALLOW);
    grad.addColorStop(1, 'rgba(79,130,153,0)');
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
  }
  g.fillStyle = '#c8b47e';
  if (mask & N) g.fillRect(0, 0, s, lip);
  if (mask & S) g.fillRect(0, s - lip, s, lip);
  if (mask & W) g.fillRect(0, 0, lip, s);
  if (mask & E) g.fillRect(s - lip, 0, lip, s);
  g.strokeStyle = 'rgba(235,245,245,0.6)';
  g.lineWidth = Math.max(1, s / 22);
  g.beginPath();
  if (mask & N) {
    g.moveTo(0, lip + 1);
    g.lineTo(s, lip + 1);
  }
  if (mask & S) {
    g.moveTo(0, s - lip - 1);
    g.lineTo(s, s - lip - 1);
  }
  if (mask & W) {
    g.moveTo(lip + 1, 0);
    g.lineTo(lip + 1, s);
  }
  if (mask & E) {
    g.moveTo(s - lip - 1, 0);
    g.lineTo(s - lip - 1, s);
  }
  g.stroke();
}

function shallows(g: CanvasRenderingContext2D, s: number, v: number, mask: number, ford: boolean): void {
  g.fillStyle = SHALLOW;
  g.fillRect(0, 0, s, s);
  const r = rng(4000 + v);
  g.fillStyle = 'rgba(200,180,120,0.25)';
  for (let i = 0; i < 3; i++) {
    g.beginPath();
    g.ellipse(r() * s, r() * s, s * 0.15, s * 0.08, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  shore(g, s, mask);
  if (ford) {
    for (const [x, y] of [[0.25, 0.3], [0.62, 0.45], [0.35, 0.72], [0.75, 0.8]]) {
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.beginPath();
      g.ellipse(s * x + 1, s * y + 1.5, s * 0.12, s * 0.09, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#a9a394';
      g.beginPath();
      g.ellipse(s * x, s * y, s * 0.12, s * 0.09, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.25)';
      g.beginPath();
      g.ellipse(s * x - s * 0.03, s * y - s * 0.03, s * 0.05, s * 0.03, 0, 0, Math.PI * 2);
      g.fill();
    }
  }
}

function sand(g: CanvasRenderingContext2D, s: number, v: number): void {
  g.fillStyle = ['#c9b27a', '#c4ab72', '#cdb784'][v % 3];
  g.fillRect(0, 0, s, s);
  const r = rng(5000 + v);
  for (let i = 0; i < 10; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(120,95,50,0.35)' : 'rgba(255,245,210,0.4)';
    g.fillRect(r() * s, r() * s, Math.max(1, s / 28), Math.max(1, s / 28));
  }
}

function boulder(g: CanvasRenderingContext2D, x: number, y: number, rad: number): void {
  shadowBlob(g, x + rad * 0.3, y + rad * 0.45, rad * 1.1, rad * 0.7);
  g.fillStyle = '#6f6b63';
  g.beginPath();
  g.moveTo(x - rad, y + rad * 0.4);
  g.lineTo(x - rad * 0.7, y - rad * 0.6);
  g.lineTo(x + rad * 0.1, y - rad);
  g.lineTo(x + rad, y - rad * 0.3);
  g.lineTo(x + rad * 0.8, y + rad * 0.6);
  g.closePath();
  g.fill();
  g.fillStyle = '#958f84';
  g.beginPath();
  g.moveTo(x - rad * 0.7, y - rad * 0.6);
  g.lineTo(x + rad * 0.1, y - rad);
  g.lineTo(x + rad, y - rad * 0.3);
  g.lineTo(x - rad * 0.1, y - rad * 0.2);
  g.closePath();
  g.fill();
}

function rock(g: CanvasRenderingContext2D, s: number, v: number): void {
  g.fillStyle = '#5d5a50';
  g.fillRect(0, 0, s, s);
  const r = rng(6000 + v);
  for (let i = 0; i < 6; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(30,28,24,0.3)' : 'rgba(170,165,150,0.2)';
    g.fillRect(r() * s, r() * s, s * 0.2, s * 0.08);
  }
  boulder(g, s * 0.45, s * 0.52, s * 0.36);
  if (v % 2) boulder(g, s * 0.78, s * 0.78, s * 0.16);
}

function stony(g: CanvasRenderingContext2D, s: number, v: number, pass: boolean): void {
  g.fillStyle = pass ? '#8a8270' : ['#6d6c4c', '#706e50', '#67663f'][v % 3];
  g.fillRect(0, 0, s, s);
  const r = rng(7000 + v);
  for (let i = 0; i < 7; i++) {
    const x = r() * s;
    const y = r() * s;
    const rad = s * (0.03 + r() * 0.05);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.beginPath();
    g.ellipse(x + 1, y + 1, rad, rad * 0.7, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#a19b8b';
    g.beginPath();
    g.ellipse(x, y, rad, rad * 0.7, 0, 0, Math.PI * 2);
    g.fill();
  }
}

function marsh(g: CanvasRenderingContext2D, s: number, v: number): void {
  g.fillStyle = '#4c5b3a';
  g.fillRect(0, 0, s, s);
  const r = rng(8000 + v);
  g.fillStyle = '#3b5563';
  for (let i = 0; i < 2; i++) {
    g.beginPath();
    g.ellipse(r() * s, r() * s, s * (0.15 + r() * 0.12), s * (0.08 + r() * 0.06), r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  g.strokeStyle = '#8d9a5c';
  g.lineWidth = Math.max(1, s / 26);
  for (let i = 0; i < 7; i++) {
    const x = r() * s;
    const y = r() * s;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (r() - 0.5) * s * 0.06, y - s * 0.16);
    g.stroke();
  }
}

/** Dirt track with arms towards connected neighbours. */
function road(g: CanvasRenderingContext2D, s: number, v: number, mask: number): void {
  grass(g, s, v % 3);
  const w = s * 0.56;
  const o = (s - w) / 2;
  const draw = (colour: string, inset: number): void => {
    g.fillStyle = colour;
    g.beginPath();
    g.roundRect(o + inset, o + inset, w - 2 * inset, w - 2 * inset, w * 0.3);
    g.fill();
    if (mask & N) g.fillRect(o + inset, 0, w - 2 * inset, s / 2);
    if (mask & S) g.fillRect(o + inset, s / 2, w - 2 * inset, s / 2);
    if (mask & W) g.fillRect(0, o + inset, s / 2, w - 2 * inset);
    if (mask & E) g.fillRect(s / 2, o + inset, s / 2, w - 2 * inset);
  };
  draw('#7c6544', 0);
  draw('#9c8158', s * 0.05);
  const r = rng(9000 + v);
  for (let i = 0; i < 6; i++) {
    g.fillStyle = 'rgba(70,50,30,0.35)';
    g.fillRect(o + r() * w * 0.8, o + r() * w * 0.8, Math.max(1, s / 24), Math.max(1, s / 24));
  }
}

/** A full wooden deck, so a bridge that steps diagonally across a river still reads as one bridge. */
function bridge(g: CanvasRenderingContext2D, s: number, v: number, mask: number): void {
  waterTile(g, s, v, 0, WATER_RIVER);
  const across = (mask & (E | W)) !== 0 && (mask & (N | S)) === 0;
  g.fillStyle = '#8b6a43';
  g.fillRect(0, 0, s, s);
  g.strokeStyle = '#5e4529';
  g.lineWidth = Math.max(1, s / 28);
  g.beginPath();
  for (let i = 1; i < 5; i++) {
    const p = (s * i) / 5;
    if (across) {
      g.moveTo(p, 0);
      g.lineTo(p, s);
    } else {
      g.moveTo(0, p);
      g.lineTo(s, p);
    }
  }
  g.stroke();
  g.fillStyle = 'rgba(255,230,190,0.12)';
  g.fillRect(0, 0, s, s * 0.12);
  // Rails on every side that does not continue the bridge or road.
  g.fillStyle = '#4e3a22';
  const r = Math.max(2, s * 0.1);
  if (!(mask & N)) g.fillRect(0, 0, s, r);
  if (!(mask & S)) g.fillRect(0, s - r, s, r);
  if (!(mask & W)) g.fillRect(0, 0, r, s);
  if (!(mask & E)) g.fillRect(s - r, 0, r, s);
}

function floor(g: CanvasRenderingContext2D, s: number, v: number): void {
  g.fillStyle = '#8f887a';
  g.fillRect(0, 0, s, s);
  const r = rng(10000 + v);
  g.strokeStyle = '#6c665b';
  g.lineWidth = Math.max(1, s / 30);
  const off = v % 2 ? s / 2 : 0;
  g.beginPath();
  g.moveTo(0, s / 2);
  g.lineTo(s, s / 2);
  g.moveTo(off + s / 4, 0);
  g.lineTo(off + s / 4, s / 2);
  g.moveTo((off + (3 * s) / 4) % s, s / 2);
  g.lineTo((off + (3 * s) / 4) % s, s);
  g.stroke();
  for (let i = 0; i < 4; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    g.fillRect(r() * s, r() * s, s * 0.3, s * 0.2);
  }
}

function wall(g: CanvasRenderingContext2D, s: number, mask: number): void {
  g.fillStyle = '#4a3f36';
  g.fillRect(0, 0, s, s);
  // roof-like top face, joined towards neighbouring walls
  const inset = s * 0.14;
  g.fillStyle = '#7a4b37';
  g.fillRect(mask & W ? 0 : inset, mask & N ? 0 : inset, s - (mask & W ? 0 : inset) - (mask & E ? 0 : inset), s - (mask & N ? 0 : inset) - (mask & S ? 0 : inset));
  g.fillStyle = 'rgba(255,220,180,0.15)';
  g.fillRect(mask & W ? 0 : inset, mask & N ? 0 : inset, s, s * 0.12);
  g.strokeStyle = 'rgba(40,25,15,0.5)';
  g.lineWidth = Math.max(1, s / 30);
  for (let i = 1; i < 3; i++) {
    g.beginPath();
    g.moveTo(0, (s * i) / 3);
    g.lineTo(s, (s * i) / 3);
    g.stroke();
  }
}

export function tileSprite(terrain: number, variant: number, mask: number, size: number): HTMLCanvasElement {
  const key = `${size}:${terrain}:${variant}:${mask}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [c, g] = canvas(size);
  switch (terrain) {
    case T.GRASS:
      grass(g, size, variant);
      break;
    case T.FOREST:
      forest(g, size, variant);
      break;
    case T.WATER:
      waterTile(g, size, variant, mask, WATER_DEEP);
      break;
    case T.RIVER:
      waterTile(g, size, variant, mask, WATER_RIVER);
      break;
    case T.SHALLOWS:
      shallows(g, size, variant, mask, false);
      break;
    case T.FORD:
      shallows(g, size, variant, mask, true);
      break;
    case T.SAND:
      sand(g, size, variant);
      break;
    case T.ROCK:
      rock(g, size, variant);
      break;
    case T.STONY:
      stony(g, size, variant, false);
      break;
    case T.PASS:
      stony(g, size, variant, true);
      break;
    case T.ROAD:
      road(g, size, variant, mask);
      break;
    case T.BRIDGE:
      bridge(g, size, variant, mask);
      break;
    case T.FLOOR:
      floor(g, size, variant);
      break;
    case T.WALL:
      wall(g, size, mask);
      break;
    case T.MARSH:
      marsh(g, size, variant);
      break;
    default:
      g.fillStyle = '#0d0f13';
      g.fillRect(0, 0, size, size);
  }
  cache.set(key, c);
  return c;
}

/** Features are drawn over the tile, slightly larger than it, centred. */
export function featureSprite(feature: number, size: number): HTMLCanvasElement | null {
  if (feature === F.NONE) return null;
  const key = `f:${size}:${feature}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const s = size * 2;
  const [c, g] = canvas(s);
  const m = s / 2;
  const u = size;
  switch (feature) {
    case F.SETTLEMENT: {
      // a stone well
      shadowBlob(g, m + u * 0.12, m + u * 0.2, u * 0.45, u * 0.3);
      g.fillStyle = '#7d776b';
      g.beginPath();
      g.arc(m, m, u * 0.42, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#244258';
      g.beginPath();
      g.arc(m, m, u * 0.26, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#5a3c22';
      g.lineWidth = u * 0.08;
      g.beginPath();
      g.moveTo(m - u * 0.45, m - u * 0.05);
      g.lineTo(m + u * 0.45, m - u * 0.05);
      g.stroke();
      break;
    }
    case F.DUNGEON: {
      shadowBlob(g, m + u * 0.1, m + u * 0.25, u * 0.6, u * 0.32);
      g.fillStyle = '#5c584f';
      g.beginPath();
      g.arc(m, m + u * 0.15, u * 0.55, Math.PI, 0);
      g.lineTo(m + u * 0.55, m + u * 0.35);
      g.lineTo(m - u * 0.55, m + u * 0.35);
      g.closePath();
      g.fill();
      g.fillStyle = '#0b0a09';
      g.beginPath();
      g.arc(m, m + u * 0.2, u * 0.32, Math.PI, 0);
      g.lineTo(m + u * 0.32, m + u * 0.35);
      g.lineTo(m - u * 0.32, m + u * 0.35);
      g.closePath();
      g.fill();
      break;
    }
    case F.RUIN: {
      shadowBlob(g, m + u * 0.15, m + u * 0.3, u * 0.3, u * 0.15);
      g.fillStyle = '#9a9384';
      g.fillRect(m - u * 0.16, m - u * 0.45, u * 0.32, u * 0.75);
      g.fillStyle = '#7a7466';
      g.beginPath();
      g.moveTo(m - u * 0.16, m - u * 0.45);
      g.lineTo(m + u * 0.16, m - u * 0.3);
      g.lineTo(m + u * 0.16, m - u * 0.45);
      g.closePath();
      g.fill();
      g.fillRect(m + u * 0.2, m + u * 0.15, u * 0.3, u * 0.16);
      break;
    }
    case F.LANDMARK: {
      shadowBlob(g, m + u * 0.25, m + u * 0.35, u * 0.4, u * 0.14);
      g.fillStyle = '#827d72';
      g.beginPath();
      g.moveTo(m - u * 0.18, m + u * 0.35);
      g.lineTo(m - u * 0.14, m - u * 0.55);
      g.quadraticCurveTo(m, m - u * 0.72, m + u * 0.14, m - u * 0.55);
      g.lineTo(m + u * 0.2, m + u * 0.35);
      g.closePath();
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.fillRect(m - u * 0.1, m - u * 0.45, u * 0.06, u * 0.7);
      g.fillStyle = 'rgba(224,164,74,0.9)';
      g.beginPath();
      g.arc(m, m - u * 0.25, u * 0.06, 0, Math.PI * 2);
      g.fill();
      break;
    }
    // Phase 3b sites: one small mark per kind, on the entrance tile.
    case F.HAMLET: {
      // a little well-head and a post
      shadowBlob(g, m + u * 0.1, m + u * 0.2, u * 0.35, u * 0.22);
      g.fillStyle = '#7d776b';
      g.fillRect(m - u * 0.3, m - u * 0.1, u * 0.6, u * 0.35);
      g.fillStyle = '#5a3c22';
      g.fillRect(m - u * 0.34, m - u * 0.45, u * 0.08, u * 0.4);
      g.fillRect(m + u * 0.26, m - u * 0.45, u * 0.08, u * 0.4);
      g.fillRect(m - u * 0.36, m - u * 0.5, u * 0.72, u * 0.08);
      break;
    }
    case F.FARM: {
      // a hay rick
      shadowBlob(g, m + u * 0.12, m + u * 0.25, u * 0.4, u * 0.18);
      g.fillStyle = '#c9a85a';
      g.beginPath();
      g.moveTo(m - u * 0.38, m + u * 0.3);
      g.quadraticCurveTo(m, m - u * 0.75, m + u * 0.38, m + u * 0.3);
      g.closePath();
      g.fill();
      g.strokeStyle = '#8a6a2a';
      g.lineWidth = u * 0.05;
      g.stroke();
      break;
    }
    case F.MILL: {
      // a millstone
      shadowBlob(g, m + u * 0.1, m + u * 0.2, u * 0.4, u * 0.2);
      g.fillStyle = '#8d877b';
      g.beginPath();
      g.arc(m, m, u * 0.38, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#5b564d';
      g.beginPath();
      g.arc(m, m, u * 0.1, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#5b564d';
      g.lineWidth = u * 0.04;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI;
        g.beginPath();
        g.moveTo(m + Math.cos(a) * u * 0.12, m + Math.sin(a) * u * 0.12);
        g.lineTo(m + Math.cos(a) * u * 0.36, m + Math.sin(a) * u * 0.36);
        g.stroke();
      }
      break;
    }
    case F.CAMP: {
      // a campfire
      g.fillStyle = '#4a3020';
      g.fillRect(m - u * 0.35, m + u * 0.12, u * 0.7, u * 0.1);
      g.fillStyle = '#e0763a';
      g.beginPath();
      g.moveTo(m - u * 0.22, m + u * 0.15);
      g.quadraticCurveTo(m - u * 0.1, m - u * 0.4, m, m - u * 0.5);
      g.quadraticCurveTo(m + u * 0.1, m - u * 0.4, m + u * 0.22, m + u * 0.15);
      g.closePath();
      g.fill();
      g.fillStyle = '#ffd27a';
      g.beginPath();
      g.arc(m, m, u * 0.1, 0, Math.PI * 2);
      g.fill();
      break;
    }
    case F.SHRINE: {
      // a little roofed shrine with a candle
      shadowBlob(g, m + u * 0.1, m + u * 0.3, u * 0.35, u * 0.15);
      g.fillStyle = '#9a9384';
      g.fillRect(m - u * 0.22, m - u * 0.2, u * 0.44, u * 0.5);
      g.fillStyle = '#5a3c22';
      g.beginPath();
      g.moveTo(m - u * 0.32, m - u * 0.2);
      g.lineTo(m, m - u * 0.5);
      g.lineTo(m + u * 0.32, m - u * 0.2);
      g.closePath();
      g.fill();
      g.fillStyle = 'rgba(255,210,122,0.95)';
      g.beginPath();
      g.arc(m, m + u * 0.02, u * 0.07, 0, Math.PI * 2);
      g.fill();
      break;
    }
    case F.TOWER: {
      // a beacon brazier on the tower floor
      g.fillStyle = '#4b4842';
      g.fillRect(m - u * 0.2, m - u * 0.05, u * 0.4, u * 0.3);
      g.fillStyle = '#e0763a';
      g.beginPath();
      g.arc(m, m - u * 0.12, u * 0.16, 0, Math.PI * 2);
      g.fill();
      break;
    }
    case F.CAVE: {
      shadowBlob(g, m + u * 0.05, m + u * 0.25, u * 0.5, u * 0.2);
      g.fillStyle = '#0b0a09';
      g.beginPath();
      g.ellipse(m, m + u * 0.05, u * 0.38, u * 0.3, 0, Math.PI, 0);
      g.lineTo(m + u * 0.38, m + u * 0.3);
      g.lineTo(m - u * 0.38, m + u * 0.3);
      g.closePath();
      g.fill();
      break;
    }
    case F.WRECK: {
      // a broken hull, ribs up
      g.strokeStyle = '#6b4a2e';
      g.lineWidth = u * 0.08;
      g.beginPath();
      g.moveTo(m - u * 0.42, m + u * 0.1);
      g.quadraticCurveTo(m, m + u * 0.45, m + u * 0.42, m + u * 0.05);
      g.stroke();
      for (const dx of [-0.25, 0, 0.25]) {
        g.beginPath();
        g.moveTo(m + dx * u, m + u * 0.22);
        g.lineTo(m + dx * u * 1.2, m - u * 0.3);
        g.stroke();
      }
      break;
    }
    case F.GALLOWS: {
      g.strokeStyle = '#3b2814';
      g.lineWidth = u * 0.09;
      g.beginPath();
      g.moveTo(m - u * 0.25, m + u * 0.4);
      g.lineTo(m - u * 0.25, m - u * 0.5);
      g.lineTo(m + u * 0.25, m - u * 0.5);
      g.stroke();
      g.lineWidth = u * 0.04;
      g.strokeStyle = '#8a7a5a';
      g.beginPath();
      g.moveTo(m + u * 0.2, m - u * 0.5);
      g.lineTo(m + u * 0.2, m - u * 0.15);
      g.stroke();
      g.beginPath();
      g.arc(m + u * 0.2, m - u * 0.08, u * 0.07, 0, Math.PI * 2);
      g.stroke();
      break;
    }
    case F.STONES: {
      // a small flat altar stone in the middle of the ring
      shadowBlob(g, m + u * 0.08, m + u * 0.18, u * 0.3, u * 0.12);
      g.fillStyle = '#827d72';
      g.fillRect(m - u * 0.25, m - u * 0.08, u * 0.5, u * 0.22);
      g.fillStyle = 'rgba(160,120,220,0.85)';
      g.beginPath();
      g.arc(m, m - u * 0.15, u * 0.06, 0, Math.PI * 2);
      g.fill();
      break;
    }
    case F.DOOR: {
      g.fillStyle = '#5e3f22';
      g.fillRect(m - u * 0.3, m - u * 0.3, u * 0.6, u * 0.6);
      g.strokeStyle = '#3b2814';
      g.lineWidth = u * 0.05;
      g.strokeRect(m - u * 0.3, m - u * 0.3, u * 0.6, u * 0.6);
      break;
    }
    default:
      return null;
  }
  cache.set(key, c);
  return c;
}

export function clearSprites(): void {
  cache.clear();
}
