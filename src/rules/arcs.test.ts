// Phase 4a: arcs (pure rules): offer seeds from real ids only, the planner's
// reply validated against the candidates, each kind of beat detected, the
// deadline with an injected clock, abandoning, and rewards.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cleanProse } from '../ai/validate.ts';
import {
  ARC_GOLD_MAX,
  ARC_OFFER_MS,
  ARC_XP_MAX,
  MAX_BEATS,
  MIN_BEATS,
  abandonOutcome,
  arcReward,
  beatDone,
  beatLost,
  dueStatus,
  foeId,
  planFoes,
  seedArc,
  validEffect,
  validatePlan,
} from './arcs.ts';
import type { ArcSeed, Beat, FactionCand, NpcCand, PlaceCand, SeedInput, Trigger } from './arcs.ts';

const NOW = Date.parse('2026-12-07T12:00:00Z');

const PLACES: PlaceCand[] = [
  { id: '0_0_p0', kind: 'settlement', name: 'Brackwell', discovered: true, x: 0, y: 0 },
  { id: '0_0_p1', kind: 'dungeon', name: 'The Drowned Barrow', discovered: false, x: 60, y: 10 },
  { id: '0_0_s1', kind: 'camp', name: 'Hunters’ Camp', discovered: true, x: 30, y: -20 },
  { id: '0_0_s2', kind: 'stones', name: 'The Grey Ring', discovered: false, x: -40, y: 40 },
  { id: '0_0_s3', kind: 'hamlet', name: 'Ashcote', discovered: true, x: 80, y: 80 },
  { id: '0_0_s4', kind: 'cave', name: 'Black Cave', discovered: false, x: -70, y: -10 },
];
const NPCS: NpcCand[] = [
  { id: 1, placeId: '0_0_p0', name: 'Maud Hale', role: 'board_keeper' },
  { id: 2, placeId: '0_0_p0', name: 'Osric Pike', role: 'innkeeper' },
  { id: 3, placeId: '0_0_s3', name: 'Agna Reeve', role: 'board_keeper' },
  { id: 4, placeId: '0_0_s3', name: 'Ivo Cobb', role: 'local' },
  { id: 5, placeId: '0_0_s1', name: 'Gorm Rook', role: 'local' },
];
const FACTIONS: FactionCand[] = [
  { id: '0_0_f0', kind: 'lord', name: 'The House of Orme', seat: '0_0_p0', holdings: ['0_0_p0', '0_0_s3'], standing: 0 },
  { id: '0_0_f1', kind: 'bandits', name: 'The Red Hands', seat: '0_0_s1', holdings: ['0_0_s1', '0_0_s4'], standing: 0 },
];

function input(trigger: Trigger, o: Partial<SeedInput> = {}): SeedInput {
  return { seed: 7, trigger, rx: 0, ry: 0, now: NOW, danger: 2, places: PLACES, npcs: NPCS, factions: FACTIONS, species: ['wolves', 'bandits'], speciesLabel: { wolves: 'wolves', bandits: 'bandits' }, ...o };
}

const TRIGGERS: Trigger[] = [
  { k: 'lead', placeId: '0_0_p1', giverNpcId: 1, leadId: 1 },
  { k: 'lead', placeId: '0_0_s1', giverNpcId: 2, leadId: 2 },
  { k: 'lead', placeId: '0_0_s2', giverNpcId: 1, leadId: 3 },
  { k: 'lead', placeId: '0_0_s3', giverNpcId: 1, leadId: 4 },
  { k: 'board', placeId: '0_0_p0', day: 20429 },
  { k: 'band', bandId: 9, targetPlaceId: '0_0_s3', originPlaceId: '0_0_s4', eta: NOW + 36 * 3_600_000, species: 'goblins' },
  { k: 'killed_npc', npcId: 4, placeId: '0_0_s3', factionId: '0_0_f0' },
  { k: 'raid', raidId: 5, placeId: '0_0_s3', originPlaceId: '0_0_s4', species: 'goblins' },
  { k: 'band_broken', bandId: 9, targetPlaceId: '0_0_s3', originPlaceId: '0_0_s4', species: 'goblins' },
  { k: 'hostile', factionId: '0_0_f1' },
  { k: 'trusted', factionId: '0_0_f0' },
];

