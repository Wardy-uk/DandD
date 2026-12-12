// Phase 5c: the seed's schema, the validator (each failure code), the
// normalised form (ids only, no prose), route conditions and step timing.
// Invented fixtures only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanProse, validName } from '../ai/validate.ts';
import { proofSeed, proofTexts } from '../server/mystery-fixture.ts';
import { GAME_DAY_MS } from './clock.ts';
import { SEED_SCHEMA, condHolds, condKey, nextStageReached, normalise, stepDueAt, validateSeed } from './mysteries.ts';
import type { MysterySeed, RouteState, SeedCands } from './mysteries.ts';

// A region: the start town T, the hamlet H, a cave, a ruin and a farmstead.
const CANDS: SeedCands = {
  settlements: new Map([
    ['T', { id: 'T', start: true }],
    ['H', { id: 'H', start: false }],
  ]),
  places: new Map([
    ['T', { id: 'T', kind: 'settlement', start: true }],
    ['H', { id: 'H', kind: 'hamlet', start: false }],
    ['C', { id: 'C', kind: 'cave', start: false }],
    ['R', { id: 'R', kind: 'ruin', start: false }],
    ['F', { id: 'F', kind: 'farmstead', start: false }],
  ]),
  npcs: new Map([
    [1, { id: 1, placeId: 'T', given: 'Bram', protected: true }],
    [2, { id: 2, placeId: 'H', given: 'Odo', protected: true }],
    [3, { id: 3, placeId: 'H', given: 'Wenna', protected: false }],
  ]),
  species: new Set(['wolves', 'cultists']),
};

type Seed = ReturnType<typeof proofSeed> & Record<string, any>;
const base = (): Seed => structuredClone(proofSeed({ town: 'H', held: 'C', shut: 'F' })) as Seed;
const check = (s: unknown) => validateSeed(s, CANDS, cleanProse, validName);
const codes = (s: unknown): string[] => {
  const v = check(s);
  return v.ok ? [] : v.why;
};

test('the seed schema: no unions, every property required, no extra properties, no numeric or length bounds', () => {
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    for (const k of ['anyOf', 'oneOf', 'allOf', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'pattern', 'format']) assert.ok(!(k in n), `${path} has ${k}`);
    assert.ok(!Array.isArray(n.type), `${path} has a type union`);
    if (n.type === 'object') {
      assert.equal(n.additionalProperties, false, `${path} allows extra properties`);
      assert.deepEqual([...(n.required as string[])].sort(), Object.keys(n.properties as object).sort(), `${path}: every property is required`);
      for (const [k, v] of Object.entries(n.properties as object)) walk(v, `${path}.${k}`);
    }
    if (n.type === 'array') walk(n.items, `${path}[]`);
  };
  walk(SEED_SCHEMA, 'seed');
});

test('the proof scenario passes, with keys, stages and steps as written', () => {
  const v = check(base());
  assert.ok(v.ok, JSON.stringify(v));
  assert.equal(v.seed.final, 3);
  assert.equal(v.seed.stages.length, 2);
  assert.deepEqual(v.seed.stages.map((s) => s.length), [2, 2]);
  assert.deepEqual(v.seed.steps.map((s) => s.harm.k), ['npc_missing', 'ward_fails', 'place_shuts']);
  assert.equal(v.seed.resolution.k, 'npc_returned');
});

