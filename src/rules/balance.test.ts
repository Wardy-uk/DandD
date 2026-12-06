// The balance simulation: thousands of seeded solo fights per calling at
// level 1 with a simple scripted player (sim.ts). The win rates it measured
// are recorded in tuning.ts next to the constants they tuned.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { winRate } from './sim.ts';
import { CALLINGS } from './types.ts';

const raw = process.env.QUEST_BALANCE_FIGHTS;
const FIGHTS = raw && /^[0-9]+$/.test(raw) ? Number(raw) : 2000;

test(`balance: ${FIGHTS} seeded solo fights per calling at level 1, band 1 and band 2`, () => {
  const rows: string[] = [];
  for (const calling of CALLINGS) {
    const band1 = winRate(calling, 1, FIGHTS);
    const band2 = winRate(calling, 3, Math.ceil(FIGHTS / 2));
    rows.push(`${calling.padEnd(8)} band 1 (danger 1): ${(band1 * 100).toFixed(1)}%   band 2 (danger 3): ${(band2 * 100).toFixed(1)}%`);
    console.log(rows[rows.length - 1]);
    // 6 Dec 2026: the floor was 55%, and Nick's first fight on a real Paladin felt
    // "way OP". A first fight should be lost rarely: real players play worse than
    // this scripted one. Measured after the band-1 groups were softened:
    // warrior 97.5, see the [balance] rows for the rest.
    assert.ok(band1 >= 0.85 && band1 <= 0.99, `${calling} wins ${(band1 * 100).toFixed(1)}% at danger 1; the sane band is 85 to 99`);
    assert.ok(band2 < band1, `${calling}: a higher danger band must be harder (${band2} vs ${band1})`);
  }
  console.log(`[balance]\n${rows.join('\n')}`);
});
