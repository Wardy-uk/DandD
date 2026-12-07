// Phase 3b: life on the map (pure). Temperaments decide chase, flee, guard
// and ignore; sneaking shortens a roamer's sight and a passed Stealth check
// halves it; Rangers and Notice see further; the simulation only keeps
// roamers near adventurers, and is bounded.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { makeRng } from './dice.ts';
import { LifeSim, ROAD_FOLK, SPECIES, classifyGroup, decide, groupsByKind, roamerFoes, siteGuarded, sneakBonus, spotRange, viewRange } from './life.ts';
import type { Entity, EntityKind, LifeAdv, LifeWorld, SpawnSource } from './life.ts';
import { bandGroups } from './monsters.ts';
import { ENTITY_DESPAWN, ENTITY_MAX, ENTITY_TARGET, ENTITY_TARGET_RADIUS, ENTITY_VIEW, NOTICE_VIEW_BONUS, RANGER_VIEW_BONUS } from './tuning.ts';
import { T } from '../world/tiles.ts';

/** Open grass everywhere; a road along y = 0; a town at |x|,|y| <= 3 around (100, 100). */
const OPEN: LifeWorld = {
  terrainAt: () => T.GRASS,
  isTown: (x, y) => Math.abs(x - 100) <= 3 && Math.abs(y - 100) <= 3,
  danger: () => 1,
  isRoad: (_x, y) => y === 0,
};
const NONE: SpawnSource = { guardians: () => [], bands: () => [], folkName: () => 'Someone, traveller' };

function entity(kind: EntityKind, x: number, y: number, extra: Partial<Entity> = {}): Entity {
  return { id: 1, kind, name: kind, x, y, homeX: x, homeY: y, foes: roamerFoes(makeRng(1), kind, 1), danger: 1, dirX: 1, dirY: 0, nextAt: 0, target: null, looked: new Map(), npcId: null, bandId: null, siteId: null, bornAt: 0, pausedUntil: 0, ...extra };
}

function adv(x: number, y: number, extra: Partial<LifeAdv> = {}): LifeAdv {
  return { id: 7, x, y, active: true, calm: false, sneak: 0, see: ENTITY_VIEW, ...extra };
}

const noSlip = (): boolean => false;
const slip = (): boolean => true;

describe('temperaments (Nick: wolves and bandits chase, deer flee, undead guard, big things ignore you unless close)', () => {
  test('chase: wolves that spot you come for you, and reach you', () => {
    const rng = makeRng(3);
    const e = entity('wolves', 10, 0);
    const a = adv(5, 0);
    const d = decide(rng, OPEN, e, [a], noSlip);
    assert.equal(d.k, 'move');
    if (d.k === 'move') assert.ok(Math.abs(d.x - a.x) < Math.abs(10 - a.x), 'one step closer');
    assert.equal(e.target, a.id);
    const close = entity('wolves', 6, 0);
    assert.deepEqual(decide(rng, OPEN, close, [a], noSlip), { k: 'contact', advId: a.id });
  });

  test('flee: deer bolt away from anyone they see', () => {
    const e = entity('deer', 8, 0);
    const d = decide(makeRng(4), OPEN, e, [adv(5, 0)], noSlip);
    assert.equal(d.k, 'move');
    if (d.k === 'move') assert.ok(d.x > 8, 'further away');
    assert.equal(SPECIES.deer.hostile, false);
    assert.deepEqual(roamerFoes(makeRng(1), 'deer', 1), [], 'deer never fight');
  });

  test('guard: the restless dead come for you near their spot, and go back to it when you leave', () => {
    const e = entity('undead', 20, 20);
    const near = decide(makeRng(5), OPEN, e, [adv(24, 20)], noSlip);
    assert.equal(near.k, 'move');
    // Far from their spot: they will not follow.
    const away = entity('undead', 24, 20, { homeX: 20, homeY: 20 });
    const d = decide(makeRng(5), OPEN, away, [adv(40, 20)], noSlip);
    assert.equal(d.k, 'move');
    if (d.k === 'move') assert.ok(d.x < 24, 'back towards home');
  });

  test('ignore: a boar takes no notice until you are within a few tiles, then charges', () => {
    const e = entity('boar', 10, 0);
    const far = decide(makeRng(6), OPEN, e, [adv(5, 0)], noSlip);
    assert.notEqual(far.k, 'contact');
    assert.equal(e.target, null, 'five tiles off: not interested');
    const close = decide(makeRng(6), OPEN, e, [adv(8, 0)], noSlip);
    assert.equal(close.k, 'move');
    assert.equal(e.target, 7);
  });

  test('peaceful: road folk walk the road and stop beside you', () => {
    const e = entity('merchant', 3, 0);
    const d = decide(makeRng(7), OPEN, e, [adv(50, 50)], noSlip);
    assert.equal(d.k, 'move');
    if (d.k === 'move') assert.equal(d.y, 0, 'stays on the road');
    assert.deepEqual(decide(makeRng(7), OPEN, e, [adv(4, 1)], noSlip), { k: 'pause' });
  });

  test('hostile roamers never enter a town and leave the calm (talked down, or just out of a fight) alone', () => {
    const e = entity('bandits', 108, 100);
    assert.equal(decide(makeRng(8), OPEN, e, [adv(101, 100)], noSlip).k === 'contact', false, 'not into the town after you');
    assert.equal(e.target, null);
    const e2 = entity('bandits', 10, 0);
    decide(makeRng(8), OPEN, e2, [adv(6, 0, { calm: true })], noSlip);
    assert.equal(e2.target, null);
  });
});

