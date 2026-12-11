// Handing a job in to an NPC (11 Dec 2026): "Take the wood to the smith" was
// narrated and the job stayed open. talk_effect turn_in_job runs the board's
// own turn-in checks and payout (one transaction, never twice), only with the
// NPC present in the town where that job is paid; and the scene lists the
// jobs taken, where each is paid and whether it is ready.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeTransport } from '../ai/fake.ts';
import type { FakeTransport } from '../ai/fake.ts';
import { EARSHOT_TILES } from './dm.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, hero, teleport, wildTile } from './phase2-helpers.ts';
import { makeEnv } from './test-helpers.ts';

function setup(script: FakeTransport['script'] = []) {
  const env = makeEnv();
  const fake = fakeTransport(script);
  const game = new Game(env.ctx, { seed: 424242, rngSeed: 81, aiTransport: fake, openingScenes: false });
  const pid = addPlayer(env, 'Wren');
  const a = hero(game, pid, 'Ada');
  game.playerConnection(pid, 1);
  game.attach(a.id, 1);
  const start = game.discoveredPlaces().find((p) => p.start);
  assert.ok(start);
  const smith = game.npcs.ensure(start.id).find((n) => n.role === 'smith' && n.alive);
  assert.ok(smith);
  return { env, game, fake, pid, a, start, smith };
}

type T = ReturnType<typeof setup>;

/** Takes today's gather job at the start board and stands the adventurer beside the smith. */
function takeGather(t: T) {
  teleport(t.game, t.a, t.smith.x, t.smith.y);
  const job = t.game.jobs.boardAt(t.a)?.jobs.find((j) => j.type === 'gather');
  assert.ok(job);
  const r = t.game.jobs.take(t.a.id, job.id);
  assert.ok(r.ok);
  return { job, taken: r.taken };
}

function st(t: T, placeId: string | null) {
  return { speaker: t.a, members: [t.a], placeId, checks: [], npcId: null } as never;
}

function turnIn(t: T, npcId: number, takenId: number, placeId: string | null = t.start.id) {
  return t.game.dm.exec('talk_effect', { kind: 'turn_in_job', npc_id: npcId, lead_id: null, job_id: null, service: null, direction: null, taken_job_id: takenId }, st(t, placeId));
}

function materials(t: T, m: string): number {
  return (t.game.forge.totals(t.a.char as NonNullable<Adv['char']>) as Record<string, number>)[m] ?? 0;
}

