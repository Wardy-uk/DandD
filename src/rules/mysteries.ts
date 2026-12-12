// Phase 5c: a regional mystery's shape (spec "Mysteries (5c)", "5c decisions"
// 2, 4 to 7). Pure: the seed's JSON schema, the validator (reasons as codes,
// never prose), the engine-normalised form kept on the mysteries row, route
// conditions, and when an escalation step falls due.
//
// Every condition, harm and resolving condition comes from a FIXED engine
// list; the seed only picks from them and names ids. Prose (truths, secrets,
// clues, the hook, questions) goes into facts and threads, never into the
// normalised seed.
import { GAME_DAY_MS, PHASES, nthMidnightAfter } from './clock.ts';
import type { Phase } from './clock.ts';
import { DIFFICULTIES } from './talk.ts';
import type { Difficulty } from './talk.ts';
import { SKILLS, STATS } from './types.ts';
import type { Skill, Stat } from './types.ts';

export const COND_KINDS = ['clue', 'place_phase', 'trust', 'check', 'stage_event'] as const;
export type CondKind = (typeof COND_KINDS)[number];
export const HARM_KINDS = ['npc_missing', 'ward_fails', 'place_shuts', 'danger_near'] as const;
export type HarmKind = (typeof HARM_KINDS)[number];
export const RESOLVE_KINDS = ['check_at', 'defeat_at', 'npc_returned'] as const;
export type ResolveKind = (typeof RESOLVE_KINDS)[number];
export const FACT_KINDS = ['truth', 'secret', 'clue', 'link'] as const;
/** Where people live: a mystery centres on one, and no foe is put in one (a hamlet counts, as it does for arcs). */
export const SETTLED_KINDS: ReadonlySet<string> = new Set(['settlement', 'hamlet']);
export type SeedFactKind = (typeof FACT_KINDS)[number];

/** Sanity bounds (generation guidance is in the prompt; these only stop a runaway seed). */
export const MAX_STAGE = 8;
export const MAX_NEW_PEOPLE = 8;
export const MAX_FACTS = 40;
export const MAX_THREADS = 8;
export const MAX_STEPS = 6;
export const MAX_AFTER = 30;
/** Text caps (characters), after cleanProse. */
export const CAP = { fact: 300, glimpse: 200, hook: 600, question: 160, ward: 200, name: 40, title: 30, manner: 20 } as const;

// ---------------------------------------------------------------------------
// The schema for the seed call (structured output). No unions and no optional
// properties: "none" is an empty string or 0, so the schema stays far inside
// the API's limits (src/ai/prompts-schema.test.ts pins them).

const str = { type: 'string' } as const;
const int = { type: 'integer' } as const;
const strs = { type: 'array', items: str } as const;
const obj = (props: Record<string, unknown>): Record<string, unknown> => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });
const statE = { type: 'string', enum: ['', ...STATS] } as const;
const skillE = { type: 'string', enum: ['', ...SKILLS] } as const;
const diffE = { type: 'string', enum: ['', ...DIFFICULTIES] } as const;

const COND = obj({
  kind: { type: 'string', enum: [...COND_KINDS] },
  fact: str,
  place: str,
  phase: { type: 'string', enum: ['', ...PHASES] },
  npc: str,
  level: int,
  stat: statE,
  skill: skillE,
  difficulty: diffE,
  step: int,
});

export const SEED_SCHEMA = obj({
  settlement_id: str,
  new_people: { type: 'array', items: obj({ key: str, name: str, role: { type: 'string', enum: ['local', 'guard'] }, title: str, manner: str }) },
  ward: str,
  hook: obj({ about: str, text: str }),
  facts: { type: 'array', items: obj({ key: str, about: str, stage: int, kind: { type: 'string', enum: [...FACT_KINDS] }, thread: str, text: str, glimpse: str }) },
  threads: { type: 'array', items: obj({ key: str, question: str, opens_at: int, answer: str, people: strs, places: strs }) },
  stages: { type: 'array', items: obj({ stage: int, routes: { type: 'array', items: obj({ conditions: { type: 'array', items: COND } }) } }) },
  escalation: {
    type: 'array',
    items: obj({ after: { type: 'string', enum: ['midnights', 'game_days'] }, n: int, unless_stage: int, harm: { type: 'string', enum: [...HARM_KINDS] }, npc: str, place: str, species: str, reveal_stage: int }),
  },
  resolution: obj({ kind: { type: 'string', enum: [...RESOLVE_KINDS] }, place: str, npc: str, stat: statE, skill: skillE, difficulty: diffE, species: str }),
});