function idsOf(s: ArcSeed): { places: string[]; npcs: number[]; factions: string[] } {
  const places: string[] = [];
  const npcs: number[] = [];
  const factions = [...s.factions, ...(s.patron ? [s.patron] : [])];
  for (const b of s.beats) {
    if (b.placeId) places.push(b.placeId);
    if (b.npcId !== null) npcs.push(b.npcId);
    if (b.foe && b.foe.k !== 'band') places.push(b.foe.placeId);
    for (const o of b.options ?? []) for (const e of o.effects) collect(e);
  }
  function collect(e: ArcSeed['success'][number]): void {
    if (e.k === 'standing') factions.push(e.faction);
    if (e.k === 'disposition') npcs.push(e.npcId);
    if (e.k === 'lead') places.push(e.placeId);
    if (e.k === 'holding') {
      places.push(e.placeId);
      if (e.faction) factions.push(e.faction);
    }
  }
  for (const e of [...s.success, ...s.failure]) collect(e);
  for (const m of [...s.goal.matchAll(/\{place:([^}]+)\}/g), ...s.pitch.matchAll(/\{place:([^}]+)\}/g)]) places.push(m[1]);
  return { places, npcs, factions };
}

describe('offer seeds', () => {
  test('every kind of trigger makes a seed of 3 to 6 beats from real ids only', () => {
    const kinds = new Set<string>();
    for (const t of TRIGGERS) {
      const s = seedArc(input(t));
      assert.ok(s, `a seed for ${t.k}`);
      kinds.add(s.kind);
      assert.ok(s.beats.length >= MIN_BEATS && s.beats.length <= MAX_BEATS, `${t.k}: ${s.beats.length} beats`);
      const ids = idsOf(s);
      for (const p of ids.places) assert.ok(PLACES.some((x) => x.id === p), `${t.k}: place ${p} is real`);
      for (const n of ids.npcs) assert.ok(NPCS.some((x) => x.id === n), `${t.k}: npc ${n} is real`);
      for (const f of ids.factions) assert.ok(FACTIONS.some((x) => x.id === f), `${t.k}: faction ${f} is real`);
      const cands = { factions: new Set(FACTIONS.map((f) => f.id)), npcs: new Set(NPCS.map((n) => n.id)), places: new Set(PLACES.map((p) => p.id)) };
      for (const e of [...s.success, ...s.failure]) assert.ok(validEffect(e, cands), `${t.k}: effect ${JSON.stringify(e)}`);
      assert.ok(!/[—]/.test(s.goal + s.pitch + s.beats.map((b) => b.text + b.clue).join('')), 'no em dashes');
    }
    assert.deepEqual([...kinds].sort(), ['amends', 'avenge', 'clear', 'defend', 'errand', 'favour', 'peace', 'recover']);
  });

  test('phase 4b: pitches read as English with any place name ("nesting at", never "made a nest of Ruins of ...")', () => {
    const pitches = TRIGGERS.map((t) => seedArc(input(t))?.pitch ?? '');
    assert.ok(pitches.every((p) => !/nest of/.test(p)));
    assert.ok(pitches.some((p) => /^Something is nesting at \{place:[^}]+\}, and it is bleeding the roads\.$/.test(p)), pitches.join(' | '));
  });

  test('deadlines: a band’s ETA, a killing’s amends; most arcs wait', () => {
    assert.equal(seedArc(input(TRIGGERS[5]))?.deadline, NOW + 36 * 3_600_000);
    assert.ok((seedArc(input(TRIGGERS[6]))?.deadline ?? 0) > NOW);
    assert.equal(seedArc(input(TRIGGERS[0]))?.deadline, null);
    assert.equal(seedArc(input(TRIGGERS[3]))?.deadline, null);
  });

  test('nothing to offer without real targets (an unknown place, a faction with no seat, no NPC to talk to)', () => {
    assert.equal(seedArc(input({ k: 'lead', placeId: 'nowhere', giverNpcId: null, leadId: 9 })), null);
    assert.equal(seedArc(input({ k: 'trusted', factionId: 'no_such' })), null);
    assert.equal(seedArc(input({ k: 'killed_npc', npcId: 4, placeId: '0_0_s3', factionId: null }, { npcs: [NPCS[3]] })), null, 'no kin left alive');
  });

  test('the same trigger gives the same seed (deterministic), keyed so it is offered once per player', () => {
    assert.deepEqual(seedArc(input(TRIGGERS[2])), seedArc(input(TRIGGERS[2])));
    assert.equal(seedArc(input(TRIGGERS[0]))?.key, 'lead:1');
    assert.equal(seedArc(input(TRIGGERS[5]))?.key, 'band:9');
  });
});