test('each failure gives its code with where, never the seed text', () => {
  const cases: Array<[string, (s: Seed) => void]> = [
    ['bad_settlement', (s) => (s.settlement_id = 'X')],
    ['start_town', (s) => (s.settlement_id = 'T')],
    ['ladder@stage2', (s) => (s.stages[0].routes = s.stages[0].routes.slice(0, 1))],
    ['orphan_secret@fact4', (s) => (s.facts[4].stage = 7)],
    ['unreachable_stage@stage2.route0', (s) => (s.facts[0].stage = 2)],
    ['protected_npc@step0', (s) => (s.escalation[0].npc = 'npc:2')],
    ['npc_not_of_settlement@step0', (s) => (s.escalation[0].npc = 'npc:1')],
    ['unknown_harm@step1', (s) => (s.escalation[1].harm = 'flood')],
    ['unknown_condition@stage3.route1', (s) => (s.stages[1].routes[1].conditions[0].kind = 'luck')],
    ['answer_missing@thread0', (s) => (s.threads[0].answer = 'nope')],
    ['not_a_clue@stage3.route0', (s) => (s.stages[1].routes[0].conditions[0].fact = 'ringer')],
    ['unknown_fact@stage3.route0', (s) => (s.stages[1].routes[0].conditions[0].fact = 'nope')],
    ['clue_without_thread@fact0', (s) => (s.facts[0].thread = '')],
    ['unknown_thread@fact0', (s) => (s.facts[0].thread = 'nope')],
    ['no_ward@step1', (s) => (s.ward = '')],
    ['danger_in_settlement@step2', (s) => Object.assign(s.escalation[2], { harm: 'danger_near', place: 'place:H', species: 'wolves' })],
    ['unknown_species@step2', (s) => Object.assign(s.escalation[2], { harm: 'danger_near', place: 'place:R', species: 'dragons' })],
    ['start_town@step2', (s) => (s.escalation[2].place = 'place:T')],
    ['unresolvable@resolution', (s) => (s.resolution.npc = 'new:tamsin')],
    ['bad_check@stage2.route1', (s) => (s.stages[0].routes[1].conditions[0].stat = 'luck')],
    ['check_nowhere@stage2.route1', (s) => (s.stages[0].routes[1].conditions[0].place = '')],
    ['empty_route@stage2.route1', (s) => (s.stages[0].routes[1].conditions = [])],
    ['unknown_place@thread1.places0', (s) => (s.threads[1].places = ['place:Q'])],
    ['unknown_npc@thread0.people0', (s) => (s.threads[0].people = ['npc:99'])],
    ['unknown_step@stage3.route1', (s) => (s.stages[1].routes[1].conditions = [{ ...s.stages[1].routes[1].conditions[0], kind: 'stage_event', step: 9 }])],
    ['name_taken@new_people0', (s) => (s.new_people[0].name = 'Wenna Moss')],
    ['no_threads', (s) => (s.threads = [])],
    ['no_glimpse@fact2', (s) => (s.facts[2].glimpse = '')],
    ['glimpse_restates@fact2', (s) => (s.facts[2].glimpse = 'something FROM the reeds rings the bell, to call people out!')],
    ['glimpse_restates@fact3', (s) => (s.facts[3].glimpse = 'Rowan’s boots')],
    ['glimpse_restates@fact4', (s) => (s.facts[4].glimpse = 'You see it: Rowan is held under the reeds past the old ford, and you shiver.')],
    ['no_stages', (s) => (s.stages = [])],
    ['bad_key@fact0', (s) => (s.facts[0].key = 'k'.repeat(33))],
    ['bad_key@fact0', (s) => (s.facts[0].key = 'has space')],
  ];
  const texts = proofTexts(base());
  for (const [code, mutate] of cases) {
    const s = base();
    mutate(s);
    const why = codes(s);
    assert.ok(why.includes(code), `${code}: got ${why.join(', ')}`);
    for (const w of why) for (const t of texts) assert.ok(!w.includes(t.slice(0, 12)), 'a code never carries seed prose');
  }
  assert.deepEqual(codes(null), ['not_an_object']);
});

test('a bare place id is that place, as a subject and as the settlement', () => {
  const s = base();
  s.settlement_id = 'place:H';
  s.hook.about = 'H';
  s.facts[0].about = 'C';
  const v = check(s);
  assert.ok(v.ok, JSON.stringify(v));
  assert.equal(v.seed.settlementId, 'H');
  assert.deepEqual(v.seed.hook.about, { k: 'place', id: 'H' });
  assert.deepEqual(v.seed.facts[0].about, { k: 'place', id: 'C' });
  const bad = base();
  bad.hook.about = 'Q';
  assert.ok(codes(bad).includes('unknown_npc@hook'), 'an unknown bare id is still refused');
});

test('normalised: ids only, no prose; conditions, routes and steps keep their shape', () => {
  const v = check(base());
  assert.ok(v.ok);
  const factIds = new Map(v.seed.facts.map((f, i) => [f.key, 100 + i]));
  const m = normalise(v.seed, {
    npc: (r) => (r.k === 'npc' ? r.id : r.key === 'tamsin' ? 50 : 51),
    fact: (k) => factIds.get(k) as number,
    thread: (k) => ({ bell: 7, rowan: 8, faces: 9 })[k] as number,
    hookFactId: 99,
    wardFactId: 98,
  });
  const json = JSON.stringify(m);
  for (const t of proofTexts(base())) assert.ok(!json.includes(t), 'no seed prose in the normalised seed');
  assert.deepEqual(m.routes[0][0], [{ k: 'clue', fact: 100 }]);
  assert.deepEqual(m.steps[0].harm, { k: 'npc_missing', npc: 51, heldAt: 'C', revealStage: 3 });
  assert.deepEqual(m.resolution, { k: 'npc_returned', npc: 51 });
  assert.equal(m.factThreads['102'], 7, 'a fact files under its thread');
  assert.equal(m.factThreads['106'], undefined, 'a link with no thread files nowhere');
  assert.deepEqual(Object.keys(m.glimpses ?? {}), ['102', '103', '104', '105', '106'], 'glimpse wording for every fact of stage 2 or later, kept outside facts');
  assert.ok(!Object.keys(m.glimpses ?? {}).includes('100'), 'none at stage 1');
});