// ---------------------------------------------------------------------------
// What the validator checks against: engine facts about the region.

export interface SeedCands {
  /** The region's settlements and hamlets, the start town included (so choosing it gets its own code). */
  settlements: ReadonlyMap<string, { id: string; start: boolean }>;
  /** Every place of the region (id to kind). */
  places: ReadonlyMap<string, { id: string; kind: string; start: boolean }>;
  /** NPCs of the region's places: protected ones may never be harmed (the world tick's guardrails). */
  npcs: ReadonlyMap<number, { id: number; placeId: string; given: string; protected: boolean }>;
  /** Hostile species the engine can put at a place. */
  species: ReadonlySet<string>;
}

/** A reference after validation: an existing NPC, one the seed adds, a place, a thread or a fact. */
export type NpcRef = { k: 'npc'; id: number } | { k: 'new'; key: string };
export type SubjectRef = NpcRef | { k: 'place'; id: string } | { k: 'thread'; key: string };

export type Cond<N = NpcRef, F = string> =
  | { k: 'clue'; fact: F }
  | { k: 'place_phase'; placeId: string; phase: Phase }
  | { k: 'trust'; npc: N; level: number }
  | { k: 'check'; stat: Stat; skill: Skill | null; dc: Difficulty; placeId: string | null; npc: N | null }
  | { k: 'stage_event'; step: number };

export type Harm<N = NpcRef> =
  | { k: 'npc_missing'; npc: N; heldAt: string; revealStage: number }
  | { k: 'ward_fails' }
  | { k: 'place_shuts'; placeId: string }
  | { k: 'danger_near'; placeId: string; species: string };

export interface Step<N = NpcRef> {
  after: 'midnights' | 'game_days';
  n: number;
  /** Skipped for good if any adventurer is at this stage or more when it falls due. */
  unless: number | null;
  harm: Harm<N>;
}

export type Resolution<N = NpcRef> =
  | { k: 'check_at'; placeId: string; stat: Stat; skill: Skill | null; dc: Difficulty }
  | { k: 'defeat_at'; placeId: string; species: string }
  | { k: 'npc_returned'; npc: N };

/** A seed that passed the validator: cleaned text, typed refs, keys not yet ids. */
export interface ValidSeed {
  settlementId: string;
  newPeople: Array<{ key: string; name: string; role: 'local' | 'guard'; title: string; manner: string }>;
  ward: string | null;
  hook: { about: SubjectRef; text: string };
  /** `glimpse`: the natural 20's impression of a fact of stage 2 or later (never its wording); null at stage 1. */
  facts: Array<{ key: string; about: SubjectRef; stage: number; kind: SeedFactKind; thread: string | null; text: string; glimpse: string | null }>;
  threads: Array<{ key: string; question: string; opensAt: number; answer: string; people: NpcRef[]; places: string[] }>;
  /** Stage 2..final, in order: each a list of routes, each route a list of conditions (all must hold). */
  stages: Array<Array<Array<Cond>>>;
  final: number;
  steps: Step[];
  resolution: Resolution;
}

/** The engine-normalised seed kept on the mysteries row: ids only, no prose. */
export interface MysterySeed {
  final: number;
  hookFactId: number;
  wardFactId: number | null;
  /** routes[i] are the routes to stage i + 2. */
  routes: Array<Array<Array<Cond<number, number>>>>;
  steps: Array<Step<number>>;
  resolution: Resolution<number>;
  /** Which thread each fact bears on (fact id to thread id), for filing a glimpse. */
  factThreads: Record<string, number>;
  /** A natural 20's wording for a fact (fact id to text): an impression, never the fact. Not world truth, so never in facts. */
  glimpses?: Record<string, string>;
}

