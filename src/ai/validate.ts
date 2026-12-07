// Checks on what the AI returns. Anything that fails is dropped and logged;
// nothing the AI writes reaches the world without passing here. Pure.

/** Names: 2 to 40 characters of letters, spaces, apostrophes, hyphens; starting with a letter; no doubled spaces. */
const NAME_RE = /^\p{L}[\p{L} '’-]*\p{L}$/u;

export function validName(raw: unknown, max = 40): raw is string {
  if (typeof raw !== 'string') return false;
  const n = [...raw].length;
  if (n < 2 || n > max) return false;
  if (!NAME_RE.test(raw) || /\s{2}/.test(raw)) return false;
  return true;
}

/** Prose: printable, no markup, within a length. Returns cleaned text or null. */
/** A sentence about the DM's own briefing, not the world. */
export const META_TALK = /\b(the )?scene (says|said|lists|listed|shows|notes|mentions|gives|tells)\b|\b(Underfoot|Around|Within \d+ tiles):|\bthe engine\b/i;

export function cleanProse(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  let t = raw
    .replace(/\r/g, '')
    .replace(/\s*[—]\s*/g, ', ') // no em dashes in DM prose
    .replace(/\s+[–]\s+/g, ' - ')
    .replace(/[*_#`]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // eslint-disable-next-line no-control-regex
  t = t.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  if (!t) return null;
  // 7 Dec 2026: the DM opened with 'Scene says "Around: woodland, open grass", so...'. Drop any sentence that
  // talks about its own briefing; keep the text as it was if that would leave nothing.
  if (META_TALK.test(t)) {
    const kept = t.split(/(?<=[.!?]["”’']?)\s+/).filter((s) => !META_TALK.test(s));
    if (kept.length) t = kept.join(' ');
  }
  if ([...t].length > max) {
    const cut = [...t].slice(0, max).join('');
    const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = stop > max / 2 ? cut.slice(0, stop + 1) : `${cut.trimEnd()}...`;
  }
  return t;
}

export interface Problem {
  what: string;
  why: string;
}

export interface NamingInput {
  regionPlaces: ReadonlyArray<{ id: string }>;
  regionNpcs: ReadonlyArray<{ id: number }>;
  /** Place ids a lead may point at: this region and its neighbours. */
  leadPlaces: ReadonlySet<string>;
  /** Phase 4a: the region's factions (renamed too). */
  regionFactions?: ReadonlyArray<{ id: string }>;
  /** Every place name the naming call was shown (found or not): no faction name may use a word of one. */
  placeNames?: readonly string[];
}

/** Words too short or common to count as giving a place away. */
const NAME_STOP = new Set(['the', 'of', 'and', 'an', 'at', 'in', 'on', 'by', 'to', 'for', 'from', 'with']);

/** The telling words of a name: letters only, lower case, three or more letters, not a stop word. */
export function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 3 && !NAME_STOP.has(w));
}

export interface NamingOutput {
  regionName: string | null;
  history: string[];
  places: Array<{ id: string; name: string }>;
  npcs: Array<{ id: number; name: string }>;
  leads: Array<{ placeId: string; text: string }>;
  factions: Array<{ id: string; name: string }>;
}

/** JSON schema for the region naming pass (structured output). */
export const NAMING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['region_name', 'history', 'places', 'npcs', 'leads', 'factions'],
  properties: {
    region_name: { type: 'string' },
    history: { type: 'array', items: { type: 'string' } },
    places: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } },
    },
    npcs: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' } } },
    },
    leads: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['place_id', 'text'], properties: { place_id: { type: 'string' }, text: { type: 'string' } } },
    },
    factions: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } },
    },
  },
} as const;

/**
 * Validates a naming pass entry by entry: a bad name keeps its template name,
 * a bad lead is dropped. Names must be unique within the region (case-blind).
 */
