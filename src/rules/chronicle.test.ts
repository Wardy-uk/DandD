// Phase 4a: the chronicle's retrieval and pruning (pure).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CHRONICLE_PRUNE_DAYS, FACTS_MAX, FACTS_TOKENS, factTokens, prunable, selectFacts } from './chronicle.ts';
import type { Fact } from './chronicle.ts';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const DAY = 86_400_000;

function fact(id: number, o: Partial<Fact> = {}): Fact {
  return { id, ts: NOW - DAY, kind: 'fight_won', weight: 1, text: `Fact ${id}.`, tags: [], ...o };
}

describe('retrieval', () => {
  test('only facts tagged with something wanted are picked, oldest first', () => {
    const facts = [
      fact(1, { tags: [{ kind: 'place', ref: 'p1' }], ts: NOW - 2 * DAY }),
      fact(2, { tags: [{ kind: 'place', ref: 'elsewhere' }] }),
      fact(3, { tags: [{ kind: 'adv', ref: '7' }], ts: NOW - 3 * DAY }),
      fact(4, { tags: [{ kind: 'npc', ref: '12' }] }),
      fact(5, { tags: [{ kind: 'faction', ref: '0_0_f1' }] }),
      fact(6, { tags: [{ kind: 'arc', ref: '3' }] }),
    ];
    const got = selectFacts(facts, { adv: 7, places: ['p1'], npcs: [12], factions: ['0_0_f1'], arcs: [3] }, NOW).map((f) => f.id);
    assert.deepEqual(got, [3, 1, 4, 5, 6]);
    assert.deepEqual(selectFacts(facts, {}, NOW), [], 'nothing wanted, nothing picked');
  });

  test('capped at FACTS_MAX facts and FACTS_TOKENS tokens; heavier and newer facts win', () => {
    const many = Array.from({ length: 40 }, (_, i) => fact(i + 1, { tags: [{ kind: 'place', ref: 'p' }], ts: NOW - i * 3_600_000, weight: i === 39 ? 3 : 1 }));
    const got = selectFacts(many, { places: ['p'] }, NOW);
    assert.equal(got.length, FACTS_MAX);
    assert.ok(got.some((f) => f.id === 40), 'the old but weighty fact is kept');
    assert.ok(got.some((f) => f.id === 1), 'the newest is kept');
    assert.ok(!got.some((f) => f.id === 30), 'an old light one is not');
    const long = Array.from({ length: 10 }, (_, i) => fact(i + 1, { tags: [{ kind: 'place', ref: 'p' }], text: 'x'.repeat(400) }));
    const fit = selectFacts(long, { places: ['p'] }, NOW);
    assert.ok(fit.reduce((n, f) => n + factTokens(f.text), 0) <= FACTS_TOKENS);
    assert.ok(fit.length >= 1 && fit.length < 10, `${fit.length} long facts fit`);
  });

  test('narration for a whole table leaves private facts out (standing, talk, what an NPC thinks)', () => {
    const facts = [
      fact(1, { kind: 'standing', tags: [{ kind: 'place', ref: 'p' }, { kind: 'adv', ref: '7' }] }),
      fact(2, { kind: 'remember', tags: [{ kind: 'place', ref: 'p' }, { kind: 'adv', ref: '7' }] }),
      fact(3, { kind: 'raid', weight: 3, tags: [{ kind: 'place', ref: 'p' }] }),
    ];
    assert.deepEqual(selectFacts(facts, { adv: 7, places: ['p'], publicOnly: true }, NOW).map((f) => f.id), [3]);
    assert.deepEqual(selectFacts(facts, { adv: 7, places: ['p'] }, NOW).map((f) => f.id).sort(), [1, 2, 3], 'the adventurer’s own turn sees them');
  });

  test('review fix 4: another adventurer’s private facts never come in through a shared place, NPC or faction', () => {
    const facts = [
      fact(1, { kind: 'standing', tags: [{ kind: 'faction', ref: 'f' }, { kind: 'adv', ref: '8' }] }),
      fact(2, { kind: 'talk', tags: [{ kind: 'npc', ref: '3' }, { kind: 'adv', ref: '8' }] }),
      fact(3, { kind: 'job_done', tags: [{ kind: 'place', ref: 'p' }, { kind: 'adv', ref: '8' }] }),
      fact(4, { kind: 'arc_beat', tags: [{ kind: 'place', ref: 'p' }] }),
      fact(5, { kind: 'talk', tags: [{ kind: 'npc', ref: '3' }, { kind: 'adv', ref: '7' }] }),
      fact(6, { kind: 'found', weight: 2, tags: [{ kind: 'place', ref: 'p' }, { kind: 'adv', ref: '8' }] }),
    ];
    const want = { places: ['p'], npcs: [3], factions: ['f'] };
    assert.deepEqual(selectFacts(facts, { ...want, adv: 7 }, NOW).map((f) => f.id).sort(), [5, 6], 'only 7’s own private fact, and public ones');
    assert.deepEqual(selectFacts(facts, { ...want, adv: 8 }, NOW).map((f) => f.id).sort(), [1, 2, 3, 6], '8 sees its own');
    assert.deepEqual(selectFacts(facts, want, NOW).map((f) => f.id), [6], 'no adventurer: no private facts at all');
  });
});

describe('pruning', () => {
  test('light facts older than the cut go; weighty facts stay for good', () => {
    const old = NOW - (CHRONICLE_PRUNE_DAYS + 1) * DAY;
    assert.equal(prunable({ ts: old, weight: 1 }, NOW), true);
    assert.equal(prunable({ ts: old, weight: 2 }, NOW), true);
    assert.equal(prunable({ ts: old, weight: 3 }, NOW), false);
    assert.equal(prunable({ ts: NOW - DAY, weight: 1 }, NOW), false);
  });
});
