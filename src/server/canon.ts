// Phase 5b: the canon tools (record_fact, note_knowledge), run by the DM's
// exec. The AI proposes; the engine checks the subject, cleans the words,
// keeps facts append-only and checks any asserted STRUCTURED field against
// its own tables (npcs.alive, npcs.place_id, npc_relations.disposition, a
// place's shut state, who holds a place). A mismatch is refused with the
// conflict spelt out and logged (refs only). Narrative text is never compared
// by meaning (decision 7). Beliefs are never checked for truth: any status
// can be wrong, and a belief's link to the world is only what it was given.
import { cleanProse } from '../ai/validate.ts';
import { regionOfTile } from '../world/tiles.ts';
import { placeOfPlane } from './dungeons.ts';
import type { Adv, Game } from './game.ts';
import { STATUSES, SUBJECT_KINDS } from './knowledge.ts';
import type { Fact, SourceKind, Status, Subject, SubjectKind } from './knowledge.ts';

/** Canon tool calls that write something, per turn. */
export const MAX_CANON_CALLS = 6;
/** Refusals in one turn that switch the canon tools off for the rest of it. */
export const CANON_REFUSALS_OFF = 2;
export const CANON_OFF_NOTE = 'The canon tools are off for the rest of this turn: narrate only from the scene as given.';
export const CANON_TOOLS: readonly string[] = ['record_fact', 'note_knowledge'];

/** The part of a DM turn the canon tools read and write. */
export interface CanonTurn {
  speaker: Adv;
  members: Adv[];
  placeId: string | null;
  refusals: number;
  canonCalls: number;
  canonOff: boolean;
  /** What landed in each adventurer's What you know this turn, for ONE consolidated story line. */
  noted: Map<number, string[]>;
}

type Result = { ok: boolean; text: string };

const NPC_FIELDS = ['alive', 'place', 'attitude'] as const;
const PLACE_FIELDS = ['state', 'owner'] as const;

function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

/** DM words for the record: cleaned like other prose, one line, capped. */
function clean(v: unknown, max: number): string | null {
  const t = cleanProse(v, max);
  return t ? t.replace(/\s*\n+\s*/g, ' ') : null;
}

function short(t: string): string {
  const s = t.replace(/[.!?]+$/, '');
  return s.length > 80 ? `${s.slice(0, 77).trimEnd()}...` : s;
}

function day(iso: string | null): string {
  if (!iso) return 'some time ago';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });
}

function note(st: CanonTurn, advId: number, what: string): void {
  const list = st.noted.get(advId) ?? [];
  list.push(short(what));
  st.noted.set(advId, list);
}

/** Off after two refusals, and a bounded number of writes a turn. */
function gate(st: CanonTurn): Result | null {
  if (st.canonOff) return { ok: false, text: CANON_OFF_NOTE };
  if (st.canonCalls >= MAX_CANON_CALLS) return { ok: false, text: 'Enough recorded for one moment.' };
  return null;
}

function refuse(g: Game, st: CanonTurn, tool: string, subject: Subject | null, field: string | null, factId: number | null, text: string): Result {
  g.knowledge.refused(st.speaker.id, tool, subject, field, factId);
  st.refusals++;
  if (st.refusals >= CANON_REFUSALS_OFF) st.canonOff = true;
  return { ok: false, text };
}

