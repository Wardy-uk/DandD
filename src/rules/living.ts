// Phase 3b: a slice of the living world, pulled forward from phase 4. Pure
// rules for monster bands with a target and for settlement news; the server
// (src/server/living.ts) evaluates them lazily from the injected clock, with
// no nightly tick (that, and snapshots, stay phase 4).
//
// Bands (Nick, 6 Dec 2026): a band forms in a region, picks a nearby hamlet
// and moves on it over real days, seen on the map and in the news as it comes,
// with a bounty on nearby boards. If nobody stops it the hamlet is raided:
// scarred, then it recovers. Some of its people really die, its buildings
// burn, its services close, the survivors hand out revenge work and leads, and
// it rebuilds over 1 to 2 weeks unless raided again. Killing the band stops it.
import { BAND_FORM_CHANCE, BAND_TILES_PER_DAY, BAND_TRAVEL_MAX_DAYS, BAND_TRAVEL_MIN_DAYS, RAID_KILL_SHARE } from './tuning.ts';

export const DAY_MS = 86_400_000;

function mix(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return h >>> 0;
}

/** Whether a band forms in region (rx, ry) on this day (UTC days). Deterministic: every look agrees. */
export function bandFormsOn(seed: number, rx: number, ry: number, day: number): boolean {
  return (mix(mix(seed, rx * 7919 + ry), day) % 10000) / 10000 < BAND_FORM_CHANCE;
}

/** When in that day it forms (ms after the day's start). */
export function bandFormsAt(seed: number, rx: number, ry: number, day: number): number {
  return day * DAY_MS + (mix(mix(seed ^ 0x5bd1e995, rx * 104729 + ry), day) % DAY_MS);
}

/** Real days a band takes to cover the distance to its target: at least the minimum, at most the maximum. */
export function travelMs(dist: number): number {
  const days = Math.max(BAND_TRAVEL_MIN_DAYS, Math.min(BAND_TRAVEL_MAX_DAYS, dist / BAND_TILES_PER_DAY));
  return Math.round(days * DAY_MS);
}

export interface BandPath {
  ox: number;
  oy: number;
  tx: number;
  ty: number;
  formedAt: number;
  arriveAt: number;
}

/** Where a band is at `now`: along the straight line from where it formed to its target (clamped to the ends). */
export function bandPosition(b: BandPath, now: number): [number, number] {
  const f = b.arriveAt <= b.formedAt ? 1 : Math.max(0, Math.min(1, (now - b.formedAt) / (b.arriveAt - b.formedAt)));
  return [Math.round(b.ox + (b.tx - b.ox) * f), Math.round(b.oy + (b.ty - b.oy) * f)];
}

/**
 * Who dies when a band raids a hamlet: RAID_KILL_SHARE of the living folk
 * (rounded up), at least one, and never everyone when there is more than one
 * (someone lives to tell it). `pick` is a deterministic 0..1 source.
 */
export function raidDead(livingIds: readonly number[], pick: () => number): number[] {
  if (livingIds.length === 0) return [];
  const n = Math.max(1, Math.min(livingIds.length > 1 ? livingIds.length - 1 : 1, Math.ceil(livingIds.length * RAID_KILL_SHARE)));
  const pool = [...livingIds];
  const out: number[] = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(pick() * pool.length), 1)[0]);
  return out;
}

const BAND_ADJ = ['Red', 'Black', 'Grey', 'Hollow', 'Bitter', 'Burnt', 'Weeping', 'Iron', 'Rotten', 'Gutter'];
const BAND_NOUN: Record<string, readonly string[]> = {
  wolves: ['Pack', 'Fangs', 'Howl'],
  goblins: ['Knives', 'Rabble', 'Grins'],
  bandits: ['Hand', 'Company', 'Knives'],
  raiders: ['Tusks', 'Horde', 'Axes'],
  undead: ['Host', 'Procession', 'Mourners'],
  vermin: ['Swarm', 'Tide', 'Teeth'],
};

export function bandName(species: string, h: number): string {
  const nouns = BAND_NOUN[species] ?? BAND_NOUN.bandits;
  return `the ${BAND_ADJ[h % BAND_ADJ.length]} ${nouns[Math.floor(h / 13) % nouns.length]}`;
}

// ---------------------------------------------------------------------------
// News and rumours.

export interface NewsEvent {
  ts: string;
  kind: string;
  text: string;
}

export interface NewsInput {
  seed: number;
  placeId: string;
  placeName: string;
  day: number;
  now: number;
  /** Real events near here (this region and its neighbours), newest first, already worded by the engine. */
  events: readonly NewsEvent[];
  /** A band on the way here or nearby: name, target name, and when it is due. */
  bands: ReadonlyArray<{ name: string; targetName: string; here?: boolean; arriveAt: number; distance: number; dir: string }>;
  /** Hamlets raided not long ago, and when they will be rebuilt. */
  raids: ReadonlyArray<{ placeName: string; at: number; recoversAt: number }>;
  /** Some of the people here (for gossip). */
  people: readonly string[];
  /** A place nearby nobody has found, for a rumour that points somewhere real (direction and rough distance only). */
  unfound: { kindLabel: string; dir: string; distance: number } | null;
  theme: string;
  /** Phase 4a: who holds this place and what they want, and a feud nearby (faction-aware news). */
  holder?: { name: string; aims: readonly string[] } | null;
  feud?: { a: string; b: string } | null;
}

