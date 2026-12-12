// Client-side world state: chunks, adventurers, places and trails, fed by
// HTTP (initial load, chunk fetches) and the WebSocket (live changes); plus
// phase 2: fights, the sheet, graves, piles, dungeons and trades.
import { BASE, api } from '../api.ts';
import type { BattleMap } from '../../rules/battlemap.ts';
import type { FightState } from '../../rules/fight.ts';
import type { Item } from '../../rules/types.ts';
import type { TakenJob } from './town.tsx';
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
  plane: string;
  online: boolean;
  moving: boolean;
  lastSeenAt: string;
  created: boolean;
  calling: string | null;
  level: number | null;
  hp: number | null;
  maxHp: number | null;
  fightId: number | null;
  resting: boolean;
}

export interface Place {
  id: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  start: boolean;
  shrine?: boolean;
  discoveredAt: string | null;
}

export interface Region {
  rx: number;
  ry: number;
  name: string;
  theme: string;
  danger: number;
}

export type PublicFight = Omit<FightState, 'rng'>;

export interface Grave {
  id: number;
  adventurerId: number;
  plane: string;
  x: number;
  y: number;
  name: string;
  calling: string;
  level: number;
  deeds: { fightsWon: number; kills: number; discovered: number };
  killedBy: string | null;
  diedAt: string;
  items: number;
  gold: number;
}

export interface Pile {
  id: number;
  ownerId: number;
  plane: string;
  x: number;
  y: number;
  gold: number;
  items: number;
}

export interface GroundItem {
  id: number;
  name: string;
  rarity: string;
  plane: string;
  x: number;
  y: number;
}

export interface Fallen {
  id: number;
  name: string;
  calling: string | null;
  level: number | null;
  diedAt: string;
  graveId: number | null;
}

export interface Ability {
  id: string;
  name: string;
  uses: number;
  text: string;
  target: 'foe' | 'ally' | 'self' | 'tile';
  range: number | 'weapon';
}

export interface Sheet {
  id: number;
  name: string;
  created: boolean;
  plane: string;
  fightId: number | null;
  calling?: string;
  callingName?: string;
  deathMode?: 'normal' | 'hardcore';
  level?: number;
  xp?: number;
  xpForLevel?: number;
  xpForNext?: number | null;
  hp?: number;
  baseStats?: Record<string, number>;
  scars?: string[];
  skillsChosen?: string[];
  talents?: Array<{ id: string; name: string; text: string; level: number | null }>;
  derived?: {
    stats: Record<string, number>;
    maxHp: number;
    guard: { total: number; base: number; agility: number; armour: number; shield: number; talents: number; items: number; inForest: number };
    speed: number;
    initiative: number;
    soak: number;
    heal: number;
    save: number;
    dc: number;
    aura: number;
    intercept: boolean;
    pool: { max: number; left: number };
    skills: string[];
    attack: { name: string; cat: string; range: number; hit: number; dice: Array<{ n: number; d: number }>; damage: number; critMin: number };
  };
  items?: Item[];
  gold?: number;
  goldUnbanked?: number;
  deeds?: { fightsWon: number; kills: number; discovered: number };
  pending?: { level: number; stat: boolean; choices: Array<{ id: string; name: string; text: string }> } | null;
  rest?: { mode: string; passed: boolean; check: { rolls: number[]; total: number; dc: number } | null; startedAt: string; endsAt: string; ms: number; elapsed: number; startHp: number; missing: number } | null;
  /** Where you stand: a settlement or hamlet (3b: with its centre, grounds radius and the services it offers). */
  settlement?: { id: string; name: string; kind?: string; x?: number; y?: number; r?: number; services?: string[] } | null;
  safePlace?: string | null;
  abilities?: Ability[];
  jobs?: TakenJob[];
  /** Phase 4a: standing with every faction met, and who holds the place you stand in. */
  standing?: StandingView[];
  heldBy?: { id: string; name: string; kind: string; placeName: string | null; value: number; tier: string } | null;
}

/** Phase 4a: an adventurer's standing with one faction. */
export interface StandingView {
  factionId: string;
  name: string;
  kind: string;
  label: string;
  value: number;
  tier: string;
}

/** Phase 4a: a faction as any client sees it (holdings and seat only where the place has been found). */
export interface FactionView {
  id: string;
  name: string;
  kind: string;
  label: string;
  rx: number;
  ry: number;
  seat: string | null;
  holdings: string[];
}