describe('the planner’s reply', () => {
  const seed = seedArc(input(TRIGGERS[1])) as ArcSeed;
  const cands = {
    places: new Map(PLACES.map((p) => [p.id, p])),
    npcs: new Map(NPCS.map((n) => [n.id, n])),
    foes: planFoes(seed, PLACES, 'wolves', 'wolves'),
  };
  const ok = (extra: Array<Record<string, unknown>> = []) => ({
    goal: 'Burn the Red Hands out of the camp.',
    beats: [
      ...extra,
      ...seed.beats.map((_, i) => ({ seed_beat: i, kind: null, place_id: null, npc_id: null, foe_id: null, options: null, text: `Step ${i}.`, clue: `Clue ${i}.` })),
    ],
  });

  test('a good plan keeps every seed beat (kind and targets) and may add beats from the candidates', () => {
    const r = validatePlan(ok([{ seed_beat: null, kind: 'talk', place_id: null, npc_id: 3, foe_id: null, options: null, text: 'Ask Agna.', clue: 'She saw them.' }]), seed, cands, cleanProse);
    assert.ok(r.ok, r.ok ? '' : r.why);
    assert.equal(r.plan.beats.length, seed.beats.length + 1);
    assert.equal(r.plan.beats[0].npcId, 3);
    for (let i = 0; i < seed.beats.length; i++) {
      const pb: Beat = r.plan.beats[i + 1];
      assert.equal(pb.kind, seed.beats[i].kind);
      assert.equal(pb.placeId, seed.beats[i].placeId);
      assert.deepEqual(pb.foe, seed.beats[i].foe);
      assert.equal(pb.text, `Step ${i}.`);
    }
  });

  test('rejects ids that are not in the candidate list, and every other bad shape', () => {
    const bad: Array<[string, unknown]> = [
      ['unknown npc', ok([{ seed_beat: null, kind: 'talk', place_id: null, npc_id: 999, foe_id: null, options: null, text: 'x', clue: 'y' }])],
      ['unknown place', ok([{ seed_beat: null, kind: 'reach', place_id: '5_5_p0', npc_id: null, foe_id: null, options: null, text: 'x', clue: 'y' }])],
      ['unknown foe', ok([{ seed_beat: null, kind: 'defeat', place_id: null, npc_id: null, foe_id: 'band:77', options: null, text: 'x', clue: 'y' }])],
      ['a seed foe twice', ok([{ seed_beat: null, kind: 'defeat', place_id: null, npc_id: null, foe_id: foeId(seed.beats.find((b) => b.foe)?.foe as never), options: null, text: 'x', clue: 'y' }])],
      ['find at a settlement', ok([{ seed_beat: null, kind: 'find', place_id: '0_0_p0', npc_id: null, foe_id: null, options: null, text: 'x', clue: 'y' }])],
      ['a hold the seed did not have', ok([{ seed_beat: null, kind: 'hold', place_id: '0_0_p0', npc_id: null, foe_id: null, options: null, text: 'x', clue: 'y' }])],
      ['a one-option choice', ok([{ seed_beat: null, kind: 'choice', place_id: null, npc_id: null, foe_id: null, options: [{ id: 'a', label: 'A' }], text: 'x', clue: 'y' }])],
      ['seed beats out of order', { goal: 'g', beats: [...ok().beats].reverse() }],
      ['a seed beat missing', { goal: 'g', beats: ok().beats.slice(1) }],
      ['too many beats', ok(Array.from({ length: 5 }, () => ({ seed_beat: null, kind: 'talk', place_id: null, npc_id: 3, foe_id: null, options: null, text: 'x', clue: 'y' })))],
      ['no goal', { ...ok(), goal: '' }],
      ['not an object', 'beats'],
    ];
    for (const [why, raw] of bad) assert.equal(validatePlan(raw, seed, cands, cleanProse).ok, false, why);
  });
});

