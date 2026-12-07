// The AI layer's pure parts and the single entry point: budget bands (with
// the date anchor honoured), pricing from usage, the flavour bands, checks on
// AI output, the intent parser, and ai.call's ledger rows. No network.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Ai } from './ai.ts';
import { BAND_BRIEFS, flavourBand } from './bands.ts';
import { THROTTLE_MS, budgetState, dayKey, daysLeftIncludingToday, dmTurnPlan, monthDaysSoFar, monthKey, playerPace, playerShare, routineByAi } from './budget.ts';
import { fakeTransport } from './fake.ts';
import { parseIntent } from './intent.ts';
import { record, report, spendUsd } from './ledger.ts';
import { costUsd, pricedModel, responseCost } from './pricing.ts';
import { readSettings, validatePatch, writeSettings } from './settings.ts';
import { cleanProse, validName, validateNaming } from './validate.ts';
import { DM_SYSTEM_FULL, NAMING_SYSTEM } from './prompts.ts';
import { makeEnv } from '../server/test-helpers.ts';

describe('budget pacing (pure, local dates, now passed in)', () => {
  test('full, lean and capped', () => {
    const now = new Date(2026, 11, 6, 12, 0); // 6 Dec, 26 days left including today
    assert.equal(daysLeftIncludingToday(now), 26);
    const full = budgetState({ capGbp: 30, spentMonthGbp: 5, spentTodayGbp: 0.5, now });
    assert.equal(full.band, 'full');
    assert.ok(Math.abs(full.allowanceGbp - (30 - 4.5) / 26) < 1e-9, 'allowance = (cap - spent before today) / days left');
    assert.equal(budgetState({ capGbp: 30, spentMonthGbp: 6, spentTodayGbp: 1.5, now }).band, 'lean', 'over today’s allowance');
    assert.equal(budgetState({ capGbp: 30, spentMonthGbp: 30, spentTodayGbp: 0, now }).band, 'capped');
    assert.equal(budgetState({ capGbp: 30, spentMonthGbp: 31, spentTodayGbp: 31, now }).band, 'capped', 'capped wins over lean');
    assert.ok(Math.abs(budgetState({ capGbp: 30, spentMonthGbp: 27, spentTodayGbp: 0, now }).capPct - 90) < 1e-9);
  });

  test('month boundaries: the last day gets everything left, the 1st starts afresh', () => {
    const last = new Date(2027, 1, 28, 23, 30); // 28 Feb 2027, last day
    assert.equal(daysLeftIncludingToday(last), 1);
    assert.equal(budgetState({ capGbp: 30, spentMonthGbp: 20, spentTodayGbp: 0, now: last }).allowanceGbp, 10);
    const first = new Date(2027, 2, 1, 0, 5); // 1 Mar 2027
    assert.equal(daysLeftIncludingToday(first), 31);
    assert.equal(monthKey(first), '2027-03');
    assert.equal(dayKey(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
    assert.deepEqual(monthDaysSoFar(new Date(2026, 11, 3, 9)), ['2026-12-01', '2026-12-02', '2026-12-03']);
    // Leap year: February 2028 has 29 days.
    assert.equal(daysLeftIncludingToday(new Date(2028, 1, 1, 12)), 29);
  });

  test('the now anchor is honoured: a clock reverted to new Date() fails this', () => {
    const anchor = new Date(2019, 5, 30, 10); // 30 June 2019: the last day of its month
    const s = budgetState({ capGbp: 10, spentMonthGbp: 4, spentTodayGbp: 0, now: anchor });
    assert.equal(s.daysLeft, 1);
    assert.equal(s.allowanceGbp, 6);
    assert.equal(monthKey(anchor), '2019-06');
    assert.equal(dayKey(anchor), '2019-06-30');
  });

  test('ledger spend is counted by local month and day, via the injected clock', () => {
    const env = makeEnv();
    try {
      const tokens = { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 };
      const row = { feature: 'dm_turn', playerId: null, adventurerId: null, model: 'claude-sonnet-5-5', tokens, costUsd: 1, outcome: 'ok' as const, fallback: false };
      record(env.ctx.db, new Date(2026, 10, 30, 23, 0), row); // November
      record(env.ctx.db, new Date(2026, 11, 1, 0, 30), row); // 1 Dec
      record(env.ctx.db, new Date(2026, 11, 6, 9, 0), { ...row, costUsd: 0.5 });
      const s = spendUsd(env.ctx.db, new Date(2026, 11, 6, 20, 0));
      assert.equal(s.month, 1.5);
      assert.equal(s.today, 0.5);
      const r = report(env.ctx.db, new Date(2026, 11, 6, 20, 0), 0.8);
      assert.equal(r.daily.length, 6, 'every day of the month so far');
      assert.equal(r.daily[0].spentGbp, 0.8);
      assert.equal(r.daily[1].calls, 0, 'zeros included');
      assert.deepEqual(r.outcomes, { ok: 2, refusal: 0, error: 0, skipped_budget: 0 });
    } finally {
      env.cleanup();
    }
  });
});

describe('per-player pacing (pure, now passed in)', () => {
  test('share, pace, and each step of the turn plan', () => {
    assert.equal(playerShare(1.5, 3), 0.5);
    assert.equal(playerShare(1.2, 0), 1.2, 'at least one player');
    assert.equal(playerPace(0.39, 0.4), 'normal');
    assert.equal(playerPace(0.4, 0.4), 'lean');
    assert.equal(playerPace(0.79, 0.4), 'lean');
    assert.equal(playerPace(0.8, 0.4), 'throttled');
    const now = Date.UTC(2019, 5, 30, 10); // an anchor far from the wall clock: the plan must use it
    assert.deepEqual(dmTurnPlan({ band: 'full', pace: 'normal', now, lastAiTurnAt: null }), { ai: true, toolRounds: 3, maxTokens: 3000, brief: false });
    assert.deepEqual(dmTurnPlan({ band: 'lean', pace: 'normal', now, lastAiTurnAt: null }), { ai: true, toolRounds: 2, maxTokens: 1200, brief: true });
    assert.deepEqual(dmTurnPlan({ band: 'full', pace: 'lean', now, lastAiTurnAt: null }), { ai: true, toolRounds: 1, maxTokens: 900, brief: true });
    assert.equal(dmTurnPlan({ band: 'full', pace: 'throttled', now, lastAiTurnAt: now - THROTTLE_MS + 1 }).ai, false, 'at most one a minute');
    assert.equal(dmTurnPlan({ band: 'full', pace: 'throttled', now, lastAiTurnAt: now - THROTTLE_MS }).ai, true);
    assert.equal(dmTurnPlan({ band: 'full', pace: 'throttled', now, lastAiTurnAt: null }).toolRounds, 1);
    assert.equal(dmTurnPlan({ band: 'capped', pace: 'normal', now, lastAiTurnAt: null }).ai, false);
    assert.equal(routineByAi('full', 'normal'), true);
    assert.equal(routineByAi('lean', 'normal'), false, 'global lean: repeat arrivals are templates');
    assert.equal(routineByAi('full', 'lean'), false, 'over their share: templates');
  });
});

describe('pricing from usage', () => {
  test('per model, with cache writes at 1.25x and cache reads at their own rate', () => {
    assert.equal(costUsd('claude-sonnet-5-5', { input_tokens: 1_000_000, output_tokens: 0 }), 2);
    assert.equal(costUsd('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 1_000_000 }), 10);
    assert.equal(costUsd('claude-sonnet-5-5', { cache_read_input_tokens: 1_000_000 }), 0.1);
    assert.equal(costUsd('claude-sonnet-5-5', { cache_creation_input_tokens: 1_000_000 }), 2.5);
    assert.equal(costUsd('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 }), 24.2);
    assert.equal(costUsd('claude-haiku-5-5', { input_tokens: 10_000, output_tokens: 1000 }), 0.0015);
    assert.equal(costUsd('claude-haiku-5-5', { cache_read_input_tokens: 50_000 }), 0.0005, 'Haiku cache reads at 0.1x input');
    // Haiku above 100K prompt tokens: the long-prompt rate.
    assert.equal(costUsd('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: 0 }), 0.1);
    assert.equal(pricedModel('claude-sonnet-5-5-20261201'), 'claude-sonnet-5-5');
    assert.equal(pricedModel('gpt-x'), null);
    assert.equal(costUsd('mystery-model', { input_tokens: 1_000_000 }), 5, 'unknown models priced at the dearest known rate, so the cap errs early');
    assert.equal(pricedModel('claude-sonnet-5'), 'claude-sonnet-5');
    assert.equal(pricedModel('claude-sonnet-5-5'), 'claude-sonnet-5-5', 'never read as Sonnet 5');
    assert.equal(costUsd('claude-opus-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 }), 30);
    assert.equal(costUsd('claude-opus-4-8', { output_tokens: 1_000_000 }), 25);
    assert.equal(costUsd('claude-sonnet-5-5', { input_tokens: -5, output_tokens: null }), 0);
  });
});

describe('pricing a server-side fallback', () => {
  test('each iteration is priced by its own model and summed; tokens are summed too', () => {
    const r = responseCost('claude-sonnet-5', {
      input_tokens: 999,
      output_tokens: 999,
      iterations: [
        { type: 'message', model: 'claude-sonnet-5-5', input_tokens: 1_000_000, output_tokens: 100_000 },
        { type: 'fallback_message', model: 'claude-opus-5', input_tokens: 1_000_000, output_tokens: 200_000 },
      ],
    });
    assert.equal(r.usd, 2 + 1 + 5 + 5);
    assert.deepEqual(r.tokens, { input: 2_000_000, cacheCreation: 0, cacheRead: 0, output: 300_000 });
    assert.deepEqual(r.unknown, []);
    const plain = responseCost('claude-haiku-5-5', { input_tokens: 10_000, output_tokens: 1000, iterations: null });
    assert.equal(plain.usd, 0.0015);
    assert.deepEqual(responseCost('claude-x-9', { input_tokens: 1 }).unknown, ['claude-x-9']);
  });
});

describe('flavour bands', () => {
  test('a pure function of region distance: grim near the origin, strange far out', () => {
    assert.equal(flavourBand(0, 0), 0);
    assert.equal(flavourBand(1, 1), 0);
    assert.equal(flavourBand(2, 0), 1);
    assert.equal(flavourBand(0, -3), 1);
    assert.equal(flavourBand(3, 3), 2);
    assert.equal(flavourBand(-7, 0), 3);
    assert.equal(flavourBand(40, 40), 3);
    assert.equal(BAND_BRIEFS.length, 4);
    for (const b of BAND_BRIEFS) assert.ok(b.brief.length > 80 && !b.brief.includes('—'));
  });

  test('the cached prompts carry no timestamps, ids or em dashes', () => {
    for (const p of [DM_SYSTEM_FULL, NAMING_SYSTEM]) {
      assert.ok(!/\d{4}-\d{2}-\d{2}/.test(p));
      assert.ok(!p.includes('—'), 'no em dashes in prompts');
      assert.ok(p.includes('Band 3'));
    }
  });
});

describe('checks on AI output', () => {
  test('names: letters, spaces, apostrophes, hyphens; 2 to 40; no digits or markup', () => {
    for (const ok of ['Greyfen', "Maud's Rest", 'Hollin-under-Wold', 'Ysolt Brack']) assert.ok(validName(ok), ok);
    for (const bad of ['', 'A', 'x'.repeat(41), 'Town 7', '<b>Bad</b>', ' Lead', 'Trail ', 'Two  Spaces', 42, null]) assert.ok(!validName(bad), String(bad));
    assert.equal(cleanProse('It was — dark.', 100), 'It was, dark.');
    assert.equal(cleanProse('**bold** _x_', 100), 'bold x');
    assert.equal(cleanProse(7, 100), null);
    assert.equal(cleanProse('   ', 100), null);
    // 7 Dec 2026: the DM quoted its briefing back to the player.
    assert.equal(
      cleanProse('Scene says "Around: woodland, open grass", so there are trees close by. Dead branches lie in the leaf-mould.', 300),
      'Dead branches lie in the leaf-mould.',
    );
    assert.equal(cleanProse('The scene lists a smith.', 100), 'The scene lists a smith.', 'never emptied: kept whole if nothing would be left');
    assert.equal(cleanProse('Rain on the thatch.\n\nA dog barks.', 100), 'Rain on the thatch.\n\nA dog barks.', 'paragraphs survive when nothing is dropped');
  });

  test('a naming pass keeps what is valid and drops the rest, entry by entry', () => {
    const { out, problems } = validateNaming(
      {
        region_name: 'The Sallow Reach',
        history: ['Line one.', 7, 'Line two.'],
        places: [
          { id: 'p1', name: 'Crowmere' },
          { id: 'p2', name: 'crowmere' }, // duplicate (case-blind)
          { id: 'elsewhere', name: 'Nowhere' }, // not in the region
          { id: 'p3', name: 'Bad Name 3' },
        ],
        npcs: [{ id: 5, name: 'Odo Pike' }, { id: 99, name: 'Ghost' }],
        leads: [
          { place_id: 'p1', text: 'A child went missing at Crowmere.' },
          { place_id: 'far-away', text: 'Points nowhere real.' },
          { place_id: 'n1', text: '' },
        ],
      },
      { regionPlaces: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }], regionNpcs: [{ id: 5 }], leadPlaces: new Set(['p1', 'p2', 'p3', 'n1']) },
    );
    assert.equal(out.regionName, 'The Sallow Reach');
    assert.deepEqual(out.history, ['Line one.', 'Line two.']);
    assert.deepEqual(out.places, [{ id: 'p1', name: 'Crowmere' }]);
    assert.deepEqual(out.npcs, [{ id: 5, name: 'Odo Pike' }]);
    assert.deepEqual(out.leads, [{ placeId: 'p1', text: 'A child went missing at Crowmere.' }]);
    assert.ok(problems.length >= 6, 'every drop is reported for the log');
    assert.equal(validateNaming('nonsense', { regionPlaces: [], regionNpcs: [], leadPlaces: new Set() }).out.regionName, null);
  });
});

describe('the intent parser (templates when there is no AI)', () => {
  const world = { places: [{ id: 'a', name: 'Marrowgate' }, { id: 'b', name: 'The Black Delve' }], npcs: [{ id: 7, name: 'Hale Cobb', role: 'smith' }], target: null };
  test('travel, services, rest, look, talk, direction, unknown', () => {
    assert.deepEqual(parseIntent('go to Marrowgate', world), { k: 'travel', placeId: 'a', name: 'Marrowgate' });
    assert.deepEqual(parseIntent('head back to the black delve!', world), { k: 'travel', placeId: 'b', name: 'The Black Delve' });
    assert.deepEqual(parseIntent('I want to buy a potion', world), { k: 'service', service: 'shop' });
    assert.deepEqual(parseIntent('patch me up, healer', world), { k: 'service', service: 'healer' });
    assert.deepEqual(parseIntent('any work on the board?', world), { k: 'service', service: 'board' });
    assert.deepEqual(parseIntent('rest a while', world), { k: 'rest', mode: 'plain' });
    assert.deepEqual(parseIntent("what's that smoke?", world), { k: 'look' });
    assert.deepEqual(parseIntent('talk to Hale', world), { k: 'talk', npcId: 7 });
    assert.deepEqual(parseIntent('ask the smith about swords', world), { k: 'talk', npcId: 7 });
    assert.deepEqual(parseIntent('follow the river north east', world), { k: 'direction', dir: 'north-east' });
    assert.deepEqual(parseIntent('sing a song about cheese', world), { k: 'unknown' });
    assert.deepEqual(parseIntent('how much for that?', { ...world, target: 7 }), { k: 'talk', npcId: 7 });
  });
});

describe('settings: the database wins over env defaults; junk refused', () => {
  test('validate, write, read back', () => {
    const env = makeEnv();
    try {
      assert.equal(readSettings(env.ctx.db, env.ctx.config.ai).dmModel, 'claude-sonnet-5-5');
      assert.deepEqual(validatePatch({}), { ok: false, fields: [] });
      assert.deepEqual(validatePatch({ capGbp: 0 }), { ok: false, fields: ['capGbp'] });
      assert.deepEqual(validatePatch({ capGbp: 1001 }), { ok: false, fields: ['capGbp'] });
      assert.deepEqual(validatePatch({ dmModel: 'claude-sonnet-4-5', bogus: 1, usdToGbp: null }), { ok: false, fields: ['dmModel', 'bogus', 'usdToGbp'] });
      assert.deepEqual(validatePatch({ dmEffort: 'max' }), { ok: false, fields: ['dmEffort'] });
      const v = validatePatch({ capGbp: 12.5, dmModel: 'claude-opus-5-5', usdToGbp: 0.8 });
      assert.ok(v.ok);
      if (v.ok) writeSettings(env.ctx.db, v.patch, env.clock().toISOString());
      const s = readSettings(env.ctx.db, { ...env.ctx.config.ai, dmModel: 'claude-haiku-5-5' });
      assert.equal(s.dmModel, 'claude-opus-5-5', 'the database wins over the env default');
      assert.equal(s.capGbp, 12.5);
      assert.equal(s.usdToGbpIsAssumption, false);
      assert.equal(s.fastModel, 'claude-haiku-5-5');
    } finally {
      env.cleanup();
    }
  });
});

describe('ai.call: one entry point, one ledger row per call', () => {
  test('prices by the model that served, flags fallbacks, asks for server-side fallback on Sonnet only', async () => {
    const env = makeEnv();
    try {
      const fake = fakeTransport([{ text: 'Hello.', model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 500 } }, { text: 'Rescued.', model: 'claude-sonnet-5', fallback: true }]);
      const ai = new Ai(env.ctx, fake);
      const base = { feature: 'dm_turn', playerId: null, adventurerId: null, system: [{ type: 'text' as const, text: 'sys' }], messages: [{ role: 'user' as const, content: 'hi' }], maxTokens: 100 };
      const r = await ai.call({ ...base, tier: 'dm' });
      assert.ok(r.ok);
      assert.equal(fake.requests[0].model, 'claude-sonnet-5-5');
      assert.equal(fake.requests[0].fallbacks, 'default');
      assert.deepEqual(fake.requests[0].betas, ['server-side-fallback-2026-07-01']);
      assert.deepEqual(fake.requests[0].output_config, { effort: 'low' });
      await ai.call({ ...base, tier: 'fast' });
      assert.equal(fake.requests[1].model, 'claude-haiku-5-5');
      assert.equal(fake.requests[1].fallbacks, undefined, 'no server-side fallback on Haiku');
      const rows = env.ctx.db.prepare('SELECT model, cost_usd, outcome, fallback FROM ai_ledger ORDER BY id').all() as Array<{ model: string; cost_usd: number; outcome: string; fallback: number }>;
      assert.equal(rows[0].cost_usd, costUsd('claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 500 }));
      assert.equal(rows[1].model, 'claude-sonnet-5', 'priced by response.model');
      assert.equal(rows[1].fallback, 1);
    } finally {
      env.cleanup();
    }
  });

  test('refusals and errors come back as not-ok (never throw) and are recorded; capped skips the call', async () => {
    const env = makeEnv();
    try {
      const fake = fakeTransport([{ stop: 'refusal' }, { error: true }]);
      const ai = new Ai(env.ctx, fake);
      const base = { feature: 'x', playerId: null, adventurerId: null, tier: 'dm' as const, system: [], messages: [{ role: 'user' as const, content: 'hi' }], maxTokens: 50 };
      assert.deepEqual(await ai.call(base), { ok: false, outcome: 'refusal', band: 'full' });
      assert.deepEqual(await ai.call(base), { ok: false, outcome: 'error', band: 'full' });
      writeSettings(env.ctx.db, { capGbp: 0.001 }, env.clock().toISOString());
      record(env.ctx.db, env.clock(), { feature: 'x', playerId: null, adventurerId: null, model: 'claude-opus-5-5', tokens: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 }, costUsd: 1, outcome: 'ok', fallback: false });
      const before = fake.requests.length;
      assert.deepEqual(await ai.call(base), { ok: false, outcome: 'skipped_budget', band: 'capped' });
      assert.equal(fake.requests.length, before, 'no AI call at the cap');
      const outcomes = (env.ctx.db.prepare('SELECT outcome FROM ai_ledger ORDER BY id').all() as Array<{ outcome: string }>).map((r) => r.outcome);
      assert.deepEqual(outcomes, ['refusal', 'error', 'ok', 'skipped_budget']);
      assert.deepEqual(await new Ai(env.ctx, null).call(base), { ok: false, outcome: 'unavailable', band: 'capped' });
    } finally {
      env.cleanup();
    }
  });
});