/** A subject the DM may record about: someone of this place (the dead too) or beside the adventurer, this place or a found one, a faction of this region, one of this adventurer's arcs. */
function subjectOf(g: Game, st: CanonTurn, raw: unknown): { subject: Subject; name: string } | string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const kind = r.kind;
  const ref = typeof r.id === 'number' ? String(r.id) : typeof r.id === 'string' ? r.id.trim() : '';
  if (typeof kind !== 'string' || !(SUBJECT_KINDS as readonly string[]).includes(kind) || !ref) return 'The subject needs a kind (npc, place, faction, arc or thread) and an id from the scene.';
  const subject = { kind: kind as SubjectKind, ref };
  const a = st.speaker;
  if (kind === 'npc') {
    const n = /^\d+$/.test(ref) ? g.npcs.get(Number(ref)) : null;
    if (!n) return `No person with id ${ref}.`;
    const here = (n.placeId !== null && n.placeId === st.placeId) || g.dm.presentNpc(st, n.id) !== null;
    return here ? { subject, name: `${n.name} (npc ${n.id})` } : `${n.name} (npc ${n.id}) is not in this scene.`;
  }
  if (kind === 'place') {
    const p = g.placeInfo(ref);
    if (!p) return `No place with id ${ref}.`;
    const here = ref === st.placeId || ref === placeOfPlane(a.plane);
    return here || p.discovered ? { subject, name: `${p.name} (place ${p.id})` } : `Place ${ref} is not one anyone here knows.`;
  }
  if (kind === 'faction') {
    const f = g.factions.get(ref);
    const here = f && placeOfPlane(a.plane) === null && g.factions.inRegion(regionOfTile(a.x), regionOfTile(a.y)).some((x) => x.id === f.id);
    return f && here ? { subject, name: `${f.name} (faction ${f.id})` } : `Faction ${ref} is not of this region.`;
  }
  if (kind === 'thread') {
    // Phase 5c: one of this adventurer's open questions, by its t id.
    const t = threadId(ref);
    return t !== null && g.mysteries.hasThread(a.id, t) ? { subject: { kind: 'thread', ref: String(t) }, name: `thread t${t}` } : `Thread ${ref} is not one of this adventurer's open questions.`;
  }
  const id = /^\d+$/.test(ref) ? Number(ref) : null;
  return id !== null && g.arcs.idsFor(a.id).includes(id) ? { subject, name: `arc ${id}` } : `Arc ${ref} is not one of this adventurer's.`;
}

/** A thread id as the scene shows it ("t12") or as a number. */
function threadId(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  const m = typeof v === 'string' ? /^t?(\d+)$/i.exec(v.trim()) : null;
  return m ? Number(m[1]) : null;
}

/** An asserted structured field against the engine's own state: null when it holds, else why not (refused: a real clash; else a malformed assert). */
function checkAssert(g: Game, st: CanonTurn, s: Subject, raw: unknown): { refused: boolean; field: string | null; text: string; factId: number | null } | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const field = typeof r.field === 'string' ? r.field : '';
  const value = typeof r.value === 'string' ? r.value.trim().toLowerCase() : '';
  const bad = (text: string): { refused: false; field: string | null; text: string; factId: null } => ({ refused: false, field: field || null, text, factId: null });
  if (!value) return bad('asserts needs a field and a value.');
  if (s.kind === 'npc') {
    if (!(NPC_FIELDS as readonly string[]).includes(field)) return bad('For a person, asserts checks alive, place or attitude.');
    const n = g.npcs.get(Number(s.ref));
    if (!n) return bad(`No person with id ${s.ref}.`);
    const who = `${n.name} (npc ${n.id})`;
    if (field === 'alive') {
      if (value !== 'alive' && value !== 'dead') return bad('alive is alive or dead.');
      if ((value === 'alive') === n.alive) return null;
      if (!n.alive) {
        const death = g.knowledge.current([s], false).filter((f) => f.source === 'engine').at(-1) ?? null;
        return { refused: true, field, text: `refused: ${who} is dead since ${day(n.diedAt)}${death ? ` (fact ${death.id})` : ''}. The dead stay dead.`, factId: death?.id ?? null };
      }
      return { refused: true, field, text: `refused: ${who} is alive. A death comes only from a fight.`, factId: null };
    }
    if (field === 'place') {
      const at = n.placeId ?? 'road';
      if (value === at.toLowerCase()) return null;
      return { refused: true, field, text: `refused: ${who} belongs ${n.placeId ? `at ${g.living.placeWords(n.placeId, st.speaker)}` : 'on the road'}.`, factId: null };
    }
    if (value !== 'friendly' && value !== 'neutral' && value !== 'hostile') return bad('attitude is friendly, neutral or hostile.');
    const d = g.npcs.relation(n.id, st.speaker.id).disposition;
    const actual = d > 0 ? 'friendly' : d < 0 ? 'hostile' : 'neutral';
    if (value === actual) return null;
    return { refused: true, field, text: `refused: ${who} is ${actual} towards ${st.speaker.name} (feeling ${d}). Feelings move only through remember.`, factId: null };
  }
  if (s.kind === 'place') {
    if (!(PLACE_FIELDS as readonly string[]).includes(field)) return bad('For a place, asserts checks state or owner.');
    const p = g.placeInfo(s.ref);
    if (!p) return bad(`No place with id ${s.ref}.`);
    const where = `${p.name} (place ${p.id})`;
    if (field === 'state') {
      if (value !== 'open' && value !== 'burnt' && value !== 'shut') return bad('state is open or burnt.');
      const shut = g.living.shutReason(p.id) !== null;
      if ((value !== 'open') === shut) return null;
      return { refused: true, field, text: `refused: ${where} is ${shut ? 'burnt and shut' : 'standing and open'}.`, factId: null };
    }
    const owner = g.factions.ownerOf(p.id);
    if (value === (owner?.id ?? 'none').toLowerCase()) return null;
    return { refused: true, field, text: `refused: ${where} is held by ${owner ? `${owner.name} (faction ${owner.id})` : 'nobody'}.`, factId: null };
  }
  return bad('asserts checks only a person or a place.');
}

