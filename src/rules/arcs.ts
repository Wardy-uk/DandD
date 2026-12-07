// Phase 4a: story arcs (spec 6.3). Pure: no database, no clock (now is passed
// in), no AI. An arc is a stored structure: a goal, 3 to 6 beats the engine
// can detect, the places, NPCs and factions involved, and what success and
// failure change. The rules here make an OFFER SEED from real ids only (a
// goal kind, its targets, a deadline or none, template text); the planner
// (Opus, at accept) may only reword it and add a few beats chosen from a
// candidate list the engine gives it (validatePlan). Nick (7 Dec 2026): arcs
// come from leads and from deeds and are always offered (Accept / Not now);
// most wait for the player, some carry a real deadline shown at offer time.
import { hashStr } from './hash.ts';

export type ArcStatus = 'offered' | 'active' | 'done' | 'failed' | 'abandoned' | 'expired' | 'declined';
export const ARC_STATUSES: readonly ArcStatus[] = ['offered', 'active', 'done', 'failed', 'abandoned', 'expired', 'declined'];
export type ArcOrigin = 'lead' | 'deed';

export type GoalKind = 'clear' | 'recover' | 'errand' | 'defend' | 'avenge' | 'amends' | 'favour' | 'peace';
export type BeatKind = 'reach' | 'talk' | 'defeat' | 'find' | 'deliver' | 'choice' | 'hold';
export const BEAT_KINDS: readonly BeatKind[] = ['reach', 'talk', 'defeat', 'find', 'deliver', 'choice', 'hold'];

/** A foe an arc beat is about: a marching band, a dungeon's master, a site's guardian, or one the engine places for the arc. */
export type FoeRef =
  | { k: 'band'; bandId: number }
  | { k: 'boss'; placeId: string }
  | { k: 'guardian'; placeId: string }
  | { k: 'arc'; placeId: string; species: string; label: string };

export function foeId(f: FoeRef): string {
  return f.k === 'band' ? `band:${f.bandId}` : `${f.k}:${f.placeId}`;
}

/** What success or failure changes: a small engine-validated set (validEffect). */
export type Effect =
  | { k: 'standing'; faction: string; delta: number }
  | { k: 'reward'; scale: number }
  | { k: 'disposition'; npcId: number; delta: number }
  | { k: 'lead'; placeId: string }
  | { k: 'holding'; placeId: string; faction: string | null };

export interface ChoiceOption {
  id: string;
  label: string;
  effects: Effect[];
}

export interface Beat {
  kind: BeatKind;
  placeId: string | null;
  npcId: number | null;
  foe: FoeRef | null;
  /** deliver: gold to hand over (taken from the purse), or the arc's relic. */
  gold: number | null;
  relic: boolean;
  options: ChoiceOption[] | null;
  /** hold: until this time (ms). */
  until: number | null;
  /** Shown to members. Template text may hold {place:ID} tokens, rendered for the reader. */
  text: string;
  clue: string;
  doneAt: number | null;
  choice: string | null;
  /** hold: a member has been at the place since the beat began. */
  reached: boolean;
}

export interface ArcSeed {
  kind: GoalKind;
  origin: ArcOrigin;
  /** Unique per player: the same thing is never offered twice to one player. */
  key: string;
  rx: number;
  ry: number;
  goal: string;
  pitch: string;
  factions: string[];
  patron: string | null;
  deadline: number | null;
  beats: Beat[];
  success: Effect[];
  failure: Effect[];
}

export interface PlaceCand {
  id: string;
  kind: string;
  name: string;
  discovered: boolean;
  x: number;
  y: number;
}

export interface NpcCand {
  id: number;
  placeId: string | null;
  name: string;
  role: string;
}

export interface FactionCand {
  id: string;
  kind: string;
  name: string;
  seat: string | null;
  holdings: readonly string[];
  /** This adventurer's standing with it (0 if never met). */
  standing: number;
}

export type Trigger =
  | { k: 'lead'; placeId: string; giverNpcId: number | null; leadId: number }
  | { k: 'board'; placeId: string; day: number }
  | { k: 'band'; bandId: number; targetPlaceId: string; originPlaceId: string | null; eta: number; species: string }
  | { k: 'killed_npc'; npcId: number; placeId: string; factionId: string | null }
  | { k: 'raid'; raidId: number; placeId: string; originPlaceId: string | null; species: string }
  | { k: 'band_broken'; bandId: number; targetPlaceId: string; originPlaceId: string | null; species: string }
  | { k: 'hostile'; factionId: string }
  | { k: 'trusted'; factionId: string };

export interface SeedInput {
  seed: number;
  trigger: Trigger;
  rx: number;
  ry: number;
  now: number;
  danger: number;
  /** Real places, NPCs and factions of this region and its neighbours: nothing else may be used. */
  places: readonly PlaceCand[];
  npcs: readonly NpcCand[];
  factions: readonly FactionCand[];
  /** The roamer species of this danger the engine can put at a place for the arc (wolves, bandits...). */
  species: readonly string[];
  speciesLabel: Readonly<Record<string, string>>;
}

export const MIN_BEATS = 3;
export const MAX_BEATS = 6;