describe('talk_effect turn_in_job', () => {
  test('to the smith in the town that posted it, with the materials: paid once, materials taken, never twice', () => {
    const t = setup();
    try {
      const { job, taken } = takeGather(t);
      const need = job.target.amount as number;
      t.game.forge.give(t.a, { [job.target.material as string]: need + 1 }, true);
      const gold = t.a.gold;
      const xp = t.a.xp;
      const r = turnIn(t, t.smith.id, taken.id);
      assert.ok(r.ok, r.text);
      assert.match(r.text, /Handed in and paid/);
      assert.equal(t.a.gold, gold + job.reward.gold);
      assert.equal(t.a.xp, xp + job.reward.xp);
      assert.equal(materials(t, job.target.material as string), 1, 'exactly the amount asked for was taken');
      assert.equal(t.game.jobs.list(t.a.id).length, 0, 'the job is done');
      const again = turnIn(t, t.smith.id, taken.id);
      assert.equal(again.ok, false, 'never twice');
      assert.equal(t.a.gold, gold + job.reward.gold, 'paid once');
      assert.equal(t.game.jobs.turnIn(t.a.id, taken.id).ok, false, 'nor again at the board');
      const lines = t.game.dm.history(t.a.id, null, 20).lines;
      assert.ok(lines.some((l) => l.kind === 'system' && /Job done/.test(l.text)));
    } finally {
      t.env.cleanup();
    }
  });

  test('refused without the materials, with the engine message; nothing paid, nothing taken', () => {
    const t = setup();
    try {
      const { job, taken } = takeGather(t);
      const need = job.target.amount as number;
      t.game.forge.give(t.a, { [job.target.material as string]: need - 1 }, true);
      const gold = t.a.gold;
      const r = turnIn(t, t.smith.id, taken.id);
      assert.equal(r.ok, false);
      assert.match(r.text, new RegExp(`You have ${need - 1} of ${need}`));
      assert.equal(t.a.gold, gold);
      assert.equal(materials(t, job.target.material as string), need - 1, 'nothing taken');
      assert.equal(t.game.jobs.list(t.a.id).length, 1, 'still open');
    } finally {
      t.env.cleanup();
    }
  });

  test('refused in the wrong town ("Turn it in at ..."), and to someone out of earshot; an unknown job id is refused', () => {
    const t = setup();
    try {
      const { job, taken } = takeGather(t);
      t.game.forge.give(t.a, { [job.target.material as string]: job.target.amount as number }, true);
      // Someone else's town.
      let other = t.env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind = 'settlement' AND is_start = 0 ORDER BY abs(x) + abs(y) LIMIT 1").get() as { id: string; x: number; y: number } | undefined;
      if (!other) {
        t.game.ensureRing(200, 0);
        other = t.env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind = 'settlement' AND is_start = 0 ORDER BY abs(x) + abs(y) LIMIT 1").get() as typeof other;
      }
      assert.ok(other, 'a second settlement exists');
      teleport(t.game, t.a, other.x, other.y);
      t.game.attach(t.a.id, -1);
      t.game.attach(t.a.id, 1);
      const theirSmith = t.game.npcs.ensure(other.id).find((n) => n.role === 'smith' && n.alive) ?? t.game.npcs.ensure(other.id).find((n) => n.alive);
      assert.ok(theirSmith);
      teleport(t.game, t.a, theirSmith.x, theirSmith.y);
      const gold = t.a.gold;
      const wrong = turnIn(t, theirSmith.id, taken.id, other.id);
      assert.equal(wrong.ok, false);
      assert.match(wrong.text, new RegExp(`Turn it in at ${job.boardName}`));
      assert.equal(t.a.gold, gold);
      // Back home, the smith 30 tiles off: out of earshot.
      teleport(t.game, t.a, t.smith.x, t.smith.y);
      t.env.ctx.db.prepare('UPDATE npcs SET x = ?, y = ? WHERE id = ?').run(t.smith.x + EARSHOT_TILES + 5, t.smith.y, t.smith.id);
      const far = turnIn(t, t.smith.id, taken.id);
      assert.equal(far.ok, false);
      assert.match(far.text, /out of sight/);
      t.env.ctx.db.prepare('UPDATE npcs SET x = ?, y = ? WHERE id = ?').run(t.smith.x, t.smith.y, t.smith.id);
      assert.equal(turnIn(t, t.smith.id, taken.id + 1000).ok, false, 'not a job they hold');
      assert.equal(turnIn(t, t.smith.id, taken.id, null).ok, false, 'an NPC who is not here');
      // Positive control: beside the right smith, it is paid.
      assert.ok(turnIn(t, t.smith.id, taken.id).ok);
      assert.equal(t.a.gold, gold + job.reward.gold);
    } finally {
      t.env.cleanup();
    }
  });

  test('a delivery is handed in at its destination only', () => {
    const t = setup();
    try {
      let dest = t.env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind = 'settlement' AND is_start = 0 ORDER BY abs(x) + abs(y) LIMIT 1").get() as { id: string; x: number; y: number } | undefined;
      if (!dest) {
        t.game.ensureRing(200, 0);
        dest = t.env.ctx.db.prepare("SELECT id, x, y FROM places WHERE kind = 'settlement' AND is_start = 0 ORDER BY abs(x) + abs(y) LIMIT 1").get() as typeof dest;
      }
      assert.ok(dest);
      teleport(t.game, t.a, dest.x, dest.y);
      t.game.attach(t.a.id, -1);
      t.game.attach(t.a.id, 1);
      teleport(t.game, t.a, t.smith.x, t.smith.y);
      const job = t.game.jobs.boardAt(t.a)?.jobs.find((j) => j.type === 'delivery');
      assert.ok(job);
      const taken = t.game.jobs.take(t.a.id, job.id);
      assert.ok(taken.ok);
      const home = turnIn(t, t.smith.id, taken.taken.id);
      assert.equal(home.ok, false, 'not at the town that posted it');
      assert.match(home.text, /Deliver it at/);
      const there = t.env.ctx.db.prepare('SELECT x, y FROM places WHERE id = ?').get(job.target.destId as string) as { x: number; y: number };
      teleport(t.game, t.a, there.x, there.y);
      const someone = t.game.npcs.ensure(job.target.destId as string).find((n) => n.alive);
      assert.ok(someone);
      teleport(t.game, t.a, someone.x, someone.y);
      const r = turnIn(t, someone.id, taken.taken.id, job.target.destId as string);
      assert.ok(r.ok, r.text);
      assert.equal(t.a.char?.items.some((i) => i.base === 'questparcel'), false, 'the parcel is handed over');
    } finally {
      t.env.cleanup();
    }
  });
});