/** record_fact: world truth the DM has just established. */
export function recordFact(g: Game, st: CanonTurn, i: Record<string, unknown>): Result {
  const off = gate(st);
  if (off) return off;
  const subj = subjectOf(g, st, i.subject);
  if (typeof subj === 'string') return { ok: false, text: subj };
  const text = clean(i.text, 240);
  if (!text) return { ok: false, text: 'A fact needs one plain sentence.' };
  let old: Fact | null = null;
  let reason: string | null = null;
  if (i.supersedes !== null && i.supersedes !== undefined) {
    const id = int(i.supersedes);
    old = id === null ? null : g.knowledge.fact(id);
    if (!old || old.kind !== 'canon') return { ok: false, text: `There is no canon fact f${String(i.supersedes)}.` };
    if (old.subjectKind !== subj.subject.kind || old.subjectRef !== subj.subject.ref) return { ok: false, text: `f${old.id} is about something else: supersede only a fact about the same subject.` };
    const by = g.knowledge.supersededBy(old.id);
    if (by) return { ok: false, text: `f${old.id} is no longer current: f${by.id} superseded it.` };
    reason = clean(i.reason, 160);
    if (!reason) return { ok: false, text: 'Superseding needs a reason: what changed in the world (a change, never a retcon).' };
  }
  if (i.asserts !== null && i.asserts !== undefined) {
    const c = checkAssert(g, st, subj.subject, i.asserts);
    if (c) return c.refused ? refuse(g, st, 'record_fact', subj.subject, c.field, c.factId, c.text) : { ok: false, text: c.text };
  }
  st.canonCalls++;
  const hidden = i.hidden === true;
  const f = g.knowledge.addFact({ kind: 'canon', subject: subj.subject, text, source: 'dm', advId: st.speaker.id, supersedes: old?.id ?? null, reason, hidden });
  if (hidden) return { ok: true, text: `Recorded as f${f.id}, hidden: nobody here learns it.` };
  // Everyone at the table saw it. Whoever here held the old fact now sees it changed; anyone elsewhere keeps believing it.
  for (const m of st.members) {
    if (g.knowledge.holds(m.id, f.id)) continue;
    g.knowledge.learn(m.id, { status: 'known', factId: f.id, sourceKind: 'seen', placeId: st.placeId });
    note(st, m.id, text);
  }
  if (old) {
    for (const b of g.knowledge.holding(st.members.map((m) => m.id), old.id)) {
      g.knowledge.setStatus(b.id, 'contradicted', text);
      note(st, b.advId, `contradicted: ${b.text}`);
    }
  }
  return { ok: true, text: `Recorded as f${f.id}; everyone here saw it.` };
}