/** Offers wait this long for Accept or Not now. */
export const ARC_OFFER_MS = 3 * 86_400_000;
/** At most this many offers waiting, and this many active arcs, per adventurer (the dead do not count). */
export const MAX_PENDING_OFFERS = 3;
export const MAX_ACTIVE_ARCS = 3;
/** Invitations to join someone else's arc are counted apart from your own offers (review fix 11), at most this many. */
export const MAX_PENDING_INVITES = 3;
/** At most one offer spun from a deed per adventurer per (local) day. */
export const DEED_OFFERS_PER_DAY = 1;
/** At most this many arcs a player may have planned by the AI a (local) day; past it, plans are rules templates. */
export const ARC_PLANS_PER_DAY = 3;
/** At most this many offer pitches a player gets from the fast model a (local) day; past it, the template pitch (offer churn costs nothing more). */
export const ARC_PITCHES_PER_DAY = 10;
/** A race for the same prize: the deadline on a third of recover arcs. */
export const RACE_MS = 2 * 86_400_000;
/** Amends for a killing must be made before the kin come looking. */
export const AMENDS_MS = 3 * 86_400_000;
/** Rewards, scaled by level and the arc's own scale; paid once per arc per member. */
export const ARC_GOLD_BASE = 40;
export const ARC_GOLD_PER_LEVEL = 10;
export const ARC_GOLD_PER_DANGER = 10;
export const ARC_GOLD_MAX = 200;
export const ARC_XP_BASE = 120;
export const ARC_XP_PER_LEVEL = 40;
export const ARC_XP_PER_BEAT = 15;
export const ARC_XP_MAX = 800;
/** A deliver beat's gold: what is asked of the adventurer (paid back by the reward). */
export const AMENDS_GOLD_BASE = 20;
export const AMENDS_GOLD_PER_DANGER = 10;

function beat(kind: BeatKind, text: string, clue: string, o: Partial<Beat> = {}): Beat {
  return { kind, placeId: null, npcId: null, foe: null, gold: null, relic: false, options: null, until: null, text, clue, doneAt: null, choice: null, reached: false, ...o };
}

const SETTLED = new Set(['settlement', 'hamlet']);
const SITE_FIND = new Set(['stones', 'gallows', 'landmark', 'wreck', 'shrine', 'ruin', 'cave']);
const LAIR = new Set(['ruin', 'cave', 'camp']);

function npcAt(npcs: readonly NpcCand[], placeId: string | null, prefer: readonly string[] = []): NpcCand | null {
  const here = npcs.filter((n) => n.placeId === placeId);
  for (const r of prefer) {
    const n = here.find((x) => x.role === r);
    if (n) return n;
  }
  return here[0] ?? null;
}

