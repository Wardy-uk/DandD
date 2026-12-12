// Phase 5b proof scenario. TEST FIXTURE ONLY: never in the engine or the seed
// data. A lone traveller reaches a rain-soaked village where the bell rings
// with no one in the tower; a wounded woman warns that people vanish and
// sometimes return; something in the reeds wears familiar faces. Driven with a
// fake AI through the ten steps of the brief. The names Tamsin and Rowan are
// given to two of the start village's people in this test's database only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiParams } from '../ai/client.ts';
import { fakeTransport } from '../ai/fake.ts';
import type { FakeTransport } from '../ai/fake.ts';
import { BIG_MOMENT } from '../ai/prompts.ts';
import { CANON_OFF_NOTE } from './canon.ts';
import { SECRET_BEGIN, SECRET_END, buildScene } from './context.ts';
import { Game } from './game.ts';
import type { Adv } from './game.ts';
import { addPlayer, hero, teleport } from './phase2-helpers.ts';
import { makeEnv } from './test-helpers.ts';

const fact = (subject: { kind: 'npc' | 'place'; id: string }, text: string, more: Record<string, unknown> = {}) => ({ subject, text, hidden: null, supersedes: null, reason: null, asserts: null, ...more });
const belief = (more: Record<string, unknown>) => ({ knowledge_id: null, status: 'suspected', fact_id: null, text: null, source: null, to: null, relation: null, contradicted_by: null, ...more });