export function validateNaming(raw: unknown, inp: NamingInput): { out: NamingOutput; problems: Problem[] } {
  const problems: Problem[] = [];
  const out: NamingOutput = { regionName: null, history: [], places: [], npcs: [], leads: [], factions: [] };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    problems.push({ what: 'response', why: 'not an object' });
    return { out, problems };
  }
  const r = raw as Record<string, unknown>;
  const used = new Set<string>();
  const claim = (name: string): boolean => {
    const k = name.toLowerCase();
    if (used.has(k)) return false;
    used.add(k);
    return true;
  };
  if (validName(r.region_name) && claim(r.region_name)) out.regionName = r.region_name;
  else problems.push({ what: 'region_name', why: 'invalid or duplicate' });
  if (Array.isArray(r.history)) {
    for (const h of r.history.slice(0, 5)) {
      const t = cleanProse(h, 220);
      if (t) out.history.push(t);
      else problems.push({ what: 'history line', why: 'empty or not text' });
    }
  }
  const placeIds = new Set(inp.regionPlaces.map((p) => p.id));
  const seenPlace = new Set<string>();
  for (const p of Array.isArray(r.places) ? r.places : []) {
    const id = (p as { id?: unknown })?.id;
    const name = (p as { name?: unknown })?.name;
    if (typeof id !== 'string' || !placeIds.has(id) || seenPlace.has(id)) {
      problems.push({ what: `place ${String(id)}`, why: 'not a place in this region' });
      continue;
    }
    if (!validName(name) || !claim(name)) {
      problems.push({ what: `place ${id}`, why: 'invalid or duplicate name' });
      continue;
    }
    seenPlace.add(id);
    out.places.push({ id, name });
  }
  const npcIds = new Set(inp.regionNpcs.map((n) => n.id));
  const seenNpc = new Set<number>();
  for (const n of Array.isArray(r.npcs) ? r.npcs : []) {
    const id = (n as { id?: unknown })?.id;
    const name = (n as { name?: unknown })?.name;
    if (typeof id !== 'number' || !npcIds.has(id) || seenNpc.has(id)) {
      problems.push({ what: `npc ${String(id)}`, why: 'not an NPC in this region' });
      continue;
    }
    if (!validName(name, 32) || !claim(name)) {
      problems.push({ what: `npc ${id}`, why: 'invalid or duplicate name' });
      continue;
    }
    seenNpc.add(id);
    out.npcs.push({ id, name });
  }
  const factionIds = new Set((inp.regionFactions ?? []).map((f) => f.id));
  // Old names and the new ones just given: an unfound place's name never reaches a client through a faction's.
  const placeWords = new Set([...(inp.placeNames ?? []), ...out.places.map((p) => p.name)].flatMap(nameWords));
  const seenFaction = new Set<string>();
  for (const f of Array.isArray(r.factions) ? r.factions : []) {
    const id = (f as { id?: unknown })?.id;
    const name = (f as { name?: unknown })?.name;
    if (typeof id !== 'string' || !factionIds.has(id) || seenFaction.has(id)) {
      problems.push({ what: `faction ${String(id)}`, why: 'not a faction of this region' });
      continue;
    }
    if (!validName(name) || nameWords(name).some((w) => placeWords.has(w))) {
      problems.push({ what: `faction ${id}`, why: 'invalid, or uses a place’s name' });
      continue;
    }
    if (!claim(name)) {
      problems.push({ what: `faction ${id}`, why: 'duplicate name' });
      continue;
    }
    seenFaction.add(id);
    out.factions.push({ id, name });
  }
  for (const l of (Array.isArray(r.leads) ? r.leads : []).slice(0, 3)) {
    const placeId = (l as { place_id?: unknown })?.place_id;
    const text = cleanProse((l as { text?: unknown })?.text, 200);
    if (typeof placeId !== 'string' || !inp.leadPlaces.has(placeId)) {
      problems.push({ what: `lead to ${String(placeId)}`, why: 'does not point at a real place here or next door' });
      continue;
    }
    if (!text) {
      problems.push({ what: `lead to ${placeId}`, why: 'no text' });
      continue;
    }
    out.leads.push({ placeId, text });
  }
  return { out, problems };
}

/** A single AI name with a one-line history (rare items) or a reworded job. */
export const ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'history'],
  properties: { name: { type: 'string' }, history: { type: 'string' } },
} as const;

export const JOB_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'text'],
  properties: { title: { type: 'string' }, text: { type: 'string' } },
} as const;

/** Phase 3b: reworded news lines (same count and order as given). */
export const NEWS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: { lines: { type: 'array', items: { type: 'string' } } },
} as const;

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