/** The nearest discovered settlement or hamlet to a point, among the candidates. */
function nearestTown(places: readonly PlaceCand[], x: number, y: number, not: string | null = null): PlaceCand | null {
  let best: PlaceCand | null = null;
  let bd = Infinity;
  for (const p of places) {
    if (!SETTLED.has(p.kind) || !p.discovered || p.id === not) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}

function ruler(factions: readonly FactionCand[]): FactionCand | null {
  return factions.find((f) => f.kind === 'lord' || f.kind === 'oddfolk' || f.kind === 'deadcourt') ?? factions[0] ?? null;
}

function holder(factions: readonly FactionCand[], placeId: string | null): FactionCand | null {
  if (!placeId) return null;
  return factions.find((f) => f.holdings.includes(placeId)) ?? null;
}

const P = (id: string): string => `{place:${id}}`;

/**
 * An offer seed from a trigger, using only the real places, NPCs and
 * factions given. Null when there is nothing sensible to offer (no target,
 * or too few beats would come of it). Template text only; the planner may
 * reword it at accept.
 */
export function seedArc(inp: SeedInput): ArcSeed | null {
  const t = inp.trigger;
  const h = hashStr(`${inp.seed}:arc:${triggerKey(t)}`);
  const place = (id: string | null): PlaceCand | null => (id ? (inp.places.find((p) => p.id === id) ?? null) : null);
  const base = { origin: t.k === 'lead' || t.k === 'board' || t.k === 'band' ? ('lead' as const) : ('deed' as const), key: triggerKey(t), rx: inp.rx, ry: inp.ry, deadline: null as number | null };
  const arcFoe = (placeId: string): FoeRef | null => {
    const owner = holder(inp.factions, placeId);
    const species = owner?.kind === 'bandits' && inp.species.includes('bandits') ? 'bandits' : owner?.kind === 'cult' && inp.species.includes('cultists') ? 'cultists' : inp.species.length ? inp.species[h % inp.species.length] : null;
    return species ? { k: 'arc', placeId, species, label: inp.speciesLabel[species] ?? species } : null;
  };
  let s: ArcSeed | null = null;
  switch (t.k) {
    case 'lead':
    case 'board': {
      const target = t.k === 'lead' ? place(t.placeId) : pickTarget(inp, h, place(t.placeId));
      if (!target) return null;
      const from = t.k === 'board' ? place(t.placeId) : null;
      const giverNpc = t.k === 'lead' && t.giverNpcId !== null ? (inp.npcs.find((n) => n.id === t.giverNpcId) ?? null) : from ? npcAt(inp.npcs, from.id, ['board_keeper']) : null;
      const home = giverNpc?.placeId ? place(giverNpc.placeId) : (from ?? nearestTown(inp.places, target.x, target.y));
      const giver = giverNpc ?? (home ? npcAt(inp.npcs, home.id, ['board_keeper', 'innkeeper', 'local']) : null);
      const owner = holder(inp.factions, target.id);
      const rule = ruler(inp.factions);
      if (target.kind === 'dungeon') {
        const local = home ? npcAt(inp.npcs, home.id, ['innkeeper', 'local', 'guard']) : null;
        const beats: Beat[] = [];
        if (local && local.id !== giver?.id) beats.push(beat('talk', `Ask ${local.name} what comes out of ${P(target.id)}.`, `${local.name} drinks with the people who went in.`, { npcId: local.id, placeId: local.placeId }));
        beats.push(beat('reach', `Find the way into ${P(target.id)}.`, 'Follow the lead on your map.', { placeId: target.id }));
        beats.push(beat('defeat', `Kill the master of ${P(target.id)}.`, 'It waits in the deepest room.', { placeId: target.id, foe: { k: 'boss', placeId: target.id } }));
        if (giver) beats.push(beat('talk', `Tell ${giver.name} it is done.`, `${giver.name} will want to hear it first.`, { npcId: giver.id, placeId: giver.placeId }));
        s = { ...base, kind: 'clear', goal: `End whatever lives in ${P(target.id)}.`, pitch: `People keep going missing near ${P(target.id)}. Someone has to go down there and end it.`, factions: rule ? [rule.id] : [], patron: rule?.id ?? null, beats, success: [{ k: 'reward', scale: 1 }, ...(rule ? [{ k: 'standing' as const, faction: rule.id, delta: 1 }] : [])], failure: [] };
      } else if (LAIR.has(target.kind)) {
        const foe = arcFoe(target.id);
        if (!foe) return null;
        const beats: Beat[] = [beat('reach', `Go to ${P(target.id)}.`, 'Follow the lead on your map.', { placeId: target.id })];
        beats.push(beat('defeat', `Drive out the ${foe.k === 'arc' ? foe.label : 'trouble'} at ${P(target.id)}.`, 'They will not leave on their own.', { placeId: target.id, foe }));
        if (giver) beats.push(beat('talk', `Tell ${giver.name} the way is clear.`, `${giver.name} asked for it.`, { npcId: giver.id, placeId: giver.placeId }));
        else if (home) beats.push(beat('reach', `Bring word back to ${P(home.id)}.`, 'They will want to know.', { placeId: home.id }));
        const success: Effect[] = [{ k: 'reward', scale: 1 }];
        const facs: string[] = [];
        if (owner && owner.kind === 'bandits' && rule && rule.id !== owner.id) {
          success.push({ k: 'standing', faction: owner.id, delta: -1 }, { k: 'standing', faction: rule.id, delta: 1 }, { k: 'holding', placeId: target.id, faction: rule.id });
          facs.push(owner.id, rule.id);
        } else if (rule) {
          success.push({ k: 'standing', faction: rule.id, delta: 1 });
          facs.push(rule.id);
        }
        s = { ...base, kind: 'clear', goal: `Clear ${P(target.id)}.`, pitch: `Something has made a nest of ${P(target.id)}, and it is bleeding the roads.`, factions: facs, patron: rule?.id ?? null, beats, success, failure: [] };
      } else if (SITE_FIND.has(target.kind)) {
        const who = giver;
        if (!who) return null;
        const local = home ? npcAt(inp.npcs, home.id, ['innkeeper', 'local', 'shopkeeper']) : null;
        const beats: Beat[] = [];
        if (local && local.id !== who.id) beats.push(beat('talk', `Ask ${local.name} what was lost at ${P(target.id)}.`, `${local.name} remembers the old stories.`, { npcId: local.id, placeId: local.placeId }));
        else beats.push(beat('reach', `Go to ${P(target.id)}.`, 'Follow the lead on your map.', { placeId: target.id }));
        beats.push(beat('find', `Search ${P(target.id)} for what was hidden there.`, 'It will not be in plain sight.', { placeId: target.id }));
        beats.push(beat('deliver', `Bring what you found to ${who.name}.`, `${who.name} will know what it is.`, { npcId: who.id, placeId: who.placeId, relic: true }));
        const race = h % 3 === 0;
        const owner2 = holder(inp.factions, target.id);
        s = {
          ...base,
          kind: 'recover',
          deadline: race ? inp.now + RACE_MS : null,
          goal: `Recover what lies hidden at ${P(target.id)}.`,
          pitch: race ? `Something is hidden at ${P(target.id)}, and someone else is already on the road for it.` : `Something old is hidden at ${P(target.id)}, and ${who.name} wants it found.`,
          factions: owner2 ? [owner2.id] : [],
          patron: owner2?.id ?? null,
          beats,
          success: [{ k: 'reward', scale: 1 }, ...(owner2 ? [{ k: 'standing' as const, faction: owner2.id, delta: 1 }] : []), { k: 'disposition', npcId: who.id, delta: 1 }],
          failure: race && owner2 ? [{ k: 'standing', faction: owner2.id, delta: -1 }] : [],
        };
      } else {
        // A settlement, hamlet or inhabited site: someone there needs a hand.
        const there = npcAt(inp.npcs, target.id, ['board_keeper', 'local', 'shopkeeper']);
        if (!there) return null;
        const beats: Beat[] = [beat('reach', `Go to ${P(target.id)}.`, 'Follow the lead on your map.', { placeId: target.id })];
        beats.push(beat('talk', `Find ${there.name} and hear them out.`, `${there.name} is in trouble and will not say so in front of others.`, { npcId: there.id, placeId: target.id }));
        const owner3 = holder(inp.factions, target.id);
        beats.push(
          beat('choice', `Decide what to do about ${there.name}'s trouble.`, 'There is an honest way and a quick one.', {
            npcId: there.id,
            placeId: target.id,
            options: [
              { id: 'honest', label: 'Do it the honest way', effects: owner3 ? [{ k: 'standing', faction: owner3.id, delta: 1 }] : [] },
              { id: 'quick', label: 'Take the quick, dirty way', effects: [{ k: 'disposition', npcId: there.id, delta: -1 }] },
            ],
          }),
        );
        if (giver && giver.id !== there.id) beats.push(beat('talk', `Tell ${giver.name} how it went.`, `${giver.name} sent you.`, { npcId: giver.id, placeId: giver.placeId }));
        s = { ...base, kind: 'errand', goal: `Help ${there.name} at ${P(target.id)}.`, pitch: `${there.name} at ${P(target.id)} needs someone who is not from round there.`, factions: owner3 ? [owner3.id] : [], patron: owner3?.id ?? null, beats, success: [{ k: 'reward', scale: 0.75 }, { k: 'disposition', npcId: there.id, delta: 1 }], failure: [] };
      }
      break;
    }
    case 'band': {
      const target = place(t.targetPlaceId);
      if (!target) return null;
      const head = npcAt(inp.npcs, target.id, ['board_keeper', 'local']);
      const owner = holder(inp.factions, target.id);
      const beats: Beat[] = [beat('reach', `Get to ${P(target.id)} before they do.`, 'The band is on the map, marching.', { placeId: target.id })];
      if (head) beats.push(beat('talk', `Warn ${head.name} and get the people ready.`, `${head.name} speaks for the place.`, { npcId: head.id, placeId: target.id }));
      beats.push(beat('defeat', 'Break the war band before it reaches the houses.', 'They will come by the straight road.', { foe: { k: 'band', bandId: t.bandId }, placeId: target.id }));
      if (beats.length < MIN_BEATS) beats.push(beat('reach', `See ${P(target.id)} safe.`, 'Walk the houses once it is over.', { placeId: target.id }));
      s = {
        ...base,
        kind: 'defend',
        deadline: t.eta,
        goal: `Save ${P(target.id)} from the war band.`,
        pitch: `A war band is marching on ${P(target.id)}. Get there and break it before it arrives.`,
        factions: owner ? [owner.id] : [],
        patron: owner?.id ?? null,
        beats,
        success: [{ k: 'reward', scale: 1.25 }, ...(owner ? [{ k: 'standing' as const, faction: owner.id, delta: 2 }] : [])],
        failure: owner ? [{ k: 'standing', faction: owner.id, delta: -1 }] : [],
      };
      break;
    }
    case 'killed_npc': {
      const where = place(t.placeId);
      if (!where) return null;
      const kin = npcAt(inp.npcs.filter((n) => n.id !== t.npcId), where.id, ['local', 'innkeeper', 'shopkeeper', 'board_keeper', 'healer', 'smith']);
      if (!kin) return null;
      const gold = AMENDS_GOLD_BASE + AMENDS_GOLD_PER_DANGER * Math.max(1, inp.danger);
      const fac = t.factionId ? inp.factions.find((f) => f.id === t.factionId) : null;
      const beats: Beat[] = [
        beat('reach', `Go back to ${P(where.id)}, carefully.`, 'Not everyone there wants you dead. Some do.', { placeId: where.id }),
        beat('talk', `Find ${kin.name} and face them.`, `${kin.name} was close to the dead.`, { npcId: kin.id, placeId: where.id }),
        beat('deliver', `Pay the blood price to ${kin.name}: ${gold} gold.`, 'Old custom: coin for a life.', { npcId: kin.id, placeId: where.id, gold }),
      ];
      s = {
        ...base,
        kind: 'amends',
        deadline: inp.now + AMENDS_MS,
        goal: `Make amends for a killing at ${P(where.id)}.`,
        pitch: `Blood was spilt at ${P(where.id)}, and the kin of the dead are counting days. Pay the price before they come for you.`,
        factions: fac ? [fac.id] : [],
        patron: fac?.id ?? null,
        beats,
        success: [{ k: 'reward', scale: 0.5 }, ...(fac ? [{ k: 'standing' as const, faction: fac.id, delta: 2 }] : []), { k: 'disposition', npcId: kin.id, delta: 1 }],
        failure: fac ? [{ k: 'standing', faction: fac.id, delta: -1 }] : [{ k: 'disposition', npcId: kin.id, delta: -1 }],
      };
      break;
    }
    case 'raid':
    case 'band_broken': {
      const burnt = place(t.k === 'raid' ? t.placeId : t.targetPlaceId);
      const lair = place(t.originPlaceId);
      if (!burnt || !lair) return null;
      const foe: FoeRef = { k: 'arc', placeId: lair.id, species: t.species, label: inp.speciesLabel[t.species] ?? t.species };
      const survivor = npcAt(inp.npcs, burnt.id, ['board_keeper', 'local', 'shopkeeper']);
      const owner = holder(inp.factions, burnt.id);
      const beats: Beat[] = [];
      if (survivor) beats.push(beat('talk', `Hear what ${survivor.name} saw.`, `${survivor.name} was there.`, { npcId: survivor.id, placeId: burnt.id }));
      beats.push(beat('reach', `Track them back to ${P(lair.id)}.`, 'The trail leads to where they gathered.', { placeId: lair.id }));
      beats.push(beat('defeat', `Kill the rest of them at ${P(lair.id)}.`, 'The ones who stayed behind are the worst of them.', { placeId: lair.id, foe }));
      if (beats.length < MIN_BEATS) beats.push(beat('reach', `Bring word back to ${P(burnt.id)}.`, 'They will want to know.', { placeId: burnt.id }));
      s = {
        ...base,
        kind: 'avenge',
        goal: t.k === 'raid' ? `Avenge ${P(burnt.id)}.` : `Finish what you started against the band from ${P(lair.id)}.`,
        pitch: t.k === 'raid' ? `${P(burnt.id)} burnt. The ones who did it came from ${P(lair.id)}, and some are still there.` : `You broke the band, but the nest they came from at ${P(lair.id)} is still there.`,
        factions: owner ? [owner.id] : [],
        patron: owner?.id ?? null,
        beats,
        success: [{ k: 'reward', scale: 1 }, ...(owner ? [{ k: 'standing' as const, faction: owner.id, delta: 1 }] : [])],
        failure: [],
      };
      break;
    }
    case 'hostile':
    case 'trusted': {
      const fac = inp.factions.find((f) => f.id === t.factionId);
      if (!fac || !fac.seat) return null;
      const seat = place(fac.seat);
      if (!seat) return null;
      const speaker = npcAt(inp.npcs, seat.id, ['board_keeper', 'innkeeper', 'guard', 'local']);
      if (!speaker) return null;
      if (t.k === 'hostile') {
        const gold = AMENDS_GOLD_BASE * 2 + AMENDS_GOLD_PER_DANGER * Math.max(1, inp.danger);
        s = {
          ...base,
          kind: 'peace',
          goal: `Make peace with ${fac.name}.`,
          pitch: `${fac.name} want you gone. There is a way back, if you can stomach it.`,
          factions: [fac.id],
          patron: fac.id,
          beats: [
            beat('reach', `Go to ${P(seat.id)} under a white rag.`, 'Walk in slowly.', { placeId: seat.id }),
            beat('talk', `Ask ${speaker.name} for terms.`, `${speaker.name} speaks for them.`, { npcId: speaker.id, placeId: seat.id }),
            beat('deliver', `Pay what they ask: ${gold} gold.`, 'Coin buys forgetting.', { npcId: speaker.id, placeId: seat.id, gold }),
          ],
          success: [{ k: 'standing', faction: fac.id, delta: 2 }],
          failure: [],
        };
      } else {
        // Trusted: the faction's own work. A rival's holding, or a lair, to deal with.
        const enemy = inp.factions.find((f) => f.id !== fac.id && f.holdings.length > 0 && f.standing <= 0);
        const lairPlace = enemy ? inp.places.find((p) => enemy.holdings.includes(p.id) && LAIR.has(p.kind)) : inp.places.find((p) => LAIR.has(p.kind));
        if (!lairPlace) return null;
        const foe = arcFoe(lairPlace.id);
        if (!foe) return null;
        s = {
          ...base,
          kind: 'favour',
          goal: `Do ${fac.name} a service at ${P(lairPlace.id)}.`,
          pitch: `${fac.name} trust you now, and they have work they cannot be seen doing themselves.`,
          factions: enemy ? [fac.id, enemy.id] : [fac.id],
          patron: fac.id,
          beats: [
            beat('talk', `Hear ${speaker.name} out at ${P(seat.id)}.`, `${speaker.name} speaks for ${fac.name}.`, { npcId: speaker.id, placeId: seat.id }),
            beat('reach', `Go to ${P(lairPlace.id)}.`, 'Follow the lead on your map.', { placeId: lairPlace.id }),
            beat('defeat', `Deal with whoever holds ${P(lairPlace.id)}.`, 'Leave nobody to talk.', { placeId: lairPlace.id, foe }),
            beat('choice', `Decide who gets ${P(lairPlace.id)} now.`, 'You could hand it over, or let it go to ruin.', {
              placeId: lairPlace.id,
              options: [
                { id: 'give', label: `Give it to ${fac.name}`, effects: [{ k: 'holding', placeId: lairPlace.id, faction: fac.id }] },
                { id: 'ruin', label: 'Let it go to ruin', effects: [{ k: 'holding', placeId: lairPlace.id, faction: null }] },
              ],
            }),
          ],
          success: [{ k: 'reward', scale: 1.25 }, { k: 'standing', faction: fac.id, delta: 1 }, ...(enemy ? [{ k: 'standing' as const, faction: enemy.id, delta: -1 }] : [])],
          failure: [{ k: 'standing', faction: fac.id, delta: -1 }],
        };
      }
      break;
    }
  }
  if (!s || s.beats.length < MIN_BEATS || s.beats.length > MAX_BEATS) return null;
  return s;
}

/**
 * What an arc is, in engine words only (for chronicle facts and leads, which
 * must never quote the planner's text): its kind, and its place or faction.
 */
export function arcLabel(kind: GoalKind, place: string | null, faction: string | null): string {
  const p = place ? `{place:${place}}` : 'a place nearby';
  const f = faction ?? 'their patrons';
  switch (kind) {
    case 'clear':
      return `the clearing of ${p}`;
    case 'recover':
      return `the search at ${p}`;
    case 'errand':
      return `an errand at ${p}`;
    case 'defend':
      return `the defence of ${p}`;
    case 'avenge':
      return `vengeance for ${p}`;
    case 'amends':
      return `amends for a killing at ${p}`;
    case 'favour':
      return `work for ${f}`;
    case 'peace':
      return `making peace with ${f}`;
  }
}

/** The first place a seed's goal names: the arc's anchor. */
export function anchorOf(seed: { goal: string; beats: readonly Beat[] }): string | null {
  return /\{place:([^}]+)\}/.exec(seed.goal)?.[1] ?? seed.beats.find((b) => b.placeId)?.placeId ?? null;
}