describe('the scene lists the jobs taken', () => {
  test('title, where it is handed in (here or elsewhere), and readiness, from the same checks the turn-in uses', async () => {
    const t = setup([{ text: 'The smith eyes your empty hands.' }, { text: 'The smith nods at the pile.' }]);
    try {
      const { job, taken } = takeGather(t);
      const need = job.target.amount as number;
      t.game.dm.say(t.a.id, 'I have the wood for you.', t.smith.id);
      await t.game.dm.idle();
      const scene1 = (t.fake.requests[0].messages[0].content as Array<{ text: string }>)[1].text;
      assert.match(scene1, /Jobs this adventurer has taken \(taken job id \| title \| handed in at \| ready\?\), for talk_effect turn_in_job:/);
      assert.match(scene1, new RegExp(`- ${taken.id} \\| [^|]+ \\| ${job.boardName} \\(here\\) \\| not yet: has 0 of ${need} `));
      t.game.forge.give(t.a, { [job.target.material as string]: need }, true);
      t.env.clock.advance(5000);
      t.game.dm.say(t.a.id, 'Now I do.', t.smith.id);
      await t.game.dm.idle();
      const scene2 = (t.fake.requests[1].messages[0].content as Array<{ text: string }>)[1].text;
      assert.match(scene2, new RegExp(`- ${taken.id} \\| [^|]+ \\| ${job.boardName} \\(here\\) \\| ready: has ${need} of ${need} `));
      // Out in the wilds: still listed, and not "here".
      const [wx, wy] = wildTile(t.game);
      teleport(t.game, t.a, wx, wy);
      const scene3 = t.game.dm.sceneText(t.a, [t.a], null, false);
      assert.match(scene3, new RegExp(`- ${taken.id} \\| [^|]+ \\| ${job.boardName} \\| ready:`));
      // The DM's system prompt tells it to steer by this list.
      const sys = (t.fake.requests[0].system as Array<{ text: string }>)[0].text;
      assert.match(sys, /The scene lists the jobs the adventurer has taken/);
    } finally {
      t.env.cleanup();
    }
  });

  test('no jobs taken: no list', () => {
    const t = setup();
    try {
      assert.doesNotMatch(t.game.dm.sceneText(t.a, [t.a], null, false), /Jobs this adventurer has taken/);
      // Positive control: taking one makes the list appear.
      takeGather(t);
      assert.match(t.game.dm.sceneText(t.a, [t.a], null, false), /Jobs this adventurer has taken/);
    } finally {
      t.env.cleanup();
    }
  });
});
