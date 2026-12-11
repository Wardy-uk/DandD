// Phase 5a: where something is from where you stand, worked out by the
// engine and never guessed by the DM (11 Dec 2026: the DM put The Whispering
// Oak "south" and then "north-west" of Wardy from the same tile; it is
// north-west). Screen axes: x grows east, y grows SOUTH.

export type Bearing = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

const SHORT: readonly Bearing[] = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
const LONG: Readonly<Record<Bearing, string>> = { N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west' };

/** The 8-point compass bearing from (0, 0) to (dx, dy); null when it is the same tile. */
export function bearing8(dx: number, dy: number): Bearing | null {
  if (dx === 0 && dy === 0) return null;
  const a = (Math.atan2(dy, dx) * 180) / Math.PI; // 0 = east, 90 = south
  return SHORT[(Math.round(a / 45) + 8) % 8];
}

/** The bearing in words: "north-west". */
export function bearingWord(b: Bearing): string {
  return LONG[b];
}

/** Tiles between two tiles, as steps (diagonals count one). */
export function tilesBetween(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

/** "here", "1 tile north-west", "14 tiles south-east". */
export function whereText(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const d = tilesBetween(from, to);
  const b = bearing8(to.x - from.x, to.y - from.y);
  if (d === 0 || b === null) return 'here';
  return `${d} tile${d === 1 ? '' : 's'} ${bearingWord(b)}`;
}
