// The quest board: generation, taking, progress, shared Clear jobs,
// turn-in (once only) and parcels lost on death.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { dayOf, generateBoard, JOB_TEMPLATES } from '../rules/jobs.ts';
import type { BoardInputs } from '../rules/jobs.ts';
import type { FightState } from '../rules/fight.ts';
import { JOB_FIRST_SHARE, MAX_JOBS } from '../rules/tuning.ts';
import { regionOfTile } from '../world/tiles.ts';
import { insertItem } from './characters.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, hero, teleport, wildTile } from './phase2-helpers.ts';
import { makeEnv } from './test-helpers.ts';

const INPUTS: BoardInputs = {
  seed: 7,
  settlement: { id: '0_0_0', name: 'Dunby', x: 0, y: 0, rx: 0, ry: 0 },
  danger: 1,
  day: 20000,
  monsters: ['rat', 'goblin', 'wolf'],
  dungeons: [{ id: '0_0_2', name: 'The Black Delve', x: 40, y: 10 }],
  destinations: [{ id: '0_0_1', name: 'Hareby', x: 90, y: 30 }],
};

describe('board generation', () => {
  test('the same seed and day give the same board; the next day gives another', () => {
    const a = generateBoard(INPUTS);
    assert.deepEqual(generateBoard(INPUTS), a);
    assert.notDeepEqual(generateBoard({ ...INPUTS, day: 20001 }), a);
    assert.notDeepEqual(generateBoard({ ...INPUTS, settlement: { ...INPUTS.settlement, id: '0_0_9' } }), a);
    assert.ok(a.length >= 3 && a.length <= 5);
    assert.deepEqual([...new Set(a.map((j) => j.type))].sort(), ['bounty', 'clear', 'delivery', 'gather'], 'every kind the place can offer');
    assert.ok(a.every((j) => j.namedBy === 'template' && j.reward.gold > 0 && j.reward.xp > 0));
    // No delivery or clear where there is nowhere to go.
    const lonely = generateBoard({ ...INPUTS, dungeons: [], destinations: [] });
    assert.ok(lonely.every((j) => j.type === 'bounty' || j.type === 'gather'));
    assert.equal(dayOf(Date.UTC(2026, 11, 6, 23, 59)), dayOf(Date.UTC(2026, 11, 6, 0, 1)));
    assert.ok(JOB_TEMPLATES.every((t) => !t.includes('\u2014')));
  });
});

function setup() {
  const env = makeEnv();
  const game = new Game(env.ctx, { seed: 424242, rngSeed: 81 });
  const pid = addPlayer(env, 'Taker');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  return { env, game, a, pid };
}

/** A finished fight, as the fight manager hands it over. */
function fakeFight(plane: string, x: number, y: number, heroes: number[], kills: string[], extra: Partial<FightState> = {}): FightState {
  return {
    v: 1, id: 1, plane, cx: x, cy: y, radius: 14, danger: 1, round: 3, order: [], turnIndex: 0, turn: null, pending: [], log: [], logSeq: 0, rng: 1,
    status: 'won', aftermath: 0, source: { kind: 'wild' },
    combatants: [
      ...heroes.map((id) => ({ id: `h${id}`, side: 'hero' as const, name: 'h', x, y, hp: 5, maxHp: 10, status: 'up' as const, init: 1, effects: [], uses: {}, joinedRound: 1, kills: 0, advId: id })),
      ...kills.map((k, i) => ({ id: `m${i}`, side: 'foe' as const, name: k, x, y, hp: 0, maxHp: 5, status: 'dead' as const, init: 1, effects: [], uses: {}, joinedRound: 1, kills: 0, kind: k })),
    ],
    ...extra,
  };
}

