// Phase 4a: the chronicle (spec 6.2). One store of facts: phase 3b's
// world_events, now tagged with the adventurers, places, NPCs, factions and
// arcs each fact is about, and weighted. Facts are short strings written by
// the engine only: never a player's words and never raw AI text (a player's
// typed words reached another player's DM prompt in phase 3a; this keeps that
// shut). Pure: the selection below takes `now` and the candidate facts.

export type TagKind = 'adv' | 'place' | 'npc' | 'faction' | 'arc';
export const TAG_KINDS: readonly TagKind[] = ['adv', 'place', 'npc', 'faction', 'arc'];

export interface Tag {
  kind: TagKind;
  ref: string;
}

export interface Fact {
  id: number;
  /** ms since the epoch. */
  ts: number;
  kind: string;
  weight: number;
  text: string;
  tags: Tag[];
}

/** Weights: 1 small, 2 notable, 3 weighty (kept for good). */
export const FACT_WEIGHT: Record<string, number> = {
  // Phase 3b kinds (news), now weighted.
  found: 2,
  death: 3,
  band: 2,
  raid: 3,
  boss: 3,
  band_killed: 3,
  npc_death: 3,
  // Phase 4a.
  fight_won: 1,
  fight_lost: 2,
  job_done: 1,
  job_failed: 1,
  remember: 1,
  talk: 1,
  site_find: 1,
  standing: 1,
  holding: 3,
  arc_accepted: 1,
  arc_beat: 1,
  arc_done: 3,
  arc_failed: 3,
  arc_abandoned: 2,
  arc_expired: 2,
  // Phase 4b: the nightly world tick (public: they are what the world did).
  relations: 2,
  roads: 2,
  prices: 1,
  cleared: 2,
  world: 2,
  // Phase 5c: a mystery's harm, a missing person found, a mystery's end (the world changed).
  mystery: 3,
};

export function factWeight(kind: string): number {
  return FACT_WEIGHT[kind] ?? 1;
}

/**
 * Facts about one adventurer's dealings (what an NPC thinks of them, their
 * standing, the talk outcomes they won, how their arc is going). Never in the
 * news, and never in narration sent to a whole table: like the pack and wanted
 * status, they are told only to that adventurer's own DM turns.
 */
export const PRIVATE_KINDS: ReadonlySet<string> = new Set(['remember', 'talk', 'standing', 'arc_beat', 'arc_accepted', 'job_done', 'job_failed', 'site_find']);

/** What the news may tell (phase 3b kinds and the public 4a ones). */
export const NEWS_KINDS: ReadonlySet<string> = new Set(['found', 'death', 'band', 'raid', 'boss', 'band_killed', 'npc_death', 'holding', 'arc_done', 'arc_failed', 'arc_expired', 'arc_abandoned', 'fight_lost', 'relations', 'roads', 'prices', 'cleared', 'world']);

/**
 * Pruning (closes the 3b gap "world_events never pruned"): facts of weight 3
 * are kept for good; lighter ones older than CHRONICLE_PRUNE_DAYS go.
 * Measured (scripts/measure-chronicle.ts, 7 Dec 2026, laptop; one adventurer
 * walking 8 x 1,000 tiles out from the start through the real server, seeds
 * 20261206, 7 and 42): 35 to 42 facts, 4.4 to 5.3 per 1,000 tiles walked,
 * 1.8 to 1.9 tags a fact; almost all weight 2 (places found 27 to 34, bands
 * 5 to 8), 1 or 2 of weight 1, none of weight 3 (no deaths or raids on those
 * walks); 8 to 14 contact fights, of which 0 or 1 notable enough to be a fact.
 * DM talk facts are not in that count (at most one per talk effect). So an
 * evening of about 2,000 tiles and a dozen DM turns writes roughly 10 to 25
 * facts; four players every night for 30 days is at most about 3,000 rows
 * before pruning, which keeps it there. Re-measure from the live table.
 */
export const CHRONICLE_KEEP_WEIGHT = 3;
export const CHRONICLE_PRUNE_DAYS = 30;

/** Retrieval caps for one DM call: about 12 facts or about 600 tokens, whichever comes first. */
export const FACTS_MAX = 12;
export const FACTS_TOKENS = 600;
/** A fact's pull halves every this many days. */
export const FACT_HALF_LIFE_DAYS = 7;

/** How much a match on each kind of tag counts. */
const TAG_PULL: Record<TagKind, number> = { adv: 3, arc: 3, npc: 2, place: 2, faction: 1.5 };

export interface Want {
  adv?: number | null;
  places?: readonly string[];
  npcs?: readonly number[];
  factions?: readonly string[];
  arcs?: readonly number[];
  /** Leave out PRIVATE_KINDS (narration for a whole table). */
  publicOnly?: boolean;
}

/** About four characters a token, plus a little for the line's bullet and spacing. */
export function factTokens(text: string): number {
  return Math.ceil(text.length / 4) + 2;
}

/**
 * The facts relevant to one DM call: those tagged with any wanted adventurer,
 * place, NPC, faction or arc, scored by how many and which tags match, the
 * fact's weight and its age, then the best within FACTS_MAX and FACTS_TOKENS,
 * returned oldest first.
 */
export function selectFacts(facts: readonly Fact[], want: Want, now: number, max = FACTS_MAX, tokens = FACTS_TOKENS): Fact[] {
  const keys = new Map<string, TagKind>();
  if (want.adv !== undefined && want.adv !== null) keys.set(`adv:${want.adv}`, 'adv');
  for (const p of want.places ?? []) keys.set(`place:${p}`, 'place');
  for (const n of want.npcs ?? []) keys.set(`npc:${n}`, 'npc');
  for (const f of want.factions ?? []) keys.set(`faction:${f}`, 'faction');
  for (const a of want.arcs ?? []) keys.set(`arc:${a}`, 'arc');
  const scored: Array<{ f: Fact; score: number }> = [];
  const seen = new Set<number>();
  for (const f of facts) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    // A private fact (one adventurer's standing, talk, notes, jobs, finds, arc steps) only ever reaches
    // that adventurer's own DM turns: it must be tagged with the adventurer asking, and never in public.
    if (PRIVATE_KINDS.has(f.kind) && (want.publicOnly || want.adv === undefined || want.adv === null || !f.tags.some((t) => t.kind === 'adv' && t.ref === String(want.adv)))) continue;
    let pull = 0;
    for (const t of f.tags) {
      const k = keys.get(`${t.kind}:${t.ref}`);
      if (k) pull += TAG_PULL[k];
    }
    if (pull === 0) continue;
    const ageDays = Math.max(0, now - f.ts) / 86_400_000;
    const score = pull * (1 + f.weight) * 0.5 ** (ageDays / FACT_HALF_LIFE_DAYS);
    scored.push({ f, score });
  }
  scored.sort((a, b) => b.score - a.score || b.f.ts - a.f.ts || b.f.id - a.f.id);
  const out: Fact[] = [];
  let used = 0;
  for (const { f } of scored) {
    if (out.length >= max) break;
    const t = factTokens(f.text);
    if (used + t > tokens) continue;
    used += t;
    out.push(f);
  }
  return out.sort((a, b) => a.ts - b.ts || a.id - b.id);
}

/** Whether a fact is due for pruning at `now`. */
export function prunable(f: { ts: number; weight: number }, now: number): boolean {
  return f.weight < CHRONICLE_KEEP_WEIGHT && now - f.ts > CHRONICLE_PRUNE_DAYS * 86_400_000;
}