/** Phase 4a: an arc as this adventurer sees it. */
/** Phase 4b: "while you were away" (engine lines told from where you stand; the DM's telling when there is one). */
export interface RecapView {
  id: number;
  since: string;
  lines: string[];
  narration: string | null;
  source: 'template' | 'pending' | 'dm';
}

export interface ArcView {
  id: number;
  status: string;
  relation: 'offer' | 'invite' | 'member' | 'past';
  kind: string;
  origin: 'lead' | 'deed';
  goal: string;
  pitch: string;
  deadline: string | null;
  offerExpires: string | null;
  planning: boolean;
  owner: string;
  members: string[];
  step: number;
  steps: number;
  beat: { kind: string; text: string; clue: string; options: Array<{ id: string; label: string }> | null; gold: number | null; npcId: number | null; npcName: string | null } | null;
  done: string[];
  outcome: string | null;
  resolvedAt: string | null;
  /** Phase 5a: put off with Not now (still offered), and when. */
  parked: boolean;
  parkedAt: string | null;
  /** Where the offer or the current step points: a found place has x and y; an unfound one only words. */
  target: { name: string; x: number | null; y: number | null; where: string } | null;
}

/** Phase 5a: one line of "What now?" (ideas from the engine, never a menu). */
export interface WhatNowItem {
  key: string;
  kind: 'carry' | 'arc' | 'offer' | 'job' | 'site' | 'foes' | 'gather';
  headline: string;
  detail: string;
  bearing: 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW' | null;
  tiles: number | null;
  where: string | null;
  action: 'go' | 'accept' | 'gather' | 'arcs' | null;
  arcId: number | null;
}

/** Phase 5b: one line of What you know (this adventurer's own belief, as words: never whether it is true). */
export interface KnowledgeLine {
  id: number;
  status: 'known' | 'suspected' | 'rumour' | 'claim' | 'contradicted';
  text: string;
  source: string;
  place: string | null;
  at: string;
  approx: boolean;
  contradicted: { by: string; at: string } | null;
  fresh: boolean;
}

/** Phase 5c: one open question, from this adventurer's own rows only (no stages, no gates, no truth). */
export interface ThreadView {
  id: number;
  question: string;
  origin: string | null;
  at: string;
  answered: { at: string; text: string } | null;
  found: Array<{ id: number; text: string; source: string; at: string }>;
  nowhere: Array<{ id: number; text: string; by: string; at: string }>;
  guesses: Array<{ id: number; text: string; source: string; at: string }>;
}

/** Phase 5c: the world clock's epochs and speed, sent once with the world; the client runs the clock itself. */
export interface ClockView {
  epochAt: string;
  gameMs: number;
  speed: number;
}

export interface TradeSide {
  advId: number;
  name: string | null;
  player: string | null;
  items: Item[];
  gold: number;
  accepted: boolean;
}

export interface Trade {
  id: number;
  sides: [TradeSide, TradeSide];
}

export interface DungeonInfo {
  placeId: string;
  name: string | null;
  size: number;
  danger: number;
  exit: [number, number];
  groups: Array<{ id: string; x: number; y: number; boss: boolean; count: number }>;
  chests: Array<{ id: string; x: number; y: number; boss: boolean; opened: boolean }>;
}

/** Phase 3: one line of the story panel. */
export interface StoryLine {
  id: number;
  advId: number;
  ts: string;
  kind: 'player' | 'dm' | 'npc' | 'roll' | 'system';
  speaker: string | null;
  text: string;
  placeId: string | null;
  /** Phase 5a: a card (an offer, asked again at its target, a reminder, a stopped walk), else null. */
  card?: 'offer' | 'here' | 'reminder' | 'stopped' | null;
  arcId?: number | null;
}

/** A settlement NPC as anyone can see them on the map. */
export interface Npc {
  id: number;
  placeId: string | null;
  name: string;
  role: string;
  /** What they are when the role says too little (3b): "farmer", "headman", "pilgrim". */
  title?: string | null;
  x: number;
  y: number;
}

/** Phase 3b: a roamer my adventurer can see (server-authoritative; drawn between updates). */
export interface Roamer {
  id: number;
  kind: string;
  name: string;
  label: string;
  x: number;
  y: number;
  hostile: boolean;
  temper: string;
  band: boolean;
  count: number;
}

/** Phase 3b: a happening on my route; options once I have reached it. */
export interface HappeningView {
  id: number;
  x: number;
  y: number;
  kind: string;
  title: string;
  reached: boolean;
  options: Array<{ id: string; label: string }>;
}

