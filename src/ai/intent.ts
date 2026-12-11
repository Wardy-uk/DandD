// What typed text means when no AI is available (the cap is reached, the AI
// failed or refused, or no API key is set). A small deterministic parser so
// typed text still does something. Pure.

export type Service = 'shop' | 'healer' | 'forge' | 'board' | 'courier';

export type Intent =
  | { k: 'travel'; placeId: string; name: string }
  | { k: 'direction'; dir: Direction }
  | { k: 'service'; service: Service }
  | { k: 'rest'; mode: 'plain' | 'meditate' | 'pray' }
  | { k: 'potion' }
  | { k: 'gather' }
  | { k: 'look' }
  | { k: 'talk'; npcId: number }
  // Phase 3b: questions people actually type when there is no AI.
  | { k: 'people' }
  | { k: 'news' }
  | { k: 'services' }
  | { k: 'places' }
  | { k: 'unknown' };

export const DIRECTIONS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** Unit steps (y grows southwards on the map). */
export const DIR_STEP: Record<Direction, [number, number]> = {
  north: [0, -1],
  'north-east': [1, -1],
  east: [1, 0],
  'south-east': [1, 1],
  south: [0, 1],
  'south-west': [-1, 1],
  west: [-1, 0],
  'north-west': [-1, -1],
};

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDirection(text: string): Direction | null {
  const t = norm(text).replace(/(north|south)\s*-?\s*(east|west)/g, '$1-$2');
  const m = /\b(north-east|north-west|south-east|south-west|north|south|east|west)\b/.exec(t);
  return m ? (m[1] as Direction) : null;
}

export interface IntentWorld {
  places: ReadonlyArray<{ id: string; name: string }>;
  npcs: ReadonlyArray<{ id: number; name: string; role: string }>;
  /** The NPC the player addressed with a Talk button, if any. */
  target: number | null;
}

const SERVICE_WORDS: Array<[RegExp, Service]> = [
  [/\b(heal|healer|healing|wounds?|patch me|bandage|scar)\b/, 'healer'],
  [/\b(forge|smith|smithy|craft|upgrade|reforge|combine)\b/, 'forge'],
  [/\b(board|jobs?|work|bount(y|ies)|quests?|notices?)\b/, 'board'],
  [/\b(courier|parcel|send)\b/, 'courier'],
  [/\b(shop|buy|sell|market|trade goods|wares|supplies|potion)\b/, 'shop'],
];

const ROLE_WORDS: Record<string, RegExp> = {
  smith: /\bsmith\b/,
  healer: /\bhealer\b/,
  shopkeeper: /\b(shopkeeper|merchant|trader)\b/,
  board_keeper: /\b(board.?keeper|clerk|reeve)\b/,
  innkeeper: /\b(innkeeper|landlord|barkeep|publican)\b/,
  guard: /\bguards?\b/,
};

/** Asking who is here (after norm(): lower case, no apostrophes). */
const WHO = /\b(who|whos|whom|anyone|anybody|someone|somebody|any people|people here|folk here|locals)\b/;
const NEWS = /\b(news|rumou?rs?|gossip|heard anything|whats happening|what is happening|whats going on|what is going on|word on the)\b/;
const SERVICES = /\b(what (can|could|should|do) (i|we) do|what is there (to do|here)|whats (there )?(to do|here)|what services|what is here)\b/;
const PLACES = /\b(where (can|could|should|do|might) (i|we) go|where to go|whats nearby|what is nearby|anything (interesting )?(nearby|near here|around here)|places nearby|what is near)\b/;

export function parseIntent(text: string, w: IntentWorld): Intent {
  const t = norm(text);
  if (!t) return { k: 'unknown' };
  // Travel to a known place by name: the longest name that appears wins.
  if (/\b(go|travel|head|walk|return|journey|make for|take me|back)\b/.test(t)) {
    let best: { id: string; name: string } | null = null;
    for (const p of w.places) {
      const n = norm(p.name).replace(/^the /, '');
      if (n.length >= 3 && t.includes(n) && (!best || n.length > norm(best.name).length)) best = p;
    }
    if (best) return { k: 'travel', placeId: best.id, name: best.name };
  }
  // Healing words come before talk and the shop: "drink a potion" is not "go to the shop".
  if (/\b(drink|quaff|swig|use)\b.*\bpotion|\bpotion\b.*\b(drink|quaff|swig)\b/.test(t)) return { k: 'potion' };
  if (/\b(meditat\w*|clear my mind|centre myself|center myself)\b/.test(t)) return { k: 'rest', mode: 'meditate' };
  if (/\b(pray|prays|praying|prayer|prayers)\b/.test(t)) return { k: 'rest', mode: 'pray' };
  // 11 Dec 2026: "pick up any wood laying around" is a real search of the ground, not a look around.
  if (/\b(gather|forage|scavenge)\b|\b(collect|chop|cut|pick up|pick some|dig|mine|snare|hunt for|look for|search for)\b.*\b(wood|timber|logs?|branch(es)?|kindling|firewood|deadwood|hides?|pelts?|skins?|leather|metal|ore|iron|scrap|gems?|stones?|crystals?|materials?)\b/.test(t)) return { k: 'gather' };
  const talking = /\b(talk|speak|ask|greet|chat|say|tell|hello|hail)\b/.test(t);
  if (talking || w.target !== null) {
    for (const n of w.npcs) {
      const first = norm(n.name).split(' ')[0];
      if ((first.length >= 3 && new RegExp(`\\b${first}\\b`).test(t)) || ROLE_WORDS[n.role]?.test(t)) return { k: 'talk', npcId: n.id };
    }
    if (w.target !== null) return { k: 'talk', npcId: w.target };
  }
  // Who / what / where questions (phase 3b): "Who is worth talking to here?" lists the people.
  if (WHO.test(t)) return { k: 'people' };
  if (NEWS.test(t)) return { k: 'news' };
  if (SERVICES.test(t)) return { k: 'services' };
  if (PLACES.test(t)) return { k: 'places' };
  for (const [re, service] of SERVICE_WORDS) if (re.test(t)) return { k: 'service', service };
  if (/\b(rest|sleep|camp|lie down|sit down|heal up|recover)\b/.test(t)) return { k: 'rest', mode: 'plain' };
  if (/\b(look|where am i|what do i see|around|describe|smoke|what is (that|this))\b/.test(t)) return { k: 'look' };
  if (/\b(go|head|walk|follow|travel|move|run|explore)\b/.test(t)) {
    const dir = parseDirection(t);
    if (dir) return { k: 'direction', dir };
  }
  return { k: 'unknown' };
}