describe('taking and turning in jobs', () => {
  test('progress before accepting does not count; after, it does; turn in once only, at the board', () => {
    const { env, game, a } = setup();
    try {
      const board = game.jobs.boardAt(a);
      assert.ok(board);
      const bounty = board.jobs.find((j) => j.type === 'bounty');
      assert.ok(bounty);
      const kind = bounty.target.kind as string;
      const need = bounty.target.count as number;
      const [x, y] = [regionOfTile(0) === bounty.target.rx ? 30 : 0, 0];
      // Kills before taking it.
      game.jobs.onFightEnd(fakeFight('world', x, y, [a.id], Array(need).fill(kind)));
      assert.ok(game.jobs.take(a.id, bounty.id).ok);
      const t = game.jobs.list(a.id)[0];
      assert.equal(t.progress, 0, 'kills before accepting do not count');
      const early = game.jobs.turnIn(a.id, t.id);
      assert.equal(early.ok, false);
      // Kills after.
      game.jobs.onFightEnd(fakeFight('world', x, y, [a.id], Array(need + 2).fill(kind)));
      assert.equal(game.jobs.list(a.id)[0].progress, need, 'capped at the count');
      // Someone else's kills do not count for Ada.
      const gold = a.gold;
      const [wx, wy] = wildTile(game);
      teleport(game, a, wx, wy);
      assert.equal(game.jobs.turnIn(a.id, t.id).ok, false, 'only at the board');
      teleport(game, a, 0, 0);
      const r = game.jobs.turnIn(a.id, t.id);
      assert.ok(r.ok);
      assert.equal(a.gold, gold + bounty.reward.gold);
      assert.equal(game.jobs.turnIn(a.id, t.id).ok, false, 'never twice');
      assert.equal(game.jobs.take(a.id, bounty.id).ok, false, 'the same job cannot be taken again');
    } finally {
      env.cleanup();
    }
  });

  test(`at most ${MAX_JOBS} jobs; abandoning frees a slot`, () => {
    const { env, game, a } = setup();
    try {
      const jobs = (game.jobs.boardAt(a)?.jobs ?? []).filter((j) => j.type !== 'delivery');
      assert.ok(jobs.length >= 3);
      for (const j of jobs.slice(0, MAX_JOBS)) assert.ok(game.jobs.take(a.id, j.id).ok);
      // Tomorrow's board has fresh jobs; a fourth is still refused.
      env.clock.advance(86_400_000);
      const fourth = (game.jobs.boardAt(a)?.jobs ?? []).find((j) => j.type !== 'delivery') as NonNullable<ReturnType<typeof jobs.find>>;
      assert.ok(fourth && !jobs.some((j) => j.id === fourth.id), 'a new day, new jobs');
      const r = game.jobs.take(a.id, fourth.id);
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.error, 'too_many_jobs');
      assert.equal(game.jobs.list(a.id).length, MAX_JOBS, 'jobs carry over the day change');
      assert.ok(game.jobs.abandon(a.id, game.jobs.list(a.id)[0].id).ok);
      assert.ok(game.jobs.take(a.id, fourth.id).ok, 'after abandoning one');
      assert.equal(game.jobs.take(a.id, 'nonsense').ok, false);
      assert.equal(game.jobs.take(a.id, 42).ok, false);
    } finally {
      env.cleanup();
    }
  });

  test('gather: bring the materials to the board; they are used up', () => {
    const { env, game, a } = setup();
    try {
      const job = game.jobs.boardAt(a)?.jobs.find((j) => j.type === 'gather');
      assert.ok(job);
      assert.ok(game.jobs.take(a.id, job.id).ok);
      const t = game.jobs.list(a.id)[0];
      assert.equal(game.jobs.turnIn(a.id, t.id).ok, false, 'nothing gathered yet');
      a.char?.items.push(insertItem(env.ctx.db, { base: job.target.material as string, rarity: 'common', props: [], name: 'mat', namedBy: 'base', qty: (job.target.amount ?? 0) + 1 }, 'adventurer', a.id, null, true, env.clock().toISOString()));
      assert.ok(game.jobs.turnIn(a.id, t.id).ok);
      assert.equal(game.forge.totals(a.char as NonNullable<Adv['char']>)[job.target.material as 'metal'], 1, 'exactly the amount was taken');
    } finally {
      env.cleanup();
    }
  });

  test('delivery: a parcel that cannot be traded; delivered at the destination; lost where a normal adventurer falls', () => {
    const { env, game, a } = setup();
    try {
      // Discover a second settlement by standing by it.
      const other = env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind = 'settlement' AND is_start = 0 ORDER BY abs(x) + abs(y) LIMIT 1").get() as { id: string; x: number; y: number } | undefined;
      let dest = other;
      if (!dest) {
        game.ensureRing(200, 0);
        dest = env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind = 'settlement' AND is_start = 0 ORDER BY abs(x) + abs(y) LIMIT 1").get() as typeof other;
      }
      assert.ok(dest, 'a second settlement exists');
      teleport(game, a, dest.x, dest.y);
      game.attach(a.id, -1);
      game.attach(a.id, 1);
      teleport(game, a, 0, 0);
      const job = game.jobs.boardAt(a)?.jobs.find((j) => j.type === 'delivery');
      assert.ok(job, 'a delivery is offered once somewhere has been found');
      assert.ok(game.jobs.take(a.id, job.id).ok);
      const parcel = a.char?.items.find((i) => i.base === 'questparcel');
      assert.ok(parcel);
      const b = hero(game, addPlayer(env, 'Other'), 'Bea');
      game.playerConnection(b.playerId, 1);
      game.trades.open(a.id, b.id);
      const offer = game.trades.offer(a.id, [parcel.id], 0);
      assert.equal(offer.ok, false, 'a parcel cannot be traded');
      game.trades.cancelFor(a.id, 'x');
      assert.equal(game.trades.drop(a.id, parcel.id).ok, false, 'nor dropped');
      const t = game.jobs.list(a.id)[0];
      assert.equal(game.jobs.turnIn(a.id, t.id).ok, false, 'not at the origin board');
      // A normal death: the parcel goes into the pile where they fell.
      game.fallNormal(a, { plane: 'world', x: 30, y: 0 });
      assert.equal(a.char?.items.some((i) => i.base === 'questparcel'), false);
      const destPlace = env.ctx.db.prepare('SELECT x, y FROM places WHERE id = ?').get(job.target.destId as string) as { x: number; y: number };
      teleport(game, a, destPlace.x, destPlace.y);
      const lost = game.jobs.turnIn(a.id, t.id);
      assert.equal(lost.ok, false);
      if (!lost.ok) assert.equal(lost.error, 'no_parcel');
      // Positive control: pick it back up and deliver.
      const pile = game.piles(a.playerId)[0];
      teleport(game, a, pile.x, pile.y);
      assert.ok(game.loot(a.id, 'pile', pile.id).ok);
      teleport(game, a, destPlace.x, destPlace.y);
      assert.ok(game.jobs.turnIn(a.id, t.id).ok);
      assert.equal(a.char?.items.some((i) => i.base === 'questparcel'), false, 'handed over');
    } finally {
      env.cleanup();
    }
  });

  test('a shared Clear resolves for every holder: full pay for those in the fight, a small share for the rest', () => {
    const { env, game, a } = setup();
    try {
      const b = hero(game, addPlayer(env, 'Late'), 'Bea');
      const job = game.jobs.boardAt(a)?.jobs.find((j) => j.type === 'clear');
      assert.ok(job);
      assert.ok(game.jobs.take(a.id, job.id).ok);
      teleport(game, b, 0, 0);
      assert.ok(game.jobs.take(b.id, job.id).ok, 'others can hold the same Clear');
      const placeId = job.target.dungeonId as string;
      const d = game.dungeons.ensure(placeId, 2);
      assert.ok(d);
      const boss = d.groups.find((g) => g.boss) as NonNullable<typeof d>['groups'][number];
      // Not the boss: nothing resolves.
      const minion = d.groups.find((g) => !g.boss);
      if (minion) {
        game.jobs.onFightEnd(fakeFight(`d:${placeId}`, 5, 5, [a.id], ['goblin'], { source: { kind: 'dungeon', group: minion.id } }));
        assert.equal(game.jobs.list(a.id)[0].resolved, false);
      }
      game.jobs.onFightEnd(fakeFight(`d:${placeId}`, 5, 5, [a.id], ['warchief'], { source: { kind: 'dungeon', group: boss.id } }));
      const ta = game.jobs.list(a.id)[0];
      const tb = game.jobs.list(b.id)[0];
      assert.equal(ta.resolved, true);
      assert.equal(tb.resolved, true);
      assert.equal(ta.share, 1);
      assert.equal(tb.share, JOB_FIRST_SHARE);
      const ga = a.gold;
      const gb = b.gold;
      teleport(game, a, 0, 0);
      assert.ok(game.jobs.turnIn(a.id, ta.id).ok);
      assert.ok(game.jobs.turnIn(b.id, tb.id).ok);
      assert.equal(a.gold - ga, job.reward.gold);
      assert.equal(b.gold - gb, Math.round(job.reward.gold * JOB_FIRST_SHARE));
    } finally {
      env.cleanup();
    }
  });
});