/** A board's posting: the nearest undone thing worth doing (a dungeon, a lair or a site) in the region, chosen per board and day. */
function pickTarget(inp: SeedInput, h: number, from: PlaceCand | null): PlaceCand | null {
  if (!from) return null;
  const options = inp.places
    .filter((p) => p.id !== from.id && (p.kind === 'dungeon' || LAIR.has(p.kind) || SITE_FIND.has(p.kind)))
    .sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y))
    .slice(0, 4);
  return options.length ? options[h % options.length] : null;
}

/** The per-player key of an offer: what it is about, so it is never offered to one player twice. */
export function triggerKey(t: Trigger): string {
  switch (t.k) {
    case 'lead':
      return `lead:${t.leadId}`;
    case 'board':
      return `board:${t.placeId}:${t.day}`;
    case 'band':
      return `band:${t.bandId}`;
    case 'killed_npc':
      return `killed:${t.npcId}`;
    case 'raid':
      return `raid:${t.raidId}`;
    case 'band_broken':
      return `broken:${t.bandId}`;
    case 'hostile':
      return `hostile:${t.factionId}`;
    case 'trusted':
      return `trusted:${t.factionId}`;
  }
}

// ---------------------------------------------------------------------------
// Effects and rewards.

export interface EffectCands {
  factions: ReadonlySet<string>;
  npcs: ReadonlySet<number>;
  places: ReadonlySet<string>;
}