export type Validated = { ok: true; seed: ValidSeed } | { ok: false; why: string[] };

// Live, 12 Dec 2026: the first real seed used keys longer than 12 and was refused; the prompt now states the limit.
const KEY_RE = /^[a-z0-9_]{1,32}$/i;

/**
 * Checks a seed against the region (decision 7): the settlement exists here
 * and is not the start town; every id real; every stage after the first has
 * two or more routes and is reachable (a route's clues are findable at an
 * earlier stage); every secret owned by a stage; every thread's answer is a
 * fact at some stage; harms and conditions from the fixed lists; harms never
 * on a protected NPC; the resolving condition checkable; text cleaned and
 * capped. Reasons are codes with a structural position, never seed prose.
 */
export function validateSeed(raw: unknown, c: SeedCands, clean: (s: unknown, max: number) => string | null, validName: (s: unknown, max?: number) => boolean): Validated {
  const why: string[] = [];
  const bad = (code: string, at = ''): void => {
    const w = at ? `${code}@${at}` : code;
    if (!why.includes(w)) why.push(w);
  };
  if (!raw || typeof raw !== 'object') return { ok: false, why: ['not_an_object'] };
  const r = raw as Record<string, unknown>;
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const o = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const n = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) ? v : Number.NaN);

  // The settlement.
  const settlementId = s(r.settlement_id).replace(/^place:/, '');
  const town = c.settlements.get(settlementId);
  if (!town) bad('bad_settlement');
  else if (town.start) bad('start_town');

  // New people: local or guard only, keys and given names unique in the settlement.
  const takenGiven = new Set([...c.npcs.values()].filter((x) => x.placeId === settlementId).map((x) => x.given.toLowerCase()));
  const newPeople: ValidSeed['newPeople'] = [];
  const newKeys = new Set<string>();
  const people = arr(r.new_people);
  if (people.length > MAX_NEW_PEOPLE) bad('too_many_people');
  people.slice(0, MAX_NEW_PEOPLE).forEach((p0, i) => {
    const p = o(p0);
    const key = s(p.key);
    const name = s(p.name);
    if (!KEY_RE.test(key) || newKeys.has(key)) return bad('bad_key', `new_people${i}`);
    newKeys.add(key);
    if (p.role !== 'local' && p.role !== 'guard') bad('bad_role', `new_people${i}`);
    if (!validName(name, CAP.name)) bad('bad_name', `new_people${i}`);
    const given = name.split(' ')[0].toLowerCase();
    if (takenGiven.has(given)) bad('name_taken', `new_people${i}`);
    takenGiven.add(given);
    newPeople.push({ key, name, role: p.role === 'guard' ? 'guard' : 'local', title: clean(p.title, CAP.title) ?? 'local', manner: clean(p.manner, CAP.manner) ?? '' });
  });

  const npcRef = (v: unknown, at: string, opts: { settlementOnly?: boolean } = {}): NpcRef | null => {
    const t = s(v);
    const m = /^npc:(\d+)$/.exec(t);
    if (m) {
      const x = c.npcs.get(Number(m[1]));
      if (!x) return (bad('unknown_npc', at), null);
      if (opts.settlementOnly && x.placeId !== settlementId) return (bad('npc_not_of_settlement', at), null);
      return { k: 'npc', id: x.id };
    }
    const nm = /^new:(\S+)$/.exec(t);
    if (nm && newKeys.has(nm[1])) return { k: 'new', key: nm[1] };
    bad('unknown_npc', at);
    return null;
  };
  const placeRef = (v: unknown, at: string): string | null => {
    const t = s(v).replace(/^place:/, '');
    if (!c.places.has(t)) return (bad('unknown_place', at), null);
    return t;
  };
  const threadKeys = new Set(arr(r.threads).map((t) => s(o(t).key)).filter((k) => KEY_RE.test(k)));
  const subjectRef = (v: unknown, at: string): SubjectRef | null => {
    const t = s(v);
    if (t.startsWith('place:')) {
      const p = placeRef(t, at);
      return p ? { k: 'place', id: p } : null;
    }
    if (t.startsWith('thread:')) {
      const k = t.slice(7);
      if (!threadKeys.has(k)) return (bad('unknown_thread', at), null);
      return { k: 'thread', key: k };
    }
    // Live, 12 Dec 2026: a hook about the settlement by its bare id was likely the unknown_npc refusal; a bare place id is that place.
    if (c.places.has(t)) return { k: 'place', id: t };
    return npcRef(t, at);
  };

  // The stages: 2..final, each with two or more routes (stage 1 is the hook).
  const rawStages = arr(r.stages).map(o);
  const final = rawStages.length + 1;
  if (rawStages.length < 1) bad('no_stages');
  if (final > MAX_STAGE) bad('too_many_stages');
  rawStages.forEach((st, i) => {
    if (n(st.stage) !== i + 2) bad('stage_order', `stage${i + 2}`);
  });
  const inStage = (v: number): boolean => Number.isInteger(v) && v >= 1 && v <= final;

  // Facts: each owned by a stage; clues tied to a thread.
  const facts: ValidSeed['facts'] = [];
  const factKeys = new Map<string, { stage: number; kind: SeedFactKind }>();
  const rawFacts = arr(r.facts);
  if (rawFacts.length > MAX_FACTS) bad('too_many_facts');
  rawFacts.slice(0, MAX_FACTS).forEach((f0, i) => {
    const f = o(f0);
    const at = `fact${i}`;
    const key = s(f.key);
    if (!KEY_RE.test(key) || factKeys.has(key)) return bad('bad_key', at);
    const kind = (FACT_KINDS as readonly string[]).includes(String(f.kind)) ? (f.kind as SeedFactKind) : null;
    if (!kind) bad('bad_fact_kind', at);
    const stage = n(f.stage);
    if (!inStage(stage)) bad('orphan_secret', at);
    const about = subjectRef(f.about, at);
    const thread = s(f.thread).replace(/^thread:/, '');
    if (thread && !threadKeys.has(thread)) bad('unknown_thread', at);
    if (kind === 'clue' && !thread) bad('clue_without_thread', at);
    const text = clean(f.text, CAP.fact);
    if (!text) bad('empty_text', at);
    // A fact a natural 20 can glimpse (stage 2 or later) needs its own impression, never a restatement.
    let glimpse: string | null = null;
    if (inStage(stage) && stage >= 2) {
      glimpse = clean(f.glimpse, CAP.glimpse);
      if (!glimpse) bad('no_glimpse', at);
      else if (text && restates(glimpse, text)) bad('glimpse_restates', at);
    }
    factKeys.set(key, { stage, kind: kind ?? 'truth' });
    if (kind && about && text && inStage(stage)) facts.push({ key, about, stage, kind, thread: thread || null, text, glimpse });
  });

  // The hook: what happens when someone first arrives (stage 1).
  const h = o(r.hook);
  const hookAbout = subjectRef(s(h.about) || `place:${settlementId}`, 'hook');
  const hookText = clean(h.text, CAP.hook);
  if (!hookText) bad('empty_text', 'hook');

  const ward = s(r.ward) ? clean(r.ward, CAP.ward) : null;

  // Threads: a question, the stage that opens it, the fact that answers it.
  const threads: ValidSeed['threads'] = [];
  const rawThreads = arr(r.threads);
  if (rawThreads.length < 1) bad('no_threads');
  if (rawThreads.length > MAX_THREADS) bad('too_many_threads');
  const seenThread = new Set<string>();
  rawThreads.slice(0, MAX_THREADS).forEach((t0, i) => {
    const t = o(t0);
    const at = `thread${i}`;
    const key = s(t.key);
    if (!KEY_RE.test(key) || seenThread.has(key)) return bad('bad_key', at);
    seenThread.add(key);
    const question = clean(t.question, CAP.question);
    if (!question) bad('empty_text', at);
    const opensAt = n(t.opens_at);
    if (!inStage(opensAt)) bad('bad_stage', at);
    const answer = s(t.answer);
    if (!factKeys.has(answer)) bad('answer_missing', at);
    const ppl = arr(t.people).map((p, j) => npcRef(p, `${at}.people${j}`)).filter((p): p is NpcRef => p !== null);
    const pls = arr(t.places).map((p, j) => placeRef(p, `${at}.places${j}`)).filter((p): p is string => p !== null);
    if (question && inStage(opensAt) && factKeys.has(answer)) threads.push({ key, question, opensAt, answer, people: ppl, places: pls });
  });

  // Escalation steps from the fixed harm list, never on a protected NPC.
  const steps: Step[] = [];
  const rawSteps = arr(r.escalation);
  if (rawSteps.length > MAX_STEPS) bad('too_many_steps');
  rawSteps.slice(0, MAX_STEPS).forEach((x0, i) => {
    const x = o(x0);
    const at = `step${i}`;
    const after = x.after === 'midnights' || x.after === 'game_days' ? x.after : null;
    if (!after) bad('bad_after', at);
    const cnt = n(x.n);
    if (!(cnt >= 1 && cnt <= MAX_AFTER)) bad('bad_after', at);
    const unlessRaw = n(x.unless_stage);
    const unless = unlessRaw === 0 ? null : unlessRaw;
    if (unless !== null && !inStage(unless)) bad('bad_stage', at);
    let harm: Harm | null = null;
    switch (x.harm) {
      case 'npc_missing': {
        const npc = npcRef(x.npc, at, { settlementOnly: true });
        if (npc?.k === 'npc' && c.npcs.get(npc.id)?.protected) bad('protected_npc', at);
        const heldAt = placeRef(x.place, at);
        const reveal = n(x.reveal_stage);
        if (!inStage(reveal)) bad('bad_stage', at);
        if (npc && heldAt && inStage(reveal)) harm = { k: 'npc_missing', npc, heldAt, revealStage: reveal };
        break;
      }
      case 'ward_fails':
        if (!ward) bad('no_ward', at);
        else harm = { k: 'ward_fails' };
        break;
      case 'place_shuts': {
        const p = placeRef(x.place, at);
        if (p && c.places.get(p)?.start) bad('start_town', at);
        else if (p) harm = { k: 'place_shuts', placeId: p };
        break;
      }
      case 'danger_near': {
        const p = placeRef(x.place, at);
        if (p && SETTLED_KINDS.has(c.places.get(p)?.kind ?? '')) bad('danger_in_settlement', at);
        if (!c.species.has(s(x.species))) bad('unknown_species', at);
        if (p && !SETTLED_KINDS.has(c.places.get(p)?.kind ?? '') && c.species.has(s(x.species))) harm = { k: 'danger_near', placeId: p, species: s(x.species) };
        break;
      }
      default:
        bad('unknown_harm', at);
    }
    if (after && cnt >= 1 && cnt <= MAX_AFTER && harm) steps.push({ after, n: cnt, unless, harm });
  });

  // Routes: conditions from the fixed list; clues findable at an earlier stage.
  const stages: ValidSeed['stages'] = [];
  rawStages.forEach((st, i) => {
    const stage = i + 2;
    const routes = arr(st.routes).map(o);
    if (routes.length < 2) bad('ladder', `stage${stage}`);
    const out: Cond[][] = [];
    routes.forEach((rt, j) => {
      const at = `stage${stage}.route${j}`;
      const conds = arr(rt.conditions).map(o);
      if (!conds.length) bad('empty_route', at);
      const list: Cond[] = [];
      for (const q of conds) {
        switch (q.kind) {
          case 'clue': {
            const f = factKeys.get(s(q.fact));
            if (!f) bad('unknown_fact', at);
            else if (f.kind !== 'clue') bad('not_a_clue', at);
            else if (!(f.stage < stage)) bad('unreachable_stage', at);
            else list.push({ k: 'clue', fact: s(q.fact) });
            break;
          }
          case 'place_phase': {
            const p = placeRef(q.place, at);
            const phase = (PHASES as readonly string[]).includes(String(q.phase)) ? (q.phase as Phase) : null;
            if (!phase) bad('bad_phase', at);
            if (p && phase) list.push({ k: 'place_phase', placeId: p, phase });
            break;
          }
          case 'trust': {
            const npc = npcRef(q.npc, at);
            const level = n(q.level);
            if (!(level >= 1 && level <= 3)) bad('bad_level', at);
            if (npc && level >= 1 && level <= 3) list.push({ k: 'trust', npc, level });
            break;
          }
          case 'check': {
            const stat = (STATS as readonly string[]).includes(String(q.stat)) ? (q.stat as Stat) : null;
            const skill = s(q.skill) === '' ? null : (SKILLS as readonly string[]).includes(String(q.skill)) ? (q.skill as Skill) : undefined;
            const dc = (DIFFICULTIES as readonly string[]).includes(String(q.difficulty)) ? (q.difficulty as Difficulty) : null;
            if (!stat || skill === undefined || !dc) bad('bad_check', at);
            const placeId = s(q.place) ? placeRef(q.place, at) : null;
            const npc = s(q.npc) ? npcRef(q.npc, at) : null;
            if (!placeId && !npc) bad('check_nowhere', at);
            if (stat && skill !== undefined && dc && (placeId || npc)) list.push({ k: 'check', stat, skill, dc, placeId, npc });
            break;
          }
          case 'stage_event': {
            const step = n(q.step);
            if (!(step >= 0 && step < rawSteps.length && step < MAX_STEPS)) bad('unknown_step', at);
            else list.push({ k: 'stage_event', step });
            break;
          }
          default:
            bad('unknown_condition', at);
        }
      }
      if (list.length === conds.length && list.length) out.push(list);
    });
    stages.push(out);
  });

  // The resolving condition: from the fixed list, checkable by the engine.
  const res = o(r.resolution);
  let resolution: Resolution | null = null;
  switch (res.kind) {
    case 'check_at': {
      const p = placeRef(res.place, 'resolution');
      const stat = (STATS as readonly string[]).includes(String(res.stat)) ? (res.stat as Stat) : null;
      const skill = s(res.skill) === '' ? null : (SKILLS as readonly string[]).includes(String(res.skill)) ? (res.skill as Skill) : undefined;
      const dc = (DIFFICULTIES as readonly string[]).includes(String(res.difficulty)) ? (res.difficulty as Difficulty) : null;
      if (!stat || skill === undefined || !dc) bad('bad_check', 'resolution');
      if (p && stat && skill !== undefined && dc) resolution = { k: 'check_at', placeId: p, stat, skill, dc };
      break;
    }
    case 'defeat_at': {
      const p = placeRef(res.place, 'resolution');
      if (p && SETTLED_KINDS.has(c.places.get(p)?.kind ?? '')) bad('danger_in_settlement', 'resolution');
      if (!c.species.has(s(res.species))) bad('unknown_species', 'resolution');
      if (p && !SETTLED_KINDS.has(c.places.get(p)?.kind ?? '') && c.species.has(s(res.species))) resolution = { k: 'defeat_at', placeId: p, species: s(res.species) };
      break;
    }
    case 'npc_returned': {
      const npc = npcRef(res.npc, 'resolution');
      const missing = npc && steps.some((x) => x.harm.k === 'npc_missing' && sameNpc(x.harm.npc, npc));
      if (npc && !missing) bad('unresolvable', 'resolution');
      if (npc && missing) resolution = { k: 'npc_returned', npc };
      break;
    }
    default:
      bad('unknown_condition', 'resolution');
  }

  if (why.length || !town || !hookAbout || !hookText || !resolution) return { ok: false, why: why.length ? why : ['incomplete'] };
  return { ok: true, seed: { settlementId, newPeople, ward: ward ?? null, hook: { about: hookAbout, text: hookText }, facts, threads, stages, final, steps, resolution } };
}