/** Phase 3b: a monster band people know of, and burnt hamlets. */
export interface BandView {
  id: number;
  name: string;
  label: string;
  x: number;
  y: number;
  targetId: string | null;
  targetName: string | null;
  /** Where it is heading, in words ("a hamlet to the south-east" until someone finds it). */
  toward?: string;
  arriveAt: string;
}

export interface RaidedView {
  placeId: string;
  name: string | null;
  x: number;
  y: number;
  at: string;
  recoversAt: string;
}

/** A lead my adventurer has heard: where it points is a rumour marker. */
export interface Lead {
  id: number;
  text: string;
  /** Null until someone finds the place. */
  placeId: string | null;
  placeName: string | null;
  /** r = 0: exactly here (a found place). r > 0: somewhere in this circle (a rumour). */
  area: { x: number; y: number; r: number };
  heardAt: string;
}

export const ROLE_NAMES: Record<string, string> = { smith: 'smith', healer: 'healer', shopkeeper: 'shopkeeper', board_keeper: 'board-keeper', innkeeper: 'innkeeper', local: 'local', guard: 'guard' };

/** What a tap on the map means during my fight turn. */
export interface FightUi {
  mode: 'move' | 'attack' | 'ability' | 'help' | 'stabilise' | 'item';
  ability?: string;
  target?: 'foe' | 'ally' | 'self' | 'tile';
  item?: number;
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
export const WORLD = 'world';

export class WorldStore {
  me: { id: number; username: string } | null = null;
  maxAdventurers = 3;
  chunks = new Map<string, ClientChunk>();
  /** Generated chunks of the plane being shown. */
  generated = new Set<string>();
  /** Generated overworld chunks, kept while underground. */
  worldGenerated = new Set<string>();
  plane = WORLD;
  advs = new Map<number, Adventurer>();
  anims = new Map<number, Anim>();
  places = new Map<string, Place>();
  regions: Region[] = [];
  trails = new Map<number, Array<[number, number]>>();
  fights = new Map<number, PublicFight>();
  graves: Grave[] = [];
  piles: Pile[] = [];
  ground: GroundItem[] = [];
  fallen: Fallen[] = [];
  sheet: Sheet | null = null;
  trade: Trade | null = null;
  dungeon: DungeonInfo | null = null;
  fightUi: FightUi = { mode: 'move' };
  /** The last fight's results, until dismissed. */
  fightEnd: { id: number; status: string; results: Array<{ advId: number; name: string; text: string }> } | null = null;
  /** Phase 3: the story panel for the adventurer being played. */
  story: StoryLine[] = [];
  storyMore = false;
  storyFor: number | null = null;
  dmThinking = false;
  npcs: Npc[] = [];
  leads: Lead[] = [];
  /** Phase 4a: my adventurer's arcs (offers, invitations, the ones they are on, the last few finished), and every known faction. */
  arcs: ArcView[] = [];
  arcsFor: number | null = null;
  /** Phase 5a: "What now?" for my adventurer. */
  whatNow: WhatNowItem[] = [];
  whatNowFor: number | null = null;
  /** Phase 5b: What you know for my adventurer, and how many lines are new since they last opened it. */
  knowledge: KnowledgeLine[] = [];
  /** Phase 5c: my adventurer's open questions. */
  threads: ThreadView[] = [];
  /** Phase 5c: the world clock (null until the world is loaded). */
  clock: ClockView | null = null;
  knowledgeFresh = 0;
  knowledgeFor: number | null = null;
  factions: FactionView[] = [];
  /** Phase 4b: what changed while my adventurer was away, until dismissed. */
  recap: RecapView | null = null;
  recapFor: number | null = null;
  /** Phase 3b: roamers my adventurer can see, Ranger tracks, my happening, bands and burnt hamlets. */
  roamers = new Map<number, Roamer>();
  roamerAnims = new Map<number, Anim>();
  tracks: Array<{ x: number; y: number; kind: string }> = [];
  happening: HappeningView | null = null;
  bands: BandView[] = [];
  raided: RaidedView[] = [];
  /** The NPC the next typed line is addressed to (a Talk button or a tap on them). */
  talkTo: Npc | null = null;
  /** A service the DM opened on screen, waiting for the game screen to show it. */
  openTab: string | null = null;
  myAdvId: number | null = null;
  myPath: Array<[number, number]> = [];
  connected = false;
  notice: string | null = null;
  /** The server is serving a newer client than this page: ask for a reload. */
  updateAvailable = false;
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
      fights: PublicFight[];
      graves: Grave[];
      piles: Pile[];
      ground: GroundItem[];
      fallen: Fallen[];
      npcs?: Npc[];
      living?: { bands: BandView[]; raided: RaidedView[] };
      factions?: FactionView[];
      clock?: ClockView;
    }>('GET', 'world');
    if (r.status !== 200 || !r.data) return false;
    this.me = r.data.you;
    this.maxAdventurers = r.data.maxAdventurers;
    this.advs = new Map(r.data.adventurers.map((a) => [a.id, a]));
    this.places = new Map(r.data.places.map((p) => [p.id, p]));
    this.worldGenerated = new Set(r.data.chunks.map(([cx, cy]) => chunkKey(cx, cy)));
    if (this.plane === WORLD) this.generated = new Set(this.worldGenerated);
    this.regions = r.data.regions;
    this.fights = new Map(r.data.fights.map((f) => [f.id, f]));
    this.graves = r.data.graves;
    this.piles = r.data.piles;
    this.ground = r.data.ground;
    this.fallen = r.data.fallen;
    this.npcs = r.data.npcs ?? [];
    this.bands = r.data.living?.bands ?? [];
    this.raided = r.data.living?.raided ?? [];
    this.factions = r.data.factions ?? [];
    this.clock = r.data.clock ?? null;
    // Only ever one of this player's own adventurers.
    if (this.myAdvId !== null && this.advs.get(this.myAdvId)?.playerId !== this.me?.id) this.myAdvId = null;
    const me = this.myAdventurer();
    if (me && me.plane !== this.plane) void this.setPlane(me.plane);
    this.changed();
    return true;
  }

  async loadSheet(): Promise<void> {
    if (this.myAdvId === null) {
      this.sheet = null;
      this.changed();
      return;
    }
    const id = this.myAdvId;
    const r = await api<{ sheet: Sheet; trade: Trade | null; happening?: HappeningView | null; life?: { entities: Roamer[]; tracks: Array<{ x: number; y: number; kind: string }> } }>('GET', `adventurers/${id}/sheet`);
    if (r.status === 200 && r.data && this.myAdvId === id) {
      this.sheet = r.data.sheet;
      this.trade = r.data.trade;
      this.happening = r.data.happening ?? null;
      if (r.data.life) this.setRoamers(r.data.life.entities, r.data.life.tracks, performance.now());
      this.changed();
    }
  }

  /** The latest page of my adventurer's story (or an older page with `older`). */
  async loadStory(older = false): Promise<void> {
    const id = this.myAdvId;
    if (id === null) return;
    const before = older && this.storyFor === id && this.story.length ? `&before=${this.story[0].id}` : '';
    const r = await api<{ lines: StoryLine[]; more: boolean }>('GET', `adventurers/${id}/story?limit=40${before}`);
    if (r.status !== 200 || !r.data || this.myAdvId !== id) return;
    if (older && this.storyFor === id) this.story = [...r.data.lines, ...this.story];
    else this.story = r.data.lines;
    this.storyMore = r.data.more;
    this.storyFor = id;
    this.changed();
  }

  async loadLeads(): Promise<void> {
    const id = this.myAdvId;
    if (id === null) return;
    const r = await api<{ leads: Lead[] }>('GET', `adventurers/${id}/leads`);
    if (r.status === 200 && r.data && this.myAdvId === id) {
      this.leads = r.data.leads;
      this.changed();
    }
  }

  /** Phase 4a: my adventurer's arcs. */
  async loadArcs(): Promise<void> {
    const id = this.myAdvId;
    if (id === null) return;
    const r = await api<{ arcs: ArcView[] }>('GET', `adventurers/${id}/arcs`);
    if (r.status === 200 && r.data && this.myAdvId === id) {
      this.arcs = r.data.arcs;
      this.arcsFor = id;
      this.changed();
    }
  }

  /** Phase 5a: my adventurer's "What now?" (pushed live after this). */
  async loadWhatNow(): Promise<void> {
    const id = this.myAdvId;
    if (id === null) return;
    this.whatNowFor = id;
    const r = await api<{ items: WhatNowItem[] }>('GET', `adventurers/${id}/whatnow`);
    if (r.status === 200 && r.data && this.myAdvId === id) {
      this.whatNow = r.data.items;
      this.changed();
    }
  }

  /** Phase 5b: my adventurer's What you know (refetched on every 'knowledge' nudge). */
  async loadKnowledge(): Promise<void> {
    const id = this.myAdvId;
    if (id === null) return;
    this.knowledgeFor = id;
    const r = await api<{ lines: KnowledgeLine[]; threads?: ThreadView[]; fresh: number }>('GET', `adventurers/${id}/knowledge`);
    if (r.status === 200 && r.data && this.myAdvId === id) {
      this.knowledge = r.data.lines;
      this.threads = r.data.threads ?? [];
      this.knowledgeFresh = r.data.fresh;
      this.changed();
    }
  }

  /** Phase 5b: the panel was opened: clears the badge. */
  async markKnowledgeSeen(): Promise<void> {
    const id = this.myAdvId;
    if (id === null) return;
    this.knowledgeFresh = 0;
    this.changed();
    await api('POST', `adventurers/${id}/knowledge/seen`, {});
  }

  /** Phase 4b: my adventurer's recap, if one is waiting. */
  async loadRecap(): Promise<void> {
    const id = this.myAdvId;
    if (id === null) return;
    this.recapFor = id;
    const r = await api<{ recap: RecapView | null }>('GET', `adventurers/${id}/recap`);
    if (r.status === 200 && r.data && this.myAdvId === id) {
      this.recap = r.data.recap;
      this.changed();
    }
  }

  /** Seen: it goes for good (on every device). */
  async dismissRecap(): Promise<void> {
    const id = this.myAdvId;
    const recap = this.recap;
    if (id === null || !recap) return;
    this.recap = null;
    this.changed();
    await api('POST', `adventurers/${id}/recap/${recap.id}/dismiss`);
  }

  /** The faction holding a found place (from the world's faction list), if any. */
  holderOf(placeId: string): FactionView | null {
    return this.factions.find((f) => f.holdings.includes(placeId)) ?? null;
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

  /** The fight my adventurer is in, if any. */
  myFight(): PublicFight | null {
    const me = this.myAdventurer();
    if (!me || me.fightId === null) return null;
    return this.fights.get(me.fightId) ?? null;
  }

  // ---------------------------------------------------------------------------
  // Planes.

  /** Switches the map between the overworld and a dungeon interior. */
  async setPlane(plane: string): Promise<void> {
    this.plane = plane;
    this.chunks.clear();
    this.wanted = [];
    this.fightUi = { mode: 'move' };
    if (plane === WORLD) {
      this.dungeon = null;
      this.generated = new Set(this.worldGenerated);
      this.changed();
      return;
    }
    this.generated = new Set();
    await this.loadDungeon();
  }

  private dungeonTimer: number | null = null;

  /** Exploring underground can reveal groups and chests: refresh at most twice a second. */
  private scheduleDungeon(): void {
    if (this.dungeonTimer !== null) return;
    this.dungeonTimer = window.setTimeout(() => {
      this.dungeonTimer = null;
      void this.loadDungeon();
    }, 500);
  }

  async loadDungeon(): Promise<void> {
    if (!this.plane.startsWith('d:')) return;
    const placeId = this.plane.slice(2);
    const r = await api<DungeonInfo & { chunks: Array<{ cx: number; cy: number; terrain: string; feature: string; height: string; explored: string }> }>('GET', `dungeon/${placeId}`);
    if (r.status !== 200 || !r.data || this.plane !== `d:${placeId}`) return;
    const { chunks, ...info } = r.data;
    this.dungeon = info;
    this.generated = new Set(chunks.map((c) => chunkKey(c.cx, c.cy)));
    for (const c of chunks) {
      this.chunks.set(chunkKey(c.cx, c.cy), { cx: c.cx, cy: c.cy, terrain: decode(c.terrain), feature: decode(c.feature), height: decode(c.height), explored: decode(c.explored), seen: null });
    }
    this.changed();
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

  heightAt = (x: number, y: number): number => {
    const c = this.chunkAt(x, y);
    return c ? c.height[localOf(y) * CHUNK + localOf(x)] : 4;
  };

  battleMap(): BattleMap {
    return { terrainAt: this.terrainAt, heightAt: this.heightAt };
  }

  /** Queue fetches for generated chunks we do not hold yet (nearest first, as given). */
  want(keys: string[]): void {
    if (this.plane !== WORLD) return;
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
    if (r.status !== 200 || !r.data || this.plane !== WORLD) return;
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
    if (this.plane !== WORLD) return;
    const keys = [...this.chunks.keys()];
    this.chunks.clear();
    this.want(keys);
  }

  // ---------------------------------------------------------------------------
  // Live messages.

  handle(msg: Record<string, any>, now: number): void {
    switch (msg.t) {
      case 'hello': {
        // This page's own bundle, e.g. "index-DJaHGd2a.js" (Vite names the entry by content hash).
        const mine = new URL(import.meta.url).pathname.split('/').pop() ?? '';
        const served = typeof msg.build === 'string' ? msg.build : '';
        this.updateAvailable = served !== '' && /^index-.*\.js$/.test(mine) && mine !== served;
        this.changed();
        break;
      }
      case 'chunk':
        this.worldGenerated.add(chunkKey(msg.cx, msg.cy));
        if (this.plane === WORLD) this.generated.add(chunkKey(msg.cx, msg.cy));
        this.changed();
        break;
      case 'explored': {
        if ((msg.plane ?? WORLD) !== this.plane) break;
        const c = this.chunks.get(chunkKey(msg.cx, msg.cy));
        if (c) {
          const bits = decode(msg.bits);
          c.explored = bits;
          // What the world explored around my adventurer, I have seen too.
          if (c.seen && this.myAdvId !== null) {
            const me = this.advs.get(this.myAdvId);
            if (me && Math.abs(chunkOf(me.x) - msg.cx) <= 1 && Math.abs(chunkOf(me.y) - msg.cy) <= 1) markSeenAround(c, me.x, me.y);
          }
          if (this.plane !== WORLD) this.scheduleDungeon();
          this.changed();
        }
        break;
      }
      case 'pos': {
        const a = this.advs.get(msg.id);
        if (!a) break;
        const plane = msg.plane ?? WORLD;
        if (plane === a.plane) {
          const cur = this.displayPos(a.id, now);
          const dist = Math.max(Math.abs(msg.x - cur[0]), Math.abs(msg.y - cur[1]));
          const stepMs = 1000 / (msg.speed || 4);
          this.anims.set(a.id, { fx: cur[0], fy: cur[1], tx: msg.x, ty: msg.y, start: now, dur: Math.min(1200, Math.max(stepMs, dist * stepMs)) });
        }
        a.x = msg.x;
        a.y = msg.y;
        a.plane = plane;
        a.moving = msg.moving;
        if (a.id === this.myAdvId) {
          const i = this.myPath.findIndex(([x, y]) => x === msg.x && y === msg.y);
          if (i >= 0) this.myPath = this.myPath.slice(i + 1);
          if (!msg.moving) this.myPath = [];
          if (plane === WORLD) {
            const t = this.trails.get(a.id) ?? [];
            const last = t[t.length - 1];
            if (!last || Math.max(Math.abs(last[0] - a.x), Math.abs(last[1] - a.y)) >= 6 || !msg.moving) t.push([a.x, a.y]);
            this.trails.set(a.id, t);
          }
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
      case 'adventurer': {
        const prev = this.advs.get(msg.adventurer.id);
        const next = msg.adventurer as Adventurer;
        if (prev && prev.plane === next.plane && (prev.x !== next.x || prev.y !== next.y)) {
          const cur = this.displayPos(prev.id, now);
          this.anims.set(prev.id, { fx: cur[0], fy: cur[1], tx: next.x, ty: next.y, start: now, dur: 350 });
        }
        this.advs.set(next.id, next);
        if (next.id === this.myAdvId && next.plane !== this.plane) void this.setPlane(next.plane);
        if (next.id === this.myAdvId && next.fightId === null) this.fightUi = { mode: 'move' };
        this.changed();
        break;
      }
      case 'gone':
        this.advs.delete(msg.id);
        if (msg.id === this.myAdvId) {
          this.myAdvId = null;
          this.sheet = null;
        }
        this.changed();
        break;
      case 'place':
        this.places.set(msg.place.id, msg.place);
        this.notice = `Discovered: ${msg.place.name}`;
        this.changed();
        break;
      case 'fight': {
        const f = msg.fight as PublicFight;
        this.fights.set(f.id, f);
        const mineNow = this.myFight();
        if (mineNow && mineNow.id === f.id && f.turn?.id !== `h${this.myAdvId}`) this.fightUi = { mode: 'move' };
        this.changed();
        break;
      }
      case 'fightEnd': {
        const ended = this.fights.get(msg.id);
        this.fights.delete(msg.id);
        const mineEnded = ended?.combatants.some((c) => c.side === 'hero' && c.advId === this.myAdvId) || msg.results.some((r: { advId: number }) => r.advId === this.myAdvId);
        if (mineEnded) {
          this.fightEnd = { id: msg.id, status: msg.status, results: msg.results };
          this.fightUi = { mode: 'move' };
          void this.load();
        }
        this.changed();
        break;
      }
      case 'sheet':
        if (msg.sheet && msg.sheet.id === this.myAdvId) {
          this.sheet = msg.sheet;
          this.changed();
        }
        break;
      case 'graves':
        this.graves = msg.graves;
        this.changed();
        break;
      case 'piles':
        this.piles = msg.piles;
        this.changed();
        break;
      case 'ground':
        this.ground = msg.ground;
        this.changed();
        break;
      case 'trade':
        this.trade = msg.trade;
        this.changed();
        break;
      case 'tradeEnd':
        if (this.trade && this.trade.id === msg.id) this.trade = null;
        this.notice = msg.reason;
        this.changed();
        break;
      case 'dungeon':
        if (this.plane === `d:${msg.placeId}`) void this.loadDungeon();
        break;
      case 'notice':
        this.notice = msg.text;
        this.changed();
        break;
      case 'story':
        if (msg.line && msg.line.advId === this.myAdvId && this.storyFor === this.myAdvId && !this.story.some((l) => l.id === msg.line.id)) {
          this.story = [...this.story, msg.line].slice(-200);
          this.changed();
        }
        break;
      case 'dmThinking':
        if (msg.advId === this.myAdvId) {
          this.dmThinking = !!msg.on;
          this.changed();
        }
        break;
      case 'npcs':
        this.npcs = [...this.npcs.filter((n) => n.placeId !== msg.placeId), ...(msg.npcs as Npc[])];
        if (this.talkTo && !this.npcs.some((n) => n.id === this.talkTo?.id)) this.talkTo = null;
        this.changed();
        break;
      case 'leads':
        if (msg.advId === this.myAdvId) {
          this.leads = msg.leads;
          this.changed();
        }
        break;
      // Phase 4a: my adventurer's arcs changed (an offer, a step done, a deadline passed).
      case 'arcs':
        if (msg.advId === this.myAdvId) {
          this.arcs = msg.arcs ?? [];
          this.arcsFor = msg.advId;
          this.changed();
        }
        break;
      // Phase 5a: "What now?" changed (a move, an offer, a stop, a step done).
      case 'whatnow':
        if (msg.advId === this.myAdvId) {
          this.whatNow = msg.items ?? [];
          this.whatNowFor = msg.advId;
          this.changed();
        }
        break;
      // Phase 5b: my adventurer's What you know changed: the badge count now, the lines refetched.
      case 'knowledge':
        if (msg.advId === this.myAdvId) {
          this.knowledgeFresh = Number(msg.fresh) || 0;
          void this.loadKnowledge();
        }
        break;
      // Phase 4b: a recap for my adventurer (made on return, or the DM's telling arriving).
      case 'recap':
        if (msg.advId === this.myAdvId) {
          this.recap = msg.recap ?? null;
          this.recapFor = msg.advId;
          this.changed();
        }
        break;
      case 'openService':
        if (msg.advId === this.myAdvId) {
          this.openTab = msg.service;
          this.changed();
        }
        break;
      case 'region':
        if (msg.advId === this.myAdvId) {
          this.notice = `Entering ${msg.name}`;
          this.changed();
        }
        break;
      case 'renamed':
        void this.load().then(() => this.loadLeads());
        break;
      // Phase 3b.
      case 'life':
        if (msg.advId === this.myAdvId) {
          this.setRoamers(msg.entities ?? [], msg.tracks ?? [], now);
          this.changed();
        }
        break;
      case 'happening':
        if (msg.advId === this.myAdvId) {
          const before = this.happening;
          this.happening = msg.happening ?? null;
          if (this.happening && !before) this.notice = `Ahead: ${this.happening.title}.`;
          this.changed();
        }
        break;
      case 'living':
        this.bands = msg.bands ?? [];
        this.raided = msg.raided ?? [];
        this.changed();
        break;
      case 'hailed':
        if (msg.advId === this.myAdvId && msg.npc) {
          this.talkTo = { id: msg.npc.id, placeId: null, name: msg.npc.name, role: msg.npc.role, title: msg.npc.title, x: 0, y: 0 };
          this.notice = `${msg.npc.name}, ${msg.npc.title}. Type to talk.`;
          this.changed();
        }
        break;
      case 'error':
        this.notice = errorText(msg.error, msg.message);
        this.changed();
        break;
      default:
        break;
    }
  }

  /** Roamers arrive every few hundred ms: glide from where each was drawn to where it is now. */
  setRoamers(list: Roamer[], tracks: Array<{ x: number; y: number; kind: string }>, now: number): void {
    const next = new Map<number, Roamer>();
    for (const e of list) {
      const prev = this.roamers.get(e.id);
      if (prev && (prev.x !== e.x || prev.y !== e.y)) {
        const [fx, fy] = this.roamerPos(e.id, now);
        this.roamerAnims.set(e.id, { fx, fy, tx: e.x, ty: e.y, start: now, dur: 380 });
      }
      next.set(e.id, e);
    }
    for (const id of this.roamerAnims.keys()) if (!next.has(id)) this.roamerAnims.delete(id);
    this.roamers = next;
    this.tracks = tracks;
  }

  roamerPos(id: number, now: number): [number, number] {
    const e = this.roamers.get(id);
    if (!e) return [0, 0];
    const anim = this.roamerAnims.get(id);
    if (!anim) return [e.x, e.y];
    const t = Math.min(1, (now - anim.start) / anim.dur);
    if (t >= 1) {
      this.roamerAnims.delete(id);
      return [anim.tx, anim.ty];
    }
    return [anim.fx + (anim.tx - anim.fx) * t, anim.fy + (anim.ty - anim.fy) * t];
  }

  /** The roamer standing on (or right next to) a tile, nearest first. */
  roamerAt(x: number, y: number): Roamer | null {
    let best: Roamer | null = null;
    let bestD = 2;
    for (const e of this.roamers.values()) {
      const d = Math.max(Math.abs(e.x - x), Math.abs(e.y - y));
      if (d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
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
    return this.anims.size > 0 || this.roamerAnims.size > 0;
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

const ERRORS: Record<string, string> = {
  blocked: "You can't stand there.",
  not_generated: 'That land has not been made yet. Walk closer.',
  unreachable: 'No way there from here (yet).',
  unknown_place: 'Nobody has found that place yet.',
  too_fast: 'Slow down a little.',
  in_fight: 'Not while you are in a fight.',
  not_your_turn: 'Wait for your turn.',
  out_of_reach: 'Too far to move this turn.',
  no_movement_left: 'No movement left this turn.',
  already_acted: 'You have used your action this turn.',
  not_adjacent: 'You need to be next to them.',
  out_of_range: 'Out of range, or you cannot see them.',
  invalid_target: 'Not a valid target.',
  no_uses_left: 'No uses of that left this fight.',
  no_kit: 'You need a healer’s kit.',
  needs_melee_weapon: 'That needs a melee weapon.',
  needs_ranged_weapon: 'That needs a bow or sling.',
  no_target: 'Nothing there to hit.',
  already_full: 'Already at full health.',
  cannot_pray: 'Only Mystics and Paladins pray.',
  already_resting: 'Already resting.',
  create_first: 'Finish creating your adventurer first.',
  no_entrance: 'Stand at a dungeon entrance to go in.',
  not_at_exit: 'Walk back to the way out first.',
  too_far: 'Too far away.',
  not_yours: 'That is not yours to take.',
  nothing_there: 'Nothing there.',
  partner_offline: 'They are not online.',
  already_trading: 'Already in a trade.',
  not_enough_gold: 'Not enough gold.',
  equipped: 'Take it off first.',
  in_trade: 'That is on offer in a trade.',
  offer_changed: 'The trade fell through: an offer no longer holds.',
  outside_fight: 'That is outside the fight.',
  rooted: 'You cannot move this turn.',
  fight_over: 'The fight is over.',
  wanted: 'You are wanted here. Nobody will deal with you.',
  service_shut: 'That counter is shut.',
  busy: 'The DM is still answering.',
  no_service: 'Nobody here offers that.',
  gone: 'They have gone on their way.',
  not_talkative: 'They will not talk.',
  no_such_happening: 'That has passed.',
  invalid_option: 'That is not one of the choices.',
};

export function errorText(code: string, message?: string): string {
  if (message) return message;
  return ERRORS[code] ?? 'That did not work.';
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