export function agoText(fromMs: number, now: number): string {
  const h = Math.max(0, Math.floor((now - fromMs) / 3_600_000));
  if (h < 1) return 'within the hour';
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

function untilText(toMs: number, now: number): string {
  const h = Math.max(0, Math.round((toMs - now) / 3_600_000));
  if (h < 2) return 'any time now';
  if (h < 30) return `within ${h} hours`;
  return `in about ${Math.round(h / 24)} days`;
}

const WEATHER: Record<string, readonly string[]> = {
  meadow: ['Rain again, and the lower fields are standing in water.', 'A dry wind off the downs; the hay is in early.', 'Frost in the mornings now. The old folk say a hard winter.'],
  'old forest': ['The woods have gone quiet; nobody likes it.', 'Fog in the trees all morning, thick as wool.', 'A storm brought down an oak across the north track.'],
  marsh: ['The water is up a hand since last week.', 'Midges like smoke over the reeds.', 'Mist on the fen at dusk; lights out there again.'],
  highlands: ['Snow on the high passes already.', 'A gale took a roof off on the ridge farm.', 'Clear and cold; you can see three valleys from the cairn.'],
  lakeland: ['The lake is like glass, which the fishers say is a bad sign.', 'Ice at the edges of the tarn this morning.', 'Rain blowing in off the water in grey curtains.'],
};
const PRICES = ['Salt is dear this week.', 'Bread has gone up a copper.', 'Good iron is hard to come by.', 'Wool is cheap; nobody is buying.', 'A pedlar came through selling charms that do nothing.'];
const GOSSIP = [
  '{p} owes money to half the place and drinks the rest.',
  '{p} swears they saw a white stag on the old road.',
  '{p} and their neighbour have stopped speaking over a goat.',
  '{p} has been seen walking out at night, alone.',
  '{p} is asking anyone who will listen about work further out.',
];

/**
 * One line of news: `text` stays the same while the facts do (it is what the
 * fast model rewords, so hourly changes never queue another rewording), and
 * `when` is the relative time, worked out each time it is read.
 */
export interface NewsItem {
  text: string;
  when: string | null;
}

/** A news item as it is shown. */
export function newsLine(i: NewsItem, text: string = i.text): string {
  return i.when ? `${text} (${i.when})` : text;
}

/** Today's news as shown (see buildNewsItems). */
export function buildNews(n: NewsInput): string[] {
  return buildNewsItems(n).map((i) => newsLine(i));
}

/**
 * Today's news and rumours for one settlement or hamlet: the real events
 * first (bands, raids, deeds, deaths), then rules-made local colour that
 * changes daily. Deterministic from the inputs: the same day gives the same
 * news, the next day different colour.
 */
export function buildNewsItems(n: NewsInput): NewsItem[] {
  const out: NewsItem[] = [];
  for (const b of n.bands) {
    const due = `due ${untilText(b.arriveAt, n.now)}`;
    out.push(
      (b.here ?? b.targetName === n.placeName)
        ? { text: `Word is ${b.name} are coming here. People are barring doors.`, when: due }
        : { text: `${cap(b.name)} were seen about ${Math.round(b.distance / 20) * 20 || 20} tiles ${b.dir} of here, heading for ${b.targetName}.`, when: due },
    );
  }
  for (const r of n.raids) {
    out.push(r.recoversAt > n.now ? { text: `${cap(r.placeName)} was raided. They are burying their dead and rebuilding.`, when: agoText(r.at, n.now) } : { text: `${cap(r.placeName)} has been rebuilt since the raid.`, when: null });
  }
  for (const e of n.events.slice(0, 4)) out.push({ text: e.text, when: agoText(Date.parse(e.ts), n.now) });
  // Local colour, by day.
  const h = mix(mix(n.seed, n.day), strHash(n.placeId));
  if (n.holder && n.holder.aims.length) out.push({ text: `${cap(n.holder.name)} hold ${n.placeName}, and word is they mean to ${n.holder.aims[(h >>> 3) % n.holder.aims.length]}.`, when: null });
  else if (n.feud) out.push({ text: `There is bad blood between ${n.feud.a} and ${n.feud.b}. Keep out of it if you can.`, when: null });
  const weather = WEATHER[n.theme] ?? WEATHER.meadow;
  out.push({ text: weather[h % weather.length], when: null });
  if (n.people.length) out.push({ text: GOSSIP[(h >>> 5) % GOSSIP.length].replace('{p}', n.people[(h >>> 9) % n.people.length]), when: null });
  if (n.unfound) out.push({ text: `Folk talk of ${n.unfound.kindLabel} somewhere ${n.unfound.dir}, maybe ${Math.max(20, Math.round(n.unfound.distance / 20) * 20)} tiles off. Nobody has been to look.`, when: null });
  else out.push({ text: PRICES[(h >>> 13) % PRICES.length], when: null });
  return out.slice(0, 8);
}

function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
