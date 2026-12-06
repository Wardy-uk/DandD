// The setting varies by region (Nick's decision, 6 Dec 2026): grim and muddy
// near the origin, stranger and more magical the further out you go. A pure
// function of the region's distance from the origin, with a written brief per
// band that goes into the DM's prompt and the naming prompt.

export type FlavourBand = 0 | 1 | 2 | 3;

export interface BandBrief {
  band: FlavourBand;
  name: string;
  brief: string;
}

/** Region distance (in regions, straight line) at which each band starts. */
export const BAND_STARTS = [0, 2, 4, 7] as const;

export function regionDistance(rx: number, ry: number): number {
  return Math.hypot(rx, ry);
}

export function flavourBand(rx: number, ry: number): FlavourBand {
  const d = regionDistance(rx, ry);
  if (d >= BAND_STARTS[3]) return 3;
  if (d >= BAND_STARTS[2]) return 2;
  if (d >= BAND_STARTS[1]) return 1;
  return 0;
}

export const BAND_BRIEFS: readonly BandBrief[] = [
  {
    band: 0,
    name: 'The Mud',
    brief:
      'Grim, muddy, low magic. Petty lords squeezing tenants, sellswords between wars, plague villages with chalk marks on the doors, tithe men, gallows at crossroads, bad ale. Magic is rare, feared and mostly fake: hedge charms, a priest who might be a fraud. Monsters are wolves, bandits, goblins and the things people do to each other. People are poor, tired, suspicious and funny in a bleak way.',
  },
  {
    band: 1,
    name: 'The Old Marches',
    brief:
      'Still muddy, but older. Standing stones nobody built, barrows that hum at night, a saint whose bones actually work. Magic is real but costly and half understood; cunning folk and grave robbers know more than priests. Local customs are strange and binding. The roads are worse and the lords are fewer.',
  },
  {
    band: 2,
    name: 'The Uncanny Reach',
    brief:
      'The world thins. Ruins older than any kingdom, with geometry that is slightly wrong. Gods are present and take an interest: shrines answer, sometimes badly. Odd peoples live here with their own laws (the eyeless, the tide folk, people who trade in names). Weather has moods. Magic is common, dangerous and hungry.',
  },
  {
    band: 3,
    name: 'The Far Strange',
    brief:
      'Deep strangeness. Places that remember being something else, rivers that run uphill, cities of the dead that keep shop. Gods walk and bargain. Nothing is quite human and the humans who live here have paid for it. Wonders and horrors side by side; the mundane is the rare thing.',
  },
];

export function bandBrief(rx: number, ry: number): BandBrief {
  return BAND_BRIEFS[flavourBand(rx, ry)];
}