function b(kind: Beat['kind'], o: Partial<Beat> = {}): Beat {
  return { kind, placeId: null, npcId: null, foe: null, gold: null, relic: false, options: null, until: null, text: '', clue: '', doneAt: null, choice: null, reached: false, ...o };
}

describe('beat detection', () => {
  const won = (o: Partial<{ band: number | null; bossAt: string | null; guardianAt: string | null; arcFoe: { arcId: number; beat: number } | null }>) => ({ k: 'won' as const, band: null, bossAt: null, guardianAt: null, arcFoe: null, arcId: 5, ...o });

  test('reach and find: arriving at that place', () => {
    assert.equal(beatDone(b('reach', { placeId: 'p' }), { k: 'arrive', placeId: 'p' }, 0), true);
    assert.equal(beatDone(b('reach', { placeId: 'p' }), { k: 'arrive', placeId: 'q' }, 0), false);
    assert.equal(beatDone(b('find', { placeId: 'p' }), { k: 'arrive', placeId: 'p' }, 0), true);
    assert.equal(beatDone(b('reach', { placeId: 'p', doneAt: 1 }), { k: 'arrive', placeId: 'p' }, 0), false, 'never twice');
  });

  test('talk: that NPC; deliver: that NPC with the gold or the relic', () => {
    assert.equal(beatDone(b('talk', { npcId: 4 }), { k: 'talk', npcId: 4 }, 0), true);
    assert.equal(beatDone(b('talk', { npcId: 4 }), { k: 'talk', npcId: 5 }, 0), false);
    assert.equal(beatDone(b('deliver', { npcId: 4, gold: 30 }), { k: 'deliver', npcId: 4, gold: 30, hasRelic: false }, 0), true);
    assert.equal(beatDone(b('deliver', { npcId: 4, gold: 30 }), { k: 'deliver', npcId: 4, gold: 29, hasRelic: false }, 0), false);
    assert.equal(beatDone(b('deliver', { npcId: 4, relic: true }), { k: 'deliver', npcId: 4, gold: 999, hasRelic: false }, 0), false);
    assert.equal(beatDone(b('deliver', { npcId: 4, relic: true }), { k: 'deliver', npcId: 4, gold: 0, hasRelic: true }, 0), true);
  });

  test('defeat: a band (won, or broken by anyone), a dungeon’s master, a guardian, an arc foe of this arc and beat', () => {
    const band = b('defeat', { foe: { k: 'band', bandId: 9 } });
    assert.equal(beatDone(band, won({ band: 9 }), 0), true);
    assert.equal(beatDone(band, won({ band: 8 }), 0), false);
    assert.equal(beatDone(band, { k: 'band_gone', bandId: 9, status: 'killed' }, 0), true);
    assert.equal(beatDone(band, { k: 'band_gone', bandId: 9, status: 'raided' }, 0), false);
    assert.equal(beatLost(band, { k: 'band_gone', bandId: 9, status: 'raided' }), true);
    assert.equal(beatDone(b('defeat', { foe: { k: 'boss', placeId: 'd' } }), won({ bossAt: 'd' }), 0), true);
    assert.equal(beatDone(b('defeat', { foe: { k: 'boss', placeId: 'd' } }), won({ bossAt: 'e' }), 0), false);
    assert.equal(beatDone(b('defeat', { foe: { k: 'guardian', placeId: 's' } }), won({ guardianAt: 's' }), 0), true);
    const arcFoe = b('defeat', { foe: { k: 'arc', placeId: 'c', species: 'wolves', label: 'wolves' } });
    assert.equal(beatDone(arcFoe, won({ arcFoe: { arcId: 5, beat: 2 } }), 2), true);
    assert.equal(beatDone(arcFoe, won({ arcFoe: { arcId: 6, beat: 2 } }), 2), false, 'another arc’s foe');
    assert.equal(beatDone(arcFoe, won({ arcFoe: { arcId: 5, beat: 1 } }), 2), false, 'another beat');
  });

  test('choice: a listed option only; hold: its time come, with a member there', () => {
    const c = b('choice', { options: [{ id: 'spare', label: 'Spare', effects: [] }, { id: 'kill', label: 'Kill', effects: [] }] });
    assert.equal(beatDone(c, { k: 'choice', choice: 'spare' }, 0), true);
    assert.equal(beatDone(c, { k: 'choice', choice: 'burn' }, 0), false);
    const hold = b('hold', { placeId: 'p', until: NOW + 1000 });
    assert.equal(beatDone(hold, { k: 'time', now: NOW + 2000 }, 0), false, 'nobody was there');
    assert.equal(beatDone({ ...hold, reached: true }, { k: 'time', now: NOW + 999 }, 0), false, 'not yet');
    assert.equal(beatDone({ ...hold, reached: true }, { k: 'time', now: NOW + 1000 }, 0), true);
  });
});