test('each condition kind holds only when the engine says so; any one route moves a stage', () => {
  const st = (over: Partial<RouteState> = {}): RouteState => ({
    holdsClue: () => false,
    placeId: null,
    phase: 'day',
    disposition: () => 0,
    met: () => false,
    stepHappened: () => false,
    ...over,
  });
  assert.equal(condHolds({ k: 'clue', fact: 5 }, '', st({ holdsClue: (f) => f === 5 })), true);
  assert.equal(condHolds({ k: 'clue', fact: 5 }, '', st()), false);
  assert.equal(condHolds({ k: 'place_phase', placeId: 'C', phase: 'night' }, '', st({ placeId: 'C', phase: 'night' })), true);
  assert.equal(condHolds({ k: 'place_phase', placeId: 'C', phase: 'night' }, '', st({ placeId: 'C', phase: 'dusk' })), false);
  assert.equal(condHolds({ k: 'trust', npc: 3, level: 2 }, '', st({ disposition: () => 2 })), true);
  assert.equal(condHolds({ k: 'trust', npc: 3, level: 2 }, '', st({ disposition: () => 1 })), false);
  const chk = { k: 'check' as const, stat: 'wits' as const, skill: null, dc: 'normal' as const, placeId: 'H', npc: null };
  assert.equal(condHolds(chk, condKey(2, 1, 0), st({ met: (k) => k === '2.1.0' })), true);
  assert.equal(condHolds(chk, condKey(2, 0, 0), st({ met: (k) => k === '2.1.0' })), false);
  assert.equal(condHolds({ k: 'stage_event', step: 1 }, '', st({ stepHappened: (s) => s === 1 })), true);
  assert.equal(condHolds({ k: 'stage_event', step: 1 }, '', st()), false);

  const seed: MysterySeed = {
    final: 3,
    hookFactId: 1,
    wardFactId: null,
    routes: [[[{ k: 'clue', fact: 5 }], [{ k: 'trust', npc: 3, level: 1 }]], [[{ k: 'clue', fact: 6 }, { k: 'place_phase', placeId: 'C', phase: 'night' }]]],
    steps: [],
    resolution: { k: 'check_at', placeId: 'H', stat: 'wits', skill: null, dc: 'normal' },
    factThreads: {},
  };
  assert.equal(nextStageReached(seed, 1, st({ holdsClue: (f) => f === 5 })), true, 'route one');
  assert.equal(nextStageReached(seed, 1, st({ disposition: () => 1 })), true, 'route two');
  assert.equal(nextStageReached(seed, 1, st()), false);
  assert.equal(nextStageReached(seed, 2, st({ holdsClue: () => true })), false, 'every condition of a route must hold');
  assert.equal(nextStageReached(seed, 2, st({ holdsClue: () => true, placeId: 'C', phase: 'night' })), true);
  assert.equal(nextStageReached(seed, 3, st({ holdsClue: () => true })), false, 'nothing after the last stage');
  assert.equal(nextStageReached(seed, 0, st({ holdsClue: () => true })), false, 'no stage before first contact');
});

test('steps fall due at the n-th midnight or n whole game days after first contact', () => {
  const contact = 8 * 3_600_000 + 30 * 60_000; // day 1, 08:30
  assert.equal(stepDueAt({ after: 'midnights', n: 1 }, contact), GAME_DAY_MS);
  assert.equal(stepDueAt({ after: 'midnights', n: 2 }, contact), 2 * GAME_DAY_MS);
  assert.equal(stepDueAt({ after: 'game_days', n: 1 }, contact), contact + GAME_DAY_MS);
});

test('keys up to 32 characters pass (the first live seed used keys longer than 12)', () => {
  const s = base();
  const old = s.facts[0].key;
  const long = 'a_long_fact_key_of_32_characters'.slice(0, 32);
  assert.equal(long.length, 32);
  // Rename the key everywhere it is referenced, as a seed would write it.
  const swapped = JSON.parse(JSON.stringify(s).split(`"${old}"`).join(`"${long}"`));
  const v = check(swapped);
  assert.ok(v.ok, JSON.stringify(v));
});
