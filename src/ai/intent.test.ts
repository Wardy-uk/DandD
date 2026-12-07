// Phase 3b (3a gap): the fallback intent parser answers who / what / where
// questions in the words people actually type. "Who is worth talking to
// here?" got "Nothing comes of that" in 3a; it must list the people.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseIntent } from './intent.ts';

const world = { places: [{ id: 'a', name: 'Marrowgate' }], npcs: [{ id: 7, name: 'Hale Cobb', role: 'smith' }], target: null };

describe('who / what / where, phrased naturally', () => {
  const cases: Array<[string, string]> = [
    ['Who is worth talking to here?', 'people'],
    ['Who is around here worth talking to?', 'people'],
    ["Who's here?", 'people'],
    ['Is there anyone I can talk to?', 'people'],
    ['who lives here', 'people'],
    ['Anybody about?', 'people'],
    ['Who runs this place?', 'people'],
    ['Any news?', 'news'],
    ['What are the rumours?', 'news'],
    ["What's going on around here?", 'news'],
    ['Heard anything interesting lately?', 'news'],
    ['What can I do here?', 'services'],
    ['What is there to do?', 'services'],
    ["What's here?", 'services'],
    ['Where can I go from here?', 'places'],
    ["What's nearby?", 'places'],
    ['Anything interesting near here?', 'places'],
    ['Meditate', 'rest'],
    ['I pray to the old gods', 'rest'],
    ['drink a potion', 'potion'],
    ['I use my potion', 'potion'],
    ['buy a potion', 'service'],
  ];
  for (const [text, k] of cases) {
    test(`"${text}" -> ${k}`, () => {
      assert.equal(parseIntent(text, world).k, k);
    });
  }

  test('the old phrasings still mean what they meant (positive controls)', () => {
    assert.deepEqual(parseIntent('go to Marrowgate', world), { k: 'travel', placeId: 'a', name: 'Marrowgate' });
    assert.deepEqual(parseIntent('talk to Hale', world), { k: 'talk', npcId: 7 });
    assert.deepEqual(parseIntent('any work on the board?', world), { k: 'service', service: 'board' });
    assert.deepEqual(parseIntent("what's that smoke?", world), { k: 'look' });
    assert.deepEqual(parseIntent('sing a song about cheese', world), { k: 'unknown' });
  });
});