describe('the clock, abandoning and rewards', () => {
  test('an offer runs out; an active arc fails at its deadline; neither before', () => {
    assert.equal(dueStatus({ status: 'offered', deadline: null, offerExpires: NOW + ARC_OFFER_MS }, NOW + ARC_OFFER_MS - 1), null);
    assert.equal(dueStatus({ status: 'offered', deadline: null, offerExpires: NOW + ARC_OFFER_MS }, NOW + ARC_OFFER_MS), 'expired');
    assert.equal(dueStatus({ status: 'offered', deadline: NOW + 10, offerExpires: NOW + ARC_OFFER_MS }, NOW + 10), 'expired', 'an offer whose deadline passed is gone');
    assert.equal(dueStatus({ status: 'active', deadline: NOW + 10, offerExpires: null }, NOW + 9), null);
    assert.equal(dueStatus({ status: 'active', deadline: NOW + 10, offerExpires: null }, NOW + 10), 'failed');
    assert.equal(dueStatus({ status: 'active', deadline: null, offerExpires: null }, NOW + 1e12), null, 'most arcs wait for the player');
    assert.equal(dueStatus({ status: 'done', deadline: NOW, offerExpires: null }, NOW + 1e9), null);
  });

  test('abandoning resolves by the rules: stable for an arc, both outcomes occur', () => {
    assert.deepEqual(abandonOutcome(7, 12, 'clear'), abandonOutcome(7, 12, 'clear'));
    const results = new Set(Array.from({ length: 20 }, (_, i) => abandonOutcome(7, i, 'recover').result));
    assert.deepEqual([...results].sort(), ['others_succeeded', 'went_bad']);
  });

  test('rewards scale with level and are capped', () => {
    const l1 = arcReward(1, 1, 4, 1);
    const l5 = arcReward(5, 1, 4, 1);
    assert.ok(l5.gold > l1.gold && l5.xp > l1.xp);
    const top = arcReward(10, 10, 6, 1.5);
    assert.ok(top.gold <= ARC_GOLD_MAX && top.xp <= ARC_XP_MAX);
    assert.equal(arcReward(3, 2, 3, 0.5).item, false);
    assert.equal(arcReward(3, 2, 3, 1).item, true);
    assert.deepEqual(arcReward(99, 2, 99, 99), arcReward(10, 2, 6, 1.5), 'out-of-range inputs are clamped');
  });
});