/** Where a new belief came from, matched to how sure it is: seen is known, a hunch is suspected, heard is a rumour, a person's words a claim (or a rumour from an NPC). */
function sourceOf(g: Game, st: CanonTurn, raw: unknown, status: Exclude<Status, 'contradicted'>): { kind: SourceKind; npcId: number | null; advId: number | null } | string {
  const plain = { known: 'seen', suspected: 'hunch', rumour: 'heard' } as const;
  const src = raw === null || raw === undefined ? (status === 'claim' ? null : plain[status]) : raw;
  if (src === null) return 'A claim needs who said it: source {npc} or {adventurer}.';
  if (typeof src === 'string') {
    if (src !== 'seen' && src !== 'hunch' && src !== 'heard') return 'Unknown source.';
    const fits = { seen: 'known', hunch: 'suspected', heard: 'rumour' }[src];
    if (fits !== status) return `A ${src} belief is ${fits}.`;
    return { kind: src, npcId: null, advId: null };
  }
  const o = (typeof src === 'object' ? src : {}) as Record<string, unknown>;
  if (o.npc !== undefined) {
    if (status !== 'claim' && status !== 'rumour') return 'What a person says is a claim (or a rumour they pass on).';
    const n = g.dm.presentNpc(st, o.npc);
    return n ? { kind: 'npc', npcId: n.id, advId: null } : 'That person is not here (or not alive) to say it.';
  }
  if (o.adventurer !== undefined) {
    if (status !== 'claim') return 'What an adventurer says aloud reaches the others as a claim.';
    const m = st.members.find((x) => x.id === o.adventurer);
    return m ? { kind: 'adventurer', npcId: null, advId: m.id } : 'That adventurer is not at this table.';
  }
  return 'Unknown source.';
}

/** An explicit link to the world: a canon fact or a structured field. Never evaluated here. */
function relationOf(g: Game, raw: unknown): { kind: 'affirms' | 'contradicts'; factId: number | null; field: string | null } | null | string {
  if (raw === null || raw === undefined) return null;
  const r = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (r.kind !== 'affirms' && r.kind !== 'contradicts') return 'relation kind is affirms or contradicts.';
  const hasFact = r.fact_id !== null && r.fact_id !== undefined;
  const hasField = r.field !== null && r.field !== undefined;
  if (hasFact === hasField) return 'A relation links a fact_id or a field, not both.';
  if (hasFact) {
    const f = int(r.fact_id) === null ? null : g.knowledge.fact(r.fact_id as number);
    return f && f.kind === 'canon' ? { kind: r.kind, factId: f.id, field: null } : `There is no canon fact f${String(r.fact_id)}.`;
  }
  const fd = (typeof r.field === 'object' ? r.field : {}) as Record<string, unknown>;
  const sk = fd.subject_kind;
  const id = typeof fd.subject_id === 'string' ? fd.subject_id.trim() : typeof fd.subject_id === 'number' ? String(fd.subject_id) : '';
  const field = typeof fd.field === 'string' ? fd.field : '';
  const value = typeof fd.value === 'string' ? fd.value.trim().toLowerCase().slice(0, 40) : '';
  if (sk === 'npc') {
    if (!/^\d+$/.test(id) || !g.npcs.get(Number(id))) return `No person with id ${id}.`;
    if (!(NPC_FIELDS as readonly string[]).includes(field)) return 'A person field is alive, place or attitude.';
  } else if (sk === 'place') {
    if (!g.placeInfo(id)) return `No place with id ${id}.`;
    if (!(PLACE_FIELDS as readonly string[]).includes(field)) return 'A place field is state or owner.';
  } else return 'A field belongs to an npc or a place.';
  if (!/^[a-z0-9_ -]+$/.test(value)) return 'The field needs a plain value.';
  return { kind: r.kind, factId: null, field: `${sk}:${id}:${field}=${value}` };
}

