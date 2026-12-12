// Phase 5c: the proof scenario as a seed fixture (brief section 10). Invented
// text only: a rain-soaked village, a bell that rings with nobody in the
// tower, a wounded woman's warning, reeds that wear faces. Used by the tests
// and for the prompt measurements on a COPY of a database. Not a test file.

/** The seed as the model would return it (the schema's JSON), for a hamlet and two places of its region. */
export function proofSeed(p: { town: string; held: string; shut: string }): Record<string, unknown> {
  const none = { place: '', phase: '', npc: '', level: 0, stat: '', skill: '', difficulty: '', step: 0, fact: '' };
  return {
    settlement_id: p.town,
    new_people: [
      { key: 'tamsin', name: 'Tamsin Reed', role: 'local', title: 'bell warden', manner: 'wary' },
      { key: 'rowan', name: 'Rowan Hale', role: 'local', title: 'miller', manner: 'quiet' },
    ],
    ward: 'Salt lines at every door keep the reeds out.',
    hook: { about: `place:${p.town}`, text: 'Rain hammers the village. At dusk the bell in the tower rings, and the tower is empty.' },
    facts: [
      { key: 'rope', about: `place:${p.town}`, stage: 1, kind: 'clue', thread: 'bell', text: 'The bell rope is wet with river water.', glimpse: '' },
      { key: 'warn', about: 'new:tamsin', stage: 1, kind: 'clue', thread: 'bell', text: 'The wounded woman says: never answer the reeds when they call your name.', glimpse: '' },
      { key: 'ringer', about: 'thread:bell', stage: 2, kind: 'truth', thread: 'bell', text: 'Something from the reeds rings the bell to call people out.', glimpse: 'For a heartbeat you hear the bell, and feel cold water closing over your hands.' },
      { key: 'boots', about: 'new:rowan', stage: 2, kind: 'clue', thread: 'rowan', text: "Rowan's boots are by the mill door, dry.", glimpse: 'You picture a door, and something standing patiently beside it, waiting to be worn.' },
      { key: 'held', about: 'new:rowan', stage: 3, kind: 'secret', thread: 'rowan', text: 'Rowan is held under the reeds, past the old ford.', glimpse: 'For an instant you are somewhere dark and wet, and a voice you almost know is counting.' },
      { key: 'faces', about: 'thread:faces', stage: 3, kind: 'secret', thread: 'faces', text: 'The reeds wear the faces of the people they take.', glimpse: 'The reeds bend towards you, and every one of them is listening.' },
      { key: 'chapel', about: `place:${p.town}`, stage: 3, kind: 'link', thread: '', text: 'The drowned chapel once kept the reeds asleep.', glimpse: 'You smell old candle smoke where there is only water.' },
    ],
    threads: [
      { key: 'bell', question: 'Who rings the bell in the tower?', opens_at: 1, answer: 'ringer', people: ['new:tamsin'], places: [`place:${p.town}`] },
      { key: 'rowan', question: 'Where is Rowan Hale?', opens_at: 2, answer: 'held', people: ['new:rowan'], places: [`place:${p.held}`] },
      { key: 'faces', question: 'What wears the faces in the reeds?', opens_at: 3, answer: 'faces', people: [], places: [] },
    ],
    stages: [
      {
        stage: 2,
        routes: [
          { conditions: [{ ...none, kind: 'clue', fact: 'rope' }] },
          { conditions: [{ ...none, kind: 'check', stat: 'wits', skill: 'notice', difficulty: 'normal', place: `place:${p.town}` }] },
        ],
      },
      {
        stage: 3,
        routes: [
          { conditions: [{ ...none, kind: 'clue', fact: 'boots' }] },
          { conditions: [{ ...none, kind: 'place_phase', place: `place:${p.held}`, phase: 'night' }] },
        ],
      },
    ],
    escalation: [
      { after: 'midnights', n: 1, unless_stage: 3, harm: 'npc_missing', npc: 'new:rowan', place: `place:${p.held}`, species: '', reveal_stage: 3 },
      { after: 'midnights', n: 1, unless_stage: 0, harm: 'ward_fails', npc: '', place: '', species: '', reveal_stage: 0 },
      { after: 'game_days', n: 3, unless_stage: 2, harm: 'place_shuts', npc: '', place: `place:${p.shut}`, species: '', reveal_stage: 0 },
    ],
    resolution: { kind: 'npc_returned', place: '', npc: 'new:rowan', stat: '', skill: '', difficulty: '', species: '' },
  };
}

/** Every invented text in the fixture, to prove none of it reaches what it must not. */
export function proofTexts(seed: Record<string, unknown>): string[] {
  const s = seed as { hook: { text: string }; facts: Array<{ text: string }>; ward: string };
  return [s.hook.text, s.ward, ...s.facts.map((f) => f.text)];
}