/** An effect the engine will apply: a known kind, real ids, small numbers. Anything else is dropped. */
export function validEffect(e: unknown, c: EffectCands): e is Effect {
  if (!e || typeof e !== 'object') return false;
  const x = e as Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  switch (x.k) {
    case 'standing':
      return typeof x.faction === 'string' && c.factions.has(x.faction) && int(x.delta, -2, 2) && x.delta !== 0;
    case 'reward':
      return typeof x.scale === 'number' && x.scale >= 0.25 && x.scale <= 1.5;
    case 'disposition':
      return typeof x.npcId === 'number' && c.npcs.has(x.npcId) && int(x.delta, -1, 1) && x.delta !== 0;
    case 'lead':
      return typeof x.placeId === 'string' && c.places.has(x.placeId);
    case 'holding':
      return typeof x.placeId === 'string' && c.places.has(x.placeId) && (x.faction === null || (typeof x.faction === 'string' && c.factions.has(x.faction)));
    default:
      return false;
  }
}

/** An arc's reward for one member, from the engine's tables, scaled by their level and capped. */
export function arcReward(level: number, danger: number, beats: number, scale: number): { gold: number; xp: number; item: boolean } {
  const s = Math.max(0.25, Math.min(1.5, scale));
  const lv = Math.max(1, Math.min(10, Math.floor(level)));
  const gold = Math.min(ARC_GOLD_MAX, Math.round((ARC_GOLD_BASE + ARC_GOLD_PER_LEVEL * lv + ARC_GOLD_PER_DANGER * Math.max(1, danger)) * s));
  const xp = Math.min(ARC_XP_MAX, Math.round((ARC_XP_BASE + ARC_XP_PER_LEVEL * lv + ARC_XP_PER_BEAT * Math.max(MIN_BEATS, Math.min(MAX_BEATS, beats))) * s));
  return { gold, xp, item: s >= 1 };
}