describe('spotting', () => {
  test('sneaking: half your Agility, Stealth, Rogue and Survival take tiles off their sight, at most 4', () => {
    assert.equal(sneakBonus({ agility: 1, stealth: false, rogue: false, survival: false }), 0);
    assert.equal(sneakBonus({ agility: 3, stealth: true, rogue: true, survival: false }), 3);
    assert.equal(sneakBonus({ agility: 6, stealth: true, rogue: true, survival: true }), 4);
    assert.equal(spotRange(SPECIES.bandits, 0, false), 9);
    assert.equal(spotRange(SPECIES.bandits, 3, false), 6);
    assert.equal(spotRange(SPECIES.bandits, 3, true), 3, 'slipping past their first look halves it');
    assert.equal(spotRange(SPECIES.boar, 4, true), 1, 'never below 1');
  });

  test('a sneaky adventurer walks past bandits who would have seen an ordinary one (positive and negative)', () => {
    const plain = entity('bandits', 13, 0);
    decide(makeRng(9), OPEN, plain, [adv(5, 0)], noSlip);
    assert.equal(plain.target, 7, 'eight tiles: an ordinary walker is seen');
    const sneaky = entity('bandits', 13, 0);
    decide(makeRng(9), OPEN, sneaky, [adv(5, 0, { sneak: 3 })], slip);
    assert.equal(sneaky.target, null, 'a Rogue who passed the Stealth check is not');
    assert.equal(sneaky.looked.get(7), true, 'the check is remembered for this roamer');
  });

  test('the Stealth check is asked once per roamer per adventurer, against its awareness', () => {
    const asked: number[] = [];
    const e = entity('wolves', 12, 0);
    for (let i = 0; i < 3; i++) decide(makeRng(i), OPEN, e, [adv(6, 0)], (_id, dc) => (asked.push(dc), false));
    assert.deepEqual(asked, [SPECIES.wolves.awareness]);
  });

  test('Rangers and Notice see roamers from further away (Rangers also see tracks)', () => {
    assert.deepEqual(viewRange({ ranger: false, notice: false }), { see: ENTITY_VIEW, tracks: 0 });
    assert.equal(viewRange({ ranger: true, notice: false }).see, ENTITY_VIEW + RANGER_VIEW_BONUS);
    assert.ok(viewRange({ ranger: true, notice: false }).tracks > ENTITY_VIEW + RANGER_VIEW_BONUS);
    assert.equal(viewRange({ ranger: false, notice: true }).see, ENTITY_VIEW + NOTICE_VIEW_BONUS);
  });
});

describe('roamer kinds come from the encounter groups (one source)', () => {
  test('every group of every band sorts into a hostile kind that has fighters at that band', () => {
    for (let band = 1; band <= 5; band++) {
      for (const g of bandGroups(band)) {
        const k = classifyGroup(g);
        assert.ok(SPECIES[k].hostile, `${g.join('+')} -> ${k}`);
      }
      for (const [k] of groupsByKind(band * 2)) assert.ok(roamerFoes(makeRng(band), k, band * 2).length > 0, `${k} at danger ${band * 2}`);
    }
    for (const k of ['boar', 'bear', 'cultists'] as EntityKind[]) for (const d of [1, 4, 9]) assert.ok(roamerFoes(makeRng(2), k, d).length > 0);
    for (const k of ROAD_FOLK) assert.equal(SPECIES[k].temper, 'peaceful');
  });

  test('site guardians are decided per site per day, deterministically, about half the time', () => {
    let yes = 0;
    for (let day = 0; day < 400; day++) {
      const g = siteGuarded(99, '0_0_s3', day);
      assert.equal(g, siteGuarded(99, '0_0_s3', day));
      if (g) yes++;
    }
    assert.ok(yes > 140 && yes < 260, `${yes} of 400`);
  });
});