/** Letters and digits only, lower case: for the glimpse check (a plain string check, not a meaning comparison). */
function bare(t: string): string {
  return t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Whether a glimpse equals its fact, or either contains the other, ignoring case, spaces and punctuation. */
export function restates(glimpse: string, fact: string): boolean {
  const g = bare(glimpse);
  const f = bare(fact);
  return g === f || g.includes(f) || f.includes(g);
}

export function sameNpc(a: NpcRef, b: NpcRef): boolean {
  return a.k === b.k && (a.k === 'npc' ? a.id === (b as { id: number }).id : a.key === (b as { key: string }).key);
}

/** The engine form: keys become ids once the people and facts are inserted. */
export function normalise(v: ValidSeed, ids: { npc: (r: NpcRef) => number; fact: (key: string) => number; thread: (key: string) => number; hookFactId: number; wardFactId: number | null }): MysterySeed {
  const cond = (q: Cond): Cond<number, number> => {
    switch (q.k) {
      case 'clue':
        return { k: 'clue', fact: ids.fact(q.fact) };
      case 'trust':
        return { k: 'trust', npc: ids.npc(q.npc), level: q.level };
      case 'check':
        return { ...q, npc: q.npc ? ids.npc(q.npc) : null };
      default:
        return q;
    }
  };
  const harm = (h: Harm): Harm<number> => (h.k === 'npc_missing' ? { ...h, npc: ids.npc(h.npc) } : h);
  const r = v.resolution;
  return {
    final: v.final,
    hookFactId: ids.hookFactId,
    wardFactId: ids.wardFactId,
    routes: v.stages.map((routes) => routes.map((route) => route.map(cond))),
    steps: v.steps.map((s) => ({ ...s, harm: harm(s.harm) })),
    resolution: r.k === 'npc_returned' ? { k: 'npc_returned', npc: ids.npc(r.npc) } : r,
    factThreads: Object.fromEntries(v.facts.flatMap((f) => {
      const t = f.thread ?? (f.about.k === 'thread' ? f.about.key : null);
      return t ? [[String(ids.fact(f.key)), ids.thread(t)]] : [];
    })),
    glimpses: Object.fromEntries(v.facts.flatMap((f) => (f.glimpse ? [[String(ids.fact(f.key)), f.glimpse]] : []))),
  };
}

// ---------------------------------------------------------------------------
// Conditions and escalation, evaluated by the engine.

/** What the engine knows about one adventurer, for route conditions. */
export interface RouteState {
  holdsClue(factId: number): boolean;
  placeId: string | null;
  phase: Phase;
  disposition(npcId: number): number;
  /** Whether a check condition (by its key) was met by a passed check. */
  met(key: string): boolean;
  stepHappened(step: number): boolean;
}

/** A check condition's key: stage, route, condition. */
export function condKey(stage: number, route: number, cond: number): string {
  return `${stage}.${route}.${cond}`;
}

export function condHolds(q: Cond<number, number>, key: string, st: RouteState): boolean {
  switch (q.k) {
    case 'clue':
      return st.holdsClue(q.fact);
    case 'place_phase':
      return st.placeId === q.placeId && st.phase === q.phase;
    case 'trust':
      return st.disposition(q.npc) >= q.level;
    case 'check':
      return st.met(key);
    case 'stage_event':
      return st.stepHappened(q.step);
  }
}

/** Whether the adventurer, at stage `from`, reaches `from + 1`: any route whose conditions all hold. */
export function nextStageReached(seed: MysterySeed, from: number, st: RouteState): boolean {
  const to = from + 1;
  if (from < 1 || to > seed.final) return false;
  return seed.routes[to - 2].some((route, ri) => route.every((q, ci) => condHolds(q, condKey(to, ri, ci), st)));
}

/** When step i falls due, in game ms, counted from first contact. */
export function stepDueAt(step: Pick<Step, 'after' | 'n'>, firstContactGame: number): number {
  return step.after === 'midnights' ? nthMidnightAfter(firstContactGame, step.n) : firstContactGame + step.n * GAME_DAY_MS;
}