// ---------------------------------------------------------------------------
// Progress: the engine's events, matched against the current beat only.

export type ArcEvent =
  | { k: 'arrive'; placeId: string }
  | { k: 'talk'; npcId: number }
  | { k: 'deliver'; npcId: number; gold: number; hasRelic: boolean }
  | { k: 'won'; band: number | null; bossAt: string | null; guardianAt: string | null; arcFoe: { arcId: number; beat: number } | null; arcId: number }
  | { k: 'band_gone'; bandId: number; status: 'killed' | 'raided' }
  | { k: 'choice'; choice: string }
  | { k: 'time'; now: number };

/**
 * Whether an event completes this beat. A reach completes on arriving; find
 * completes on arriving at the site (the engine then hands over the relic); a
 * talk on talking to that NPC (the DM's arc_beat tool, or a template talk); a
 * deliver on talking to that NPC with the gold or the relic in hand; a defeat
 * on winning that fight (a band also counts once it is broken by anyone); a
 * choice on picking a listed option; a hold once its time has come with a
 * member having been there.
 */
export function beatDone(b: Beat, ev: ArcEvent, beatIndex: number): boolean {
  if (b.doneAt !== null) return false;
  switch (b.kind) {
    case 'reach':
    case 'find':
      return ev.k === 'arrive' && ev.placeId === b.placeId;
    case 'talk':
      return ev.k === 'talk' && ev.npcId === b.npcId;
    case 'deliver':
      return ev.k === 'deliver' && ev.npcId === b.npcId && (b.relic ? ev.hasRelic : ev.gold >= (b.gold ?? 0));
    case 'choice':
      return ev.k === 'choice' && (b.options ?? []).some((o) => o.id === ev.choice);
    case 'hold':
      return ev.k === 'time' && b.until !== null && ev.now >= b.until && b.reached;
    case 'defeat': {
      const f = b.foe;
      if (!f) return false;
      if (f.k === 'band') return (ev.k === 'won' && ev.band === f.bandId) || (ev.k === 'band_gone' && ev.bandId === f.bandId && ev.status === 'killed');
      if (ev.k !== 'won') return false;
      if (f.k === 'boss') return ev.bossAt === f.placeId;
      if (f.k === 'guardian') return ev.guardianAt === f.placeId;
      return ev.arcFoe !== null && ev.arcFoe.arcId === ev.arcId && ev.arcFoe.beat === beatIndex;
    }
  }
}