describe('the simulation: lazy, near adventurers, bounded', () => {
  test('roamers appear around an active adventurer, out of plain sight, up to the target number', () => {
    const sim = new LifeSim(makeRng(11));
    const a = adv(0, 30);
    let now = 0;
    for (let i = 0; i < 200; i++) sim.tick((now += 100), 0, [a], OPEN, NONE, () => false);
    assert.ok(sim.entities.size > 0);
    assert.ok(sim.entities.size <= ENTITY_TARGET + 1, `at most about the target near one adventurer (${sim.entities.size})`);
    for (const e of sim.entities.values()) assert.ok(Math.max(Math.abs(e.x - a.x), Math.abs(e.y - a.y)) <= ENTITY_TARGET_RADIUS + 12);
  });

  test('roamers are parked (removed) once nobody is near; an inactive adventurer gets none', () => {
    const sim = new LifeSim(makeRng(12));
    let now = 0;
    for (let i = 0; i < 100; i++) sim.tick((now += 100), 0, [adv(0, 30)], OPEN, NONE, () => false);
    assert.ok(sim.entities.size > 0);
    const events = sim.tick((now += 100), 0, [adv(ENTITY_DESPAWN * 4, 30)], OPEN, NONE, () => false);
    assert.ok(events.some((e) => e.k === 'despawn'));
    for (const e of sim.entities.values()) assert.ok(Math.max(Math.abs(e.x - ENTITY_DESPAWN * 4), Math.abs(e.y - 30)) <= ENTITY_DESPAWN);
    const quiet = new LifeSim(makeRng(13));
    for (let i = 0; i < 100; i++) quiet.tick((now += 100), 0, [adv(0, 30, { active: false })], OPEN, NONE, () => false);
    assert.equal(quiet.entities.size, 0);
  });

  test('never more than ENTITY_MAX in the world, however many adventurers', () => {
    const sim = new LifeSim(makeRng(14));
    const many = Array.from({ length: 60 }, (_, i) => adv(i * 200, 500, { id: i + 1 }));
    let now = 0;
    for (let i = 0; i < 600; i++) sim.tick((now += 100), 0, many, OPEN, NONE, () => false);
    assert.ok(sim.entities.size <= ENTITY_MAX);
    assert.ok(sim.entities.size > ENTITY_MAX / 2, 'and it does fill up');
  });

  test("phase 4b: the tick's road data: dangerous roads draw robbers, patrolled roads patrols, usual roads unchanged", () => {
    const kinds = (roadDanger?: number): EntityKind[] => {
      const out: EntityKind[] = [];
      const w: LifeWorld = { ...OPEN, isRoad: () => true, ...(roadDanger === undefined ? {} : { roadDanger: () => roadDanger }) };
      for (let seed = 1; seed <= 150; seed++) {
        const sim = new LifeSim(makeRng(seed));
        let now = 0;
        for (let i = 0; i < 40 && !sim.entities.size; i++) sim.tick((now += 100), 0, [adv(0, 30)], w, NONE, () => false);
        out.push(...[...sim.entities.values()].map((e) => e.kind));
      }
      return out;
    };
    const usual = kinds();
    assert.ok(usual.length > 50 && usual.every((k) => ROAD_FOLK.includes(k)), 'every tile a road: only road folk');
    assert.deepEqual(kinds(0), usual, 'a usual road rolls no extra dice');
    const bad = kinds(2);
    const robbers = bad.filter((k) => SPECIES[k].hostile).length;
    assert.ok(robbers > bad.length * 0.3 && robbers < bad.length * 0.7, `about half robbers at danger 2 (${robbers} of ${bad.length})`);
    const safe = kinds(-1);
    assert.ok(safe.every((k) => ROAD_FOLK.includes(k)));
    assert.ok(safe.filter((k) => k === 'patrol').length > usual.filter((k) => k === 'patrol').length * 1.5, 'more patrols');
  });

  test('a band near an adventurer becomes a roamer at its place on the march (once), and guardians appear at their site', () => {
    const sim = new LifeSim(makeRng(15));
    const src: SpawnSource = {
      guardians: () => [{ id: '0_0_s1', kind: 'stones', x: 5, y: 40 }],
      bands: () => [{ id: 4, name: 'the Red Hand', x: 12, y: 40, foes: roamerFoes(makeRng(1), 'bandits', 3), danger: 3 }],
      folkName: () => 'x',
    };
    let now = 0;
    for (let i = 0; i < 30; i++) sim.tick((now += 100), 0, [adv(0, 40)], OPEN, src, () => false);
    const bands = [...sim.entities.values()].filter((e) => e.bandId === 4);
    assert.equal(bands.length, 1);
    assert.equal(bands[0].kind, 'band');
    const guards = [...sim.entities.values()].filter((e) => e.siteId === '0_0_s1');
    assert.equal(guards.length, 1);
    assert.equal(guards[0].kind, 'cultists');
    // Killed (removed): the guardian does not come back the same day.
    sim.remove(guards[0].id);
    for (let i = 0; i < 30; i++) sim.tick((now += 100), 0, [adv(0, 40)], OPEN, src, () => false);
    assert.equal([...sim.entities.values()].filter((e) => e.siteId === '0_0_s1').length, 0);
  });
});
