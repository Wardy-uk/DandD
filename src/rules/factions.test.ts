// Phase 4a: factions and standing (pure rules).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { regionPlaces } from '../world/sites.ts';
import { flavourBand } from '../ai/bands.ts';
import {
  FACTION_DEFS,
  PRICE_PCT_MAX,
  PRICE_PCT_MIN,
  STANDING_GAIN_PER_DAY,
  applyStanding,
  combinedPricePct,
  knockOn,
  regionFactions,
  standingTier,
} from './factions.ts';

const SEED = 20261207;

describe('faction generation', () => {
  test('deterministic across runs: the same seed and region give the same factions, holdings and relations', () => {
    for (const [rx, ry] of [[0, 0], [1, -2], [-3, 4], [6, 6], [9, -1]]) {
      const places = regionPlaces(SEED, rx, ry).map((p) => ({ id: p.id, kind: p.kind, name: p.name }));
      const a = regionFactions(SEED, rx, ry, flavourBand(rx, ry), places);
      const b = regionFactions(SEED, rx, ry, flavourBand(rx, ry), [...places].reverse());
      assert.deepEqual(a, b, `region ${rx},${ry}`);
      assert.ok(a.factions.length >= 2);
    }
    // Positive control: the seed matters (another world gets other names somewhere).
    const names = (seed: number) => [[0, 0], [1, -2], [-3, 4]].map(([rx, ry]) => regionFactions(seed, rx, ry, flavourBand(rx, ry), regionPlaces(seed, rx, ry).map((p) => ({ id: p.id, kind: p.kind, name: p.name }))).factions.map((f) => f.name).join()).join('|');
    assert.notEqual(names(SEED), names(SEED + 1));
  });

  test('2 or 3 factions a region, each with a seat among its holdings, one owner per place, every pair related', () => {
    let regions = 0;
    let three = 0;
    for (let rx = -8; rx <= 8; rx += 2) {
      for (let ry = -8; ry <= 8; ry += 2) {
        const places = regionPlaces(SEED, rx, ry).map((p) => ({ id: p.id, kind: p.kind, name: p.name }));
        const r = regionFactions(SEED, rx, ry, flavourBand(rx, ry), places);
        regions++;
        assert.ok(r.factions.length >= 2 && r.factions.length <= 3, `${rx},${ry}: ${r.factions.length}`);
        if (r.factions.length === 3) three++;
        const owners = new Map<string, string>();
        for (const f of r.factions) {
          assert.ok(f.seat && f.holdings.includes(f.seat), `${f.id} has a seat it holds`);
          assert.ok(f.aims.length >= 1);
          assert.match(f.id, /^-?\d+_-?\d+_f\d$/);
          for (const h of f.holdings) {
            assert.ok(!owners.has(h), `${h} held twice`);
            owners.set(h, f.id);
            const kind = places.find((p) => p.id === h)?.kind as string;
            assert.ok(FACTION_DEFS[f.kind].holds.includes(kind), `${f.kind} holds a ${kind}`);
          }
        }
        const n = r.factions.length;
        assert.equal(r.relations.length, (n * (n - 1)) / 2);
        for (const rel of r.relations) assert.ok(rel.a < rel.b);
      }
    }
    assert.ok(three > 0 && three < regions, `some regions have three (${three} of ${regions})`);
  });

  test('stranger kinds further out, following the flavour bands', () => {
    const kindsAt = (rx: number, ry: number) => regionFactions(SEED, rx, ry, flavourBand(rx, ry), regionPlaces(SEED, rx, ry).map((p) => ({ id: p.id, kind: p.kind, name: p.name }))).factions.map((f) => f.kind);
    assert.equal(kindsAt(0, 0)[0], 'lord', 'the Mud is ruled by a petty lord');
    const far = [kindsAt(8, 0), kindsAt(0, 9), kindsAt(-8, -3)].flat();
    assert.ok(far.some((k) => k === 'deadcourt' || k === 'oddfolk' || k === 'cult' || k === 'coven'), far.join());
    assert.ok(!far.includes('guild'), 'no merchants’ guild in the Far Strange');
  });
});

describe('standing', () => {
  test('named tiers from -3 to +3, clamped', () => {
    assert.equal(standingTier(-3), 'hunted');
    assert.equal(standingTier(-2), 'hostile');
    assert.equal(standingTier(-1), 'wary');
    assert.equal(standingTier(0), 'unknown');
    assert.equal(standingTier(1), 'known');
    assert.equal(standingTier(2), 'trusted');
    assert.equal(standingTier(3), 'sworn');
    assert.equal(standingTier(9), 'sworn');
    assert.equal(standingTier(-9), 'hunted');
  });

  test('gains are capped per day; losses are not; never past the ends', () => {
    assert.deepEqual(applyStanding(0, 1, 0), { value: 1, applied: 1 });
    assert.deepEqual(applyStanding(1, 2, 1), { value: 2, applied: STANDING_GAIN_PER_DAY - 1 });
    assert.deepEqual(applyStanding(2, 1, STANDING_GAIN_PER_DAY), { value: 2, applied: 0 }, 'nothing more today');
    assert.deepEqual(applyStanding(2, -3, STANDING_GAIN_PER_DAY), { value: -1, applied: -3 }, 'a loss is never capped');
    assert.deepEqual(applyStanding(3, 1, 0), { value: 3, applied: 0 });
    assert.deepEqual(applyStanding(-3, -2, 0), { value: -3, applied: 0 });
  });

  test('prices: standing stacks with a talked-down discount, the total kept within bounds', () => {
    assert.equal(combinedPricePct(0, null), 0);
    assert.equal(combinedPricePct(0, 1), 5);
    assert.equal(combinedPricePct(0, 2), 10);
    assert.equal(combinedPricePct(0, 3), 15);
    assert.equal(combinedPricePct(0, -1), -15, 'wary pays 15% more');
    assert.equal(combinedPricePct(10, -1), -5);
    assert.equal(combinedPricePct(20, 3), PRICE_PCT_MAX, 'sworn plus a heroic haggle is capped');
    assert.equal(combinedPricePct(0, -3), PRICE_PCT_MIN);
  });

  test('knock-on: allies the same way, enemies at war the other way, only for changes of two or more', () => {
    const rel = [
      { other: 'f1', stance: 'ally' as const },
      { other: 'f2', stance: 'war' as const },
      { other: 'f3', stance: 'rival' as const },
      { other: 'f4', stance: 'neutral' as const },
    ];
    assert.deepEqual(knockOn(-2, rel), [{ faction: 'f1', delta: -1 }, { faction: 'f2', delta: 1 }]);
    assert.deepEqual(knockOn(2, rel), [{ faction: 'f1', delta: 1 }, { faction: 'f2', delta: -1 }]);
    assert.deepEqual(knockOn(1, rel), [], 'a nudge stays local');
    assert.deepEqual(knockOn(-1, rel), []);
  });
});