/** A band beat that can no longer be done: the band raided its mark. The arc fails. */
export function beatLost(b: Beat, ev: ArcEvent): boolean {
  return b.kind === 'defeat' && b.foe?.k === 'band' && ev.k === 'band_gone' && ev.bandId === b.foe.bandId && ev.status === 'raided';
}

/** What a lazy look at the clock does to an arc: an offer runs out; an active arc's deadline passes. */
export function dueStatus(a: { status: ArcStatus; deadline: number | null; offerExpires: number | null }, now: number): 'expired' | 'failed' | null {
  if (a.status === 'offered' && a.offerExpires !== null && now >= a.offerExpires) return 'expired';
  if (a.status === 'offered' && a.deadline !== null && now >= a.deadline) return 'expired';
  if (a.status === 'active' && a.deadline !== null && now >= a.deadline) return 'failed';
  return null;
}

/**
 * Abandoned arcs resolve themselves off screen (spec 6.3: someone else got
 * there first). Rules-picked from the arc's id: a stable outcome, plain data
 * that phase 4b's world tick can take over later.
 */
export function abandonOutcome(seed: number, arcId: number, goal: GoalKind): { result: 'others_succeeded' | 'went_bad'; text: string } {
  const h = hashStr(`${seed}:abandon:${arcId}`);
  const good = h % 2 === 0;
  const lines: Record<GoalKind, [string, string]> = {
    clear: ['Someone else got there first and finished it.', 'Nobody finished it, and it got worse.'],
    recover: ['Someone else found it first.', 'Whatever was hidden there is gone for good.'],
    errand: ['Someone else lent a hand in the end.', 'Nobody came, and they managed badly.'],
    defend: ['Others stood with them in the end.', 'Nobody came.'],
    avenge: ['Others took the revenge.', 'The killers went unpunished.'],
    amends: ['The kin let it lie, for now.', 'The kin did not forget.'],
    favour: ['They found someone else for the work.', 'The work was never done.'],
    peace: ['Time did some of the forgetting.', 'They did not forget.'],
  };
  return { result: good ? 'others_succeeded' : 'went_bad', text: lines[goal][good ? 0 : 1] };
}

// ---------------------------------------------------------------------------
// The planner's reply (Opus at accept): only rewording and a few added beats
// chosen from the candidates. validatePlan refuses anything else whole.

export interface PlanCands {
  places: ReadonlyMap<string, PlaceCand>;
  npcs: ReadonlyMap<number, NpcCand>;
  foes: ReadonlyMap<string, FoeRef>;
}

export interface Plan {
  goal: string;
  beats: Beat[];
}

