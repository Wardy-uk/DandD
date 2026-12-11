// The admin repair route (11 Dec 2026): a job the DM narrated as done but the
// engine never paid. POST /admin/adventurers/:id/jobs/:takenId/credit pays a
// taken, open job in full through the same payout as the board, with no
// location or materials checks and nothing taken from the pack; never twice.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeTransport } from '../ai/fake.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, hero, teleport } from './phase2-helpers.ts';
import { createAdminApp } from './routes-admin.ts';
import { ADMIN_TOKEN, call, listen, makeEnv } from './test-helpers.ts';

const AUTH = { 'x-quest-admin-token': ADMIN_TOKEN };

async function setup() {
  const env = makeEnv();
  const game = new Game(env.ctx, { seed: 424242, rngSeed: 81, aiTransport: fakeTransport([]), openingScenes: false });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  const start = game.discoveredPlaces().find((p) => p.start);
  assert.ok(start);
  teleport(game, a, start.x, start.y);
  const job = game.jobs.boardAt(a)?.jobs.find((j) => j.type === 'gather');
  assert.ok(job);
  const r = game.jobs.take(a.id, job.id);
  assert.ok(r.ok);
  const server = await listen(createAdminApp(env.ctx, game));
  const credit = (advId: number, takenId: number, opts: Parameters<typeof call>[3] = {}) =>
    call(server.url, 'POST', `/admin/adventurers/${advId}/jobs/${takenId}/credit`, { ...opts, headers: { ...AUTH, ...opts.headers } });
  const done = async () => {
    await server.close();
    env.cleanup();
  };
  return { env, game, a, job, taken: r.taken, credit, done, url: server.url };
}

function material(game: Game, a: Adv, m: string): number {
  return (game.forge.totals(a.char as NonNullable<Adv['char']>) as Record<string, number>)[m] ?? 0;
}

function jobDoneEvents(game: Game): number {
  return (game.ctx.db.prepare("SELECT COUNT(*) AS n FROM world_events WHERE kind = 'job_done'").get() as { n: number }).n;
}

function quietly<T>(fn: () => Promise<T>): Promise<{ result: T; logged: string[] }> {
  const logged: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  };
  return fn()
    .then((result) => ({ result, logged }))
    .finally(() => {
      console.log = original;
    });
}

describe('POST /admin/adventurers/:id/jobs/:takenId/credit', () => {
  test('needs the admin token', async () => {
    const t = await setup();
    try {
      const attempts: Array<Record<string, string>> = [{}, { 'x-quest-admin-token': 'wrong' }];
      for (const headers of attempts) {
        const r = await call(t.url, 'POST', `/admin/adventurers/${t.a.id}/jobs/${t.taken.id}/credit`, { headers });
        assert.equal(r.status, 401);
      }
      assert.equal(t.game.jobs.list(t.a.id).length, 1, 'nothing paid without the token');
    } finally {
      await t.done();
    }
  });

  test('pays in full once, away from the board, takes no materials, writes an audit line; never twice', async () => {
    const t = await setup();
    try {
      const m = t.job.target.material as string;
      t.game.forge.give(t.a, { [m]: 1 }, false);
      teleport(t.game, t.a, t.a.x + 40, t.a.y + 40);
      const gold = t.a.gold;
      const xp = t.a.xp;
      const events = jobDoneEvents(t.game);
      const { result: r, logged } = await quietly(() => t.credit(t.a.id, t.taken.id));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true);
      assert.equal(r.body.gold, t.job.reward.gold);
      assert.equal(r.body.xp, t.job.reward.xp);
      assert.equal(r.body.title, t.job.title);
      assert.equal(t.a.gold, gold + t.job.reward.gold);
      assert.equal(t.a.xp, xp + t.job.reward.xp, 'XP gained through gainXp');
      assert.equal(material(t.game, t.a, m), 1, 'no materials taken, though the job asked for more than were carried');
      assert.equal(t.game.jobs.list(t.a.id).length, 0, 'the job is done');
      assert.equal(jobDoneEvents(t.game), events + 1, 'one chronicle line');
      assert.ok(logged.some((l) => l.includes(`taken job ${t.taken.id}`) && l.includes('credited')), 'audit line');

      const again = await quietly(() => t.credit(t.a.id, t.taken.id));
      assert.equal(again.result.status, 409);
      assert.deepEqual(again.result.body, { error: 'already_done' });
      assert.equal(t.a.gold, gold + t.job.reward.gold, 'paid once');
      assert.equal(jobDoneEvents(t.game), events + 1);
      assert.equal(again.logged.length, 0, 'no audit line for a refusal');
    } finally {
      await t.done();
    }
  });

  test('refuses an abandoned job, an unknown job or adventurer, another adventurer\'s job, and a body', async () => {
    const t = await setup();
    try {
      const gold = t.a.gold;
      assert.equal((await t.credit(t.a.id, 999999)).status, 404);
      assert.equal((await t.credit(999999, t.taken.id)).status, 404);
      assert.equal((await t.credit(t.a.id, 0)).status, 404);
      const other = hero(t.game, addPlayer(t.env, 'Bram'), 'Bo');
      assert.equal((await t.credit(other.id, t.taken.id)).status, 404, "another adventurer's job is not found");
      const withBody = await t.credit(t.a.id, t.taken.id, { json: { gold: 1000 } });
      assert.equal(withBody.status, 400);
      assert.ok(t.game.jobs.abandon(t.a.id, t.taken.id).ok);
      const r = await t.credit(t.a.id, t.taken.id);
      assert.equal(r.status, 409);
      assert.deepEqual(r.body, { error: 'abandoned' });
      assert.equal(t.a.gold, gold, 'nothing paid');
    } finally {
      await t.done();
    }
  });
});
