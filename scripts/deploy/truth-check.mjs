// Live check of phase 5b (truth vs belief, What you know). Usage: node scripts/deploy/truth-check.mjs <invite-token>
// Accepts the invite as a fresh check-xxxxxx player, makes a Warrior in the start town, reads What you know,
// talks to the DM three times (look around, ask what people have heard, ask what to do), then prints the DM's
// lines, any "Noted in What you know" lines, the knowledge nudges and the panel payload, checks the payload
// carries only the agreed fields, and clears the badge. Remove the printed player in NEURO afterwards.
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const PUB = process.env.QUEST_URL || 'https://pi-apps.tailecb90f.ts.net/quest';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const USER = `check-${randomBytes(3).toString('hex')}`;
console.log('username:', USER, '(remove it in NEURO afterwards)');
let res = await fetch(`${PUB}/api/invite/${process.argv[2]}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: USER, password: randomBytes(12).toString('hex') }) });
const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
log('accept invite:', res.status);
res = await fetch(`${PUB}/api/adventurers`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ name: 'Test Truth' }) });
const adv = await res.json();
const advId = adv.adventurer ? adv.adventurer.id : adv.id;
res = await fetch(`${PUB}/api/adventurers/${advId}/create`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, skills: ['athletics', 'notice'], talent: 'warrior.iron_hide', deathMode: 'normal' }) });
log('create character:', res.status);

const story = [];
const nudges = [];
const ws = new WebSocket(`${PUB.replace(/^http/, 'ws')}/ws`, { headers: { cookie } });
ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  if (m.t === 'story' && m.line && m.line.advId === advId) story.push(m.line);
  if (m.t === 'knowledge' && m.advId === advId) nudges.push(m.fresh);
});
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ t: 'play', id: advId }));
await sleep(2000);

const ALLOWED = new Set(['id', 'status', 'text', 'source', 'place', 'at', 'approx', 'contradicted', 'fresh']);
const readPanel = async (label) => {
  const r = await fetch(`${PUB}/api/adventurers/${advId}/knowledge`, { headers: { cookie } });
  const body = await r.json();
  const lines = body.lines || [];
  const extra = [...new Set(lines.flatMap((l) => Object.keys(l)).filter((k) => !ALLOWED.has(k)))];
  log(`${label}: GET knowledge ${r.status}, ${lines.length} lines, fresh ${body.fresh}, extra fields: ${extra.length ? extra.join(', ') : 'none'}`);
  for (const l of lines) log(`  [${l.status}] ${l.text} | ${l.source}${l.place ? ` · ${l.place}` : ''} · ${l.at}${l.approx ? ' (about)' : ''}${l.contradicted ? ` | contradicted: ${l.contradicted.by}` : ''}`);
  return body;
};
const waitForReply = async (from, ms = 90_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await sleep(500);
    if (story.slice(from).some((l) => l.kind === 'dm' || l.kind === 'npc')) {
      await sleep(4000);
      return true;
    }
  }
  return false;
};
const say = async (text, npc) => {
  const from = story.length;
  const r = await fetch(`${PUB}/api/adventurers/${advId}/say`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(npc ? { text, npc } : { text }) });
  log(`say "${text}":`, r.status, r.status === 202 ? '' : JSON.stringify(await r.json()));
  log((await waitForReply(from)) ? 'reply:' : 'no reply within 90 s; lines so far:');
  for (const l of story.slice(from)) {
    const words = l.text.split(/\s+/).length;
    const sentences = (l.text.match(/[.!?](\s|$)/g) || []).length;
    log(`  [${l.kind}] ${l.speaker ? `${l.speaker}: ` : ''}${l.text}${l.kind === 'dm' ? `  (${words} words, ${sentences} sentences)` : ''}`);
  }
  await sleep(3000);
};

try {
  await readPanel('before');
  await say('I look around the square. What do I see, and who is here?');
  await say('I ask the nearest person what they have heard lately, anything strange.');
  const w = await (await fetch(`${PUB}/api/world`, { headers: { cookie } })).json();
  const me = (w.adventurers || []).find((a) => a.id === advId);
  const keeper = (w.npcs || []).find((n) => n.role === 'innkeeper' && me && Math.max(Math.abs(n.x - me.x), Math.abs(n.y - me.y)) <= 8);
  if (keeper) await say('Any trouble on the roads I should know about before I head out?', keeper.id);
  else log('no innkeeper within earshot; skipped the direct question');
  await say('What should I do now?');
  const after = await readPanel('after');
  log(`knowledge nudges seen on the ws: ${nudges.length} (fresh counts: ${nudges.join(', ') || '-'})`);
  log(`"Noted in What you know" lines: ${story.filter((l) => l.kind === 'system' && /What you know/.test(l.text)).length}`);
  const r = await fetch(`${PUB}/api/adventurers/${advId}/knowledge/seen`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{}' });
  log('POST knowledge/seen:', r.status);
  const cleared = await readPanel('after opening');
  log(`badge cleared: ${cleared.fresh === 0} (was ${after.fresh})`);
} finally {
  ws.close();
}