/** JSON schema for the planner (structured output). Every field required; unused ones are null. */
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['goal', 'beats'],
  properties: {
    goal: { type: 'string' },
    beats: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['seed_beat', 'kind', 'place_id', 'npc_id', 'foe_id', 'options', 'text', 'clue'],
        properties: {
          seed_beat: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
          kind: { anyOf: [{ type: 'string', enum: ['reach', 'talk', 'defeat', 'find', 'choice'] }, { type: 'null' }] },
          place_id: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          npc_id: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
          foe_id: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          options: {
            anyOf: [
              { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'label'], properties: { id: { type: 'string' }, label: { type: 'string' } } } },
              { type: 'null' },
            ],
          },
          text: { type: 'string' },
          clue: { type: 'string' },
        },
      },
    },
  },
} as const;

const OPTION_ID = /^[a-z][a-z_]{0,15}$/;

/**
 * Checks a plan against the seed and the candidates. Every seed beat must
 * appear once, in the seed's order (its kind and targets are the engine's and
 * cannot change); new beats may only be reach, talk, find, defeat or choice,
 * with targets from the candidates; 3 to 6 beats in all; every text cleaned.
 * Returns the plan, or the reason it was refused (the caller retries once,
 * then uses the seed's own template text).
 */
export function validatePlan(raw: unknown, seed: ArcSeed, cands: PlanCands, clean: (t: unknown, max: number) => string | null): { ok: true; plan: Plan } | { ok: false; why: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, why: 'not an object' };
  const r = raw as Record<string, unknown>;
  const goal = clean(r.goal, 160);
  if (!goal) return { ok: false, why: 'no goal' };
  if (!Array.isArray(r.beats)) return { ok: false, why: 'no beats' };
  if (r.beats.length < MIN_BEATS || r.beats.length > MAX_BEATS) return { ok: false, why: `${r.beats.length} beats` };
  const beats: Beat[] = [];
  let nextSeed = 0;
  for (const item of r.beats) {
    if (!item || typeof item !== 'object') return { ok: false, why: 'a beat is not an object' };
    const b = item as Record<string, unknown>;
    const text = clean(b.text, 200);
    const clue = clean(b.clue, 160);
    if (!text || !clue) return { ok: false, why: 'a beat without text or clue' };
    if (b.seed_beat !== null && b.seed_beat !== undefined) {
      if (b.seed_beat !== nextSeed) return { ok: false, why: `seed beat ${String(b.seed_beat)} out of order` };
      beats.push({ ...seed.beats[nextSeed], text, clue });
      nextSeed++;
      continue;
    }
    const kind = b.kind;
    const base: Beat = { kind: 'reach', placeId: null, npcId: null, foe: null, gold: null, relic: false, options: null, until: null, text, clue, doneAt: null, choice: null, reached: false };
    if (kind === 'reach' || kind === 'find') {
      const p = typeof b.place_id === 'string' ? cands.places.get(b.place_id) : undefined;
      if (!p) return { ok: false, why: `place ${String(b.place_id)} is not a candidate` };
      if (kind === 'find' && !SITE_FIND.has(p.kind)) return { ok: false, why: `nothing to find at a ${p.kind}` };
      beats.push({ ...base, kind, placeId: p.id });
    } else if (kind === 'talk') {
      const n = typeof b.npc_id === 'number' ? cands.npcs.get(b.npc_id) : undefined;
      if (!n) return { ok: false, why: `npc ${String(b.npc_id)} is not a candidate` };
      beats.push({ ...base, kind, npcId: n.id, placeId: n.placeId });
    } else if (kind === 'defeat') {
      const f = typeof b.foe_id === 'string' ? cands.foes.get(b.foe_id) : undefined;
      if (!f) return { ok: false, why: `foe ${String(b.foe_id)} is not a candidate` };
      beats.push({ ...base, kind, foe: f, placeId: f.k === 'band' ? null : f.placeId });
    } else if (kind === 'choice') {
      if (!Array.isArray(b.options) || b.options.length < 2 || b.options.length > 3) return { ok: false, why: 'a choice needs 2 or 3 options' };
      const opts: ChoiceOption[] = [];
      for (const o of b.options) {
        const id = (o as { id?: unknown })?.id;
        const label = clean((o as { label?: unknown })?.label, 60);
        if (typeof id !== 'string' || !OPTION_ID.test(id) || !label || opts.some((x) => x.id === id)) return { ok: false, why: 'a bad option' };
        opts.push({ id, label, effects: [] });
      }
      beats.push({ ...base, kind, options: opts });
    } else return { ok: false, why: `kind ${String(kind)}` };
  }
  if (nextSeed !== seed.beats.length) return { ok: false, why: 'seed beats missing' };
  return { ok: true, plan: { goal, beats } };
}

/**
 * The foes the planner may add a beat for: the ones the engine would place at
 * the region's lairs for this arc. The seed's own foes are not offered again
 * (they are already its beats).
 */
export function planFoes(seed: ArcSeed, places: readonly PlaceCand[], species: string | null, label: string): Map<string, FoeRef> {
  const out = new Map<string, FoeRef>();
  const used = new Set(seed.beats.filter((b) => b.foe).map((b) => foeId(b.foe as FoeRef)));
  if (species) for (const p of places) if (LAIR.has(p.kind) && !used.has(`arc:${p.id}`)) out.set(`arc:${p.id}`, { k: 'arc', placeId: p.id, species, label });
  return out;
}