/** note_knowledge: what this adventurer (or the table) now believes, or a change to one of their beliefs. */
export function noteKnowledge(g: Game, st: CanonTurn, i: Record<string, unknown>, inScene: (factId: number) => boolean = () => false): Result {
  const off = gate(st);
  if (off) return off;
  if (typeof i.status !== 'string' || !(STATUSES as readonly string[]).includes(i.status)) return { ok: false, text: 'Status is known, suspected, rumour, claim or contradicted.' };
  const status = i.status as Status;
  const memberIds = st.members.map((m) => m.id);
  if (i.knowledge_id !== null && i.knowledge_id !== undefined) {
    const id = int(i.knowledge_id);
    const b = id === null ? null : g.knowledge.belief(id);
    // Only the beliefs of someone at this table, by the k id the scene showed.
    if (!b || !memberIds.includes(b.advId)) return { ok: false, text: `k${String(i.knowledge_id)} is not a belief of anyone here.` };
    if (b.status === 'contradicted') return { ok: false, text: `k${b.id} is already contradicted and stays as it is: note a new belief instead.` };
    if (b.status === status) return { ok: false, text: `k${b.id} is already ${status}.` };
    let by: string | null = null;
    if (status === 'contradicted') {
      by = clean(i.contradicted_by, 160);
      if (!by) return { ok: false, text: 'Contradicted needs contradicted_by: what since says otherwise, in a few words.' };
    }
    st.canonCalls++;
    g.knowledge.setStatus(b.id, status, by);
    note(st, b.advId, status === 'contradicted' ? `contradicted: ${b.text}` : `now ${status}: ${b.text}`);
    return { ok: true, text: `k${b.id} is now ${status}.` };
  }
  if (status === 'contradicted') return { ok: false, text: 'A new belief cannot start contradicted: give knowledge_id to change one.' };
  const hasFact = i.fact_id !== null && i.fact_id !== undefined;
  const hasText = typeof i.text === 'string' && i.text.trim() !== '';
  if (hasFact === hasText) return { ok: false, text: 'Give fact_id or text (one of them).' };
  let factId: number | null = null;
  let words: string;
  if (hasFact) {
    const f = int(i.fact_id) === null ? null : g.knowledge.fact(i.fact_id as number);
    if (!f || f.kind !== 'canon') return { ok: false, text: `There is no canon fact f${String(i.fact_id)}.` };
    // Structural, not a prompt rule: a fact from elsewhere in the world never reaches a player's What you know.
    if (!inScene(f.id)) return { ok: false, text: `f${f.id} is not part of this scene: note what the adventurer meets here.` };
    factId = f.id;
    words = f.text;
  } else {
    const t = clean(i.text, 240);
    if (!t) return { ok: false, text: 'An empty belief.' };
    words = t;
  }
  const src = sourceOf(g, st, i.source, status);
  if (typeof src === 'string') return { ok: false, text: src };
  const rel = relationOf(g, i.relation);
  if (typeof rel === 'string') return { ok: false, text: rel };
  // Phase 5c: filed under one of the speaker's open questions (a fact that bears on a thread files itself).
  let thread: number | null = null;
  if (i.thread !== null && i.thread !== undefined) {
    thread = threadId(i.thread);
    if (thread === null || !g.mysteries.hasThread(st.speaker.id, thread)) return { ok: false, text: `t${String(i.thread).replace(/^t/i, '')} is not one of this adventurer's open questions.` };
  } else if (factId !== null) thread = g.mysteries.threadOfFact(factId);
  // An adventurer's words reach the OTHERS at the table; anything else this adventurer, or the table when asked.
  const who = src.kind === 'adventurer' ? st.members.filter((m) => m.id !== src.advId) : i.to === 'table' ? st.members : [st.speaker];
  if (!who.length) return { ok: false, text: 'Nobody else is at the table to hear it.' };
  st.canonCalls++;
  const made: string[] = [];
  for (const m of who) {
    if (factId !== null && g.knowledge.holds(m.id, factId)) continue;
    const k = g.knowledge.learn(m.id, { status, factId, text: factId === null ? words : null, sourceKind: src.kind, sourceNpcId: src.npcId, sourceAdvId: src.advId, placeId: st.placeId, relation: rel, threadId: thread !== null && g.mysteries.hasThread(m.id, thread) ? thread : null });
    note(st, m.id, words);
    made.push(`k${k} for ${m.name}`);
  }
  return { ok: true, text: made.length ? `Noted: ${made.join(', ')}.` : 'They already hold it.' };
}