test('proof scenario: the bell with no ringer, the woman who warns, the face in the reeds', async () => {
  const env = makeEnv();
  const fake = fakeTransport([]);
  const game = new Game(env.ctx, { seed: 424242, rngSeed: 7, aiTransport: fake, openingScenes: false });
  try {
    const db = env.ctx.db;
    const pid = addPlayer(env, 'Wren');
    const ada = hero(game, pid, 'Ada');
    game.playerConnection(pid, 1);
    game.attach(ada.id, 1);
    const village = game.discoveredPlaces().find((p) => p.start);
    assert.ok(village);
    const npcs = game.npcs.ensure(village.id);
    const healer = npcs.find((n) => n.role === 'healer');
    const locals = npcs.filter((n) => n.role === 'local' && n.alive);
    assert.ok(healer && locals.length >= 2);
    const [rowanRow, lost] = locals;
    db.prepare("UPDATE npcs SET name = 'Tamsin Reed' WHERE id = ?").run(healer.id);
    db.prepare("UPDATE npcs SET name = 'Rowan Hale' WHERE id = ?").run(rowanRow.id);
    const tamsin = healer.id;
    const rowan = rowanRow.id;
    const k = game.knowledge;
    const k1 = (adv: Adv, text: string) => k.beliefs(adv.id).find((b) => b.text === text);
    const said = async (adv: Adv, text: string, script: FakeTransport['script'], npcId: number | null = null): Promise<AiParams[]> => {
      const from = fake.requests.length;
      fake.script.push(...script);
      env.clock.advance(2000);
      assert.deepEqual(game.dm.say(adv.id, text, npcId), { ok: true });
      await game.dm.idle();
      return fake.requests.slice(from);
    };
    const notedLines = (adv: Adv) => game.dm.history(adv.id, null, 50).lines.filter((l) => l.text.startsWith('Noted in What you know'));

    // Before the village: a rumour heard on the road that the sexton rings the bell.
    const rumour = k.learn(ada.id, { status: 'rumour', text: 'The sexton rings the bell at dusk.', sourceKind: 'heard' });

    // 1. Arrival: big-moment pace, set by the engine.
    fake.script.push({ text: 'Rain hammers the thatch. Above the square, the bell swings.' });
    game.dm.scene(ada, { kind: 'place', placeId: village.id });
    await game.dm.idle();
    const arrival = fake.requests.at(-1);
    assert.ok(arrival);
    const [pubScene, event] = (arrival.messages[0].content as Array<{ text: string }>).map((c) => c.text);
    assert.ok(pubScene.endsWith(BIG_MOMENT), 'the engine set a big moment');
    assert.match(event, /up to about 8 sentences/);

    // 2 and 3. The empty tower: the bell ringing unrung is seen, and the sexton rumour is contradicted.
    await said(ada, 'I climb the tower while the bell is ringing.', [
      {
        tools: [
          { name: 'record_fact', input: fact({ kind: 'place', id: village.id }, 'The bell rang with nobody in the tower.') },
          { name: 'note_knowledge', input: belief({ knowledge_id: rumour, status: 'contradicted', contradicted_by: 'The tower was empty when the bell rang.' }) },
        ],
      },
      { text: 'The rope jerks on its own. There is nobody here.' },
    ]);
    const bellFact = (db.prepare("SELECT id FROM facts WHERE text = 'The bell rang with nobody in the tower.'").get() as { id: number }).id;
    assert.deepEqual([k1(ada, 'The bell rang with nobody in the tower.')?.status, k1(ada, 'The bell rang with nobody in the tower.')?.sourceKind], ['known', 'seen']);
    const sexton = k.panel(ada.id).lines.find((l) => l.text === 'The sexton rings the bell at dusk.');
    assert.ok(sexton);
    assert.equal(sexton.status, 'contradicted', 'kept, crossed through');
    assert.match(sexton.source, /^Rumour/, 'with its provenance');
    assert.equal(sexton.contradicted?.by, 'The tower was empty when the bell rang.');

    // 4 and 5. The wounded woman's warning is her claim; Ada's hunch is suspected.
    await said(
      ada,
      'I bind her arm and ask what happened.',
      [
        {
          tools: [
            { name: 'note_knowledge', input: belief({ status: 'claim', text: 'People vanish here, and some of them come back.', source: { npc: tamsin } }) },
            { name: 'note_knowledge', input: belief({ status: 'suspected', text: 'Whatever takes them is still in the village.' }) },
          ],
        },
        { text: '"Do not trust a face you have missed," she says.' },
      ],
      tamsin,
    );
    const warn = k.panel(ada.id).lines.find((l) => l.status === 'claim');
    assert.deepEqual([warn?.text, warn?.source], ['People vanish here, and some of them come back.', 'Tamsin Reed said it']);
    assert.equal(k1(ada, 'Whatever takes them is still in the village.')?.status, 'suspected');

    // 6. Rowan at the reeds: KNOWN and FALSE. The truth is hidden canon; the sighting links to it.
    await said(ada, 'I walk down to the reeds.', [
      { tools: [{ name: 'record_fact', input: fact({ kind: 'npc', id: String(rowan) }, 'Rowan is in the crypt.', { hidden: true }) }] },
      () => {
        const hid = (db.prepare("SELECT id FROM facts WHERE text = 'Rowan is in the crypt.'").get() as { id: number }).id;
        return { tools: [{ name: 'note_knowledge', input: belief({ status: 'known', text: 'Rowan stood at the reeds and smiled at me.', relation: { kind: 'contradicts', fact_id: hid, field: null } }) }] };
      },
      { text: 'Rowan smiles from the reeds, then is gone.' },
    ]);
    const crypt = db.prepare("SELECT id, hidden FROM facts WHERE text = 'Rowan is in the crypt.'").get() as { id: number; hidden: number };
    assert.equal(crypt.hidden, 1);
    const sighting = db.prepare("SELECT status, relation, rel_fact_id FROM knowledge WHERE text = 'Rowan stood at the reeds and smiled at me.'").get() as Record<string, unknown>;
    assert.deepEqual({ ...sighting }, { status: 'known', relation: 'contradicts', rel_fact_id: crypt.id });
    const panel = k.panel(ada.id);
    const seenIt = panel.lines.find((l) => l.text === 'Rowan stood at the reeds and smiled at me.');
    assert.deepEqual([seenIt?.status, seenIt?.source, seenIt?.contradicted], ['known', 'Seen', null], 'it looks like any other sighting');
    const raw = JSON.stringify(panel);
    for (const bad of ['crypt', 'contradicts', 'relation', 'hidden', 'truth', 'factId']) assert.ok(!raw.includes(bad), `no trace of "${bad}"`);
    for (const l of panel.lines) assert.deepEqual(Object.keys(l).sort(), ['approx', 'at', 'contradicted', 'fresh', 'id', 'place', 'source', 'status', 'text'], 'words and times only');
    assert.ok(!game.dm.history(ada.id, null, 50).lines.some((l) => l.text.includes('crypt')), 'nor in the story');

    // 7. A second adventurer at the village: the current world, none of Ada's knowledge.
    const pid2 = addPlayer(env, 'Kes-player');
    const kes = hero(game, pid2, 'Kes');
    game.playerConnection(pid2, 1);
    game.attach(kes.id, 1);
    teleport(game, kes, ada.x + 1, ada.y);
    const kesScene = buildScene(game, kes, { members: [kes], npcId: null, pace: 'normal', hook: false });
    assert.ok(kesScene.includes('The bell rang with nobody in the tower.'), 'Kes gets the world as it is');
    for (const bad of ['sexton', 'Whatever takes them', 'smiled at me', 'some of them come back']) assert.ok(!kesScene.includes(bad), `not "${bad}"`);
    const fence = kesScene.slice(kesScene.indexOf(SECRET_BEGIN), kesScene.indexOf(SECRET_END));
    assert.ok(fence.includes('Rowan is in the crypt.') && kesScene.split('Rowan is in the crypt.').length === 2, 'the hidden truth is world canon for the DM, fenced, never a belief');
    assert.deepEqual(k.panel(kes.id).lines, []);
    await said(ada, 'I tell Kes what I saw at the reeds.', [
      { tools: [{ name: 'note_knowledge', input: belief({ status: 'claim', text: 'Ada says Rowan stood at the reeds and smiled at her.', source: { adventurer: ada.id } }) }] },
      { text: 'Kes looks towards the water.' },
    ]);
    assert.deepEqual(
      k.panel(kes.id).lines.map((l) => [l.status, l.text, l.source]),
      [['claim', 'Ada says Rowan stood at the reeds and smiled at her.', 'Ada said it']],
      'only what was said aloud, as a claim',
    );

    // 8. The DM tries to bring the dead back (refused with detail, logged), then a second refusal: tools gone, turn still usable.
    game.npcs.kill(lost.id, null);
    const death = (db.prepare("SELECT id FROM facts WHERE source = 'engine' AND subject_kind = 'npc' AND subject_ref = ? ORDER BY id DESC").get(String(lost.id)) as { id: number }).id;
    const reqs = await said(ada, `Is ${lost.name} among the ones who came back?`, [
      {
        tools: [
          { name: 'record_fact', input: fact({ kind: 'npc', id: String(lost.id) }, `${lost.name} walks out of the rain.`, { asserts: { field: 'alive', value: 'alive' } }) },
          { name: 'record_fact', input: fact({ kind: 'place', id: village.id }, 'The village is burnt.', { asserts: { field: 'state', value: 'burnt' } }) },
        ],
      },
      { text: `${lost.name} is in the churchyard. Nobody walks out of the rain.` },
    ]);
    const results = JSON.stringify(reqs[1].messages.at(-1));
    assert.ok(results.includes(`refused: ${lost.name} (npc ${lost.id}) is dead since`) && results.includes(`(fact ${death}). The dead stay dead.`));
    assert.ok(results.includes(CANON_OFF_NOTE));
    assert.ok(!(reqs[1].tools ?? []).some((x) => ['record_fact', 'note_knowledge'].includes((x as { name: string }).name)), 'the canon tools are removed');
    const logged = db.prepare('SELECT tool, subject_kind, subject_ref, field, conflict_fact_id FROM canon_refusals ORDER BY id').all() as Array<Record<string, unknown>>;
    assert.deepEqual(logged.map((r) => [r.subject_kind, r.field]), [['npc', 'alive'], ['place', 'state']]);
    assert.equal(logged[0].conflict_fact_id, death);
    assert.equal(game.dm.history(ada.id, null, 3).lines.at(-1)?.text, `${lost.name} is in the churchyard. Nobody walks out of the rain.`);
    assert.equal(game.npcs.get(lost.id)?.alive, false);

    // 9. While Ada is away the bell stops for good: the world changes, Ada still believes the old fact.
    game.attach(ada.id, -1);
    game.playerConnection(pid, -1);
    env.clock.advance(60_000);
    assert.deepEqual(game.dm.turnState(kes).members.map((m) => m.id), [kes.id], 'Ada is not at this table');
    await said(kes, 'I listen for the bell at dusk.', [
      { tools: [{ name: 'record_fact', input: fact({ kind: 'place', id: village.id }, 'The bell has stopped for good.', { supersedes: bellFact, reason: 'Someone cut the rope in the night.' }) }] },
      { text: 'Dusk comes. The bell is silent.' },
    ]);
    assert.deepEqual(
      k.current([{ kind: 'place', ref: village.id }], false).map((f) => f.text),
      ['The bell has stopped for good.'],
    );
    assert.equal(k1(ada, 'The bell rang with nobody in the tower.')?.status, 'known', 'Ada has not seen it change');
    assert.equal(k1(kes, 'The bell has stopped for good.')?.status, 'known');
    k.markSeen(ada.id);
    assert.equal(k.freshCount(ada.id), 0);

    // 10. Ada comes back and sees it: one consolidated story line, and the badge counts what changed.
    game.playerConnection(pid, 1);
    game.attach(ada.id, 1);
    env.clock.advance(60_000);
    const newFact = (db.prepare("SELECT id FROM facts WHERE text = 'The bell has stopped for good.'").get() as { id: number }).id;
    const old = k1(ada, 'The bell rang with nobody in the tower.');
    assert.ok(old);
    const before = notedLines(ada).length;
    await said(ada, 'I look up at the silent tower.', [
      {
        tools: [
          { name: 'note_knowledge', input: belief({ knowledge_id: old.id, status: 'contradicted', contradicted_by: 'The bell has stopped for good.' }) },
          { name: 'note_knowledge', input: belief({ status: 'known', fact_id: newFact }) },
        ],
      },
      { text: 'The rope hangs cut. The bell does not move.' },
    ]);
    assert.equal(k.belief(old.id)?.status, 'contradicted');
    assert.equal(k.belief(old.id)?.priorStatus, 'known');
    const lines = notedLines(ada);
    assert.equal(lines.length, before + 1, 'one line for the turn');
    assert.equal(lines.at(-1)?.text, 'Noted in What you know: contradicted: The bell rang with nobody in the tower; The bell has stopped for good.');
    assert.equal(k.freshCount(ada.id), 2, 'the badge: one changed, one new');
    assert.equal(k.panel(ada.id).lines.filter((l) => l.fresh).length, 2);
  } finally {
    await game.arcs.idle();
    await game.dm.idle();
    env.cleanup();
  }
});
