// Live check of phase 4a arcs. Usage: node scripts/deploy/arc-check.mjs <invite-token> [username]
// Accepts the invite as a fresh check player, makes a character in the start
// town, opens the quest board (which offers an arc), accepts the offer and
// prints the arc before and after planning (the planner tier: Opus by default).
// Afterwards remove the printed player in NEURO (System -> Quest).
// QUEST_URL=http://localhost:3002/quest points it at a local server.
import { randomBytes } from 'node:crypto';

const PUB = process.env.QUEST_URL || 'https://pi-apps.tailecb90f.ts.net/quest';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const token = process.argv[2];
if (!token) {
  console.error('usage: node scripts/deploy/arc-check.mjs <invite-token> [username]');
  process.exit(2);
}
const pw = randomBytes(12).toString('hex');
const USER = process.argv[3] || `check-${randomBytes(3).toString('hex')}`;
console.log('username:', USER, '(remove it in NEURO afterwards)');

let res = await fetch(`${PUB}/api/invite/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: USER, password: pw }) });
const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
log('accept invite:', res.status);
const api = async (method, path, body) => {
  const r = await fetch(`${PUB}/api${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null;
  try {
    j = await r.json();
  } catch {
    j = null;
  }
  return { status: r.status, body: j };
};

let r = await api('POST', '/adventurers', { name: 'Arc Walker' });
const advId = r.body.adventurer ? r.body.adventurer.id : r.body.id;
log('create adventurer:', r.status, advId);
r = await api('POST', `/adventurers/${advId}/create`, { calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, skills: ['athletics', 'persuade'], talent: 'warrior.iron_hide', deathMode: 'normal' });
log('create character:', r.status);

r = await api('GET', `/adventurers/${advId}/board`);
log('open board:', r.status);
r = await api('GET', `/adventurers/${advId}/arcs`);
const offer = (r.body.arcs || []).find((a) => a.status === 'offered');
if (!offer) {
  log('FAIL: no arc offered after opening the board', JSON.stringify(r.body).slice(0, 400));
  process.exit(1);
}
log('offered:', JSON.stringify(offer).slice(0, 500));

r = await api('POST', `/adventurers/${advId}/arcs/${offer.id}/accept`, {});
log('accept:', r.status, JSON.stringify(r.body).slice(0, 300));
if (r.status !== 200) process.exit(1);

// Planning runs in the AI queue: poll until the arc's text changes or 90 s pass.
const before = JSON.stringify((r.body.arcs || []).find((a) => a.id === offer.id));
let after = before;
for (let i = 0; i < 18 && after === before; i++) {
  await sleep(5000);
  const l = await api('GET', `/adventurers/${advId}/arcs`);
  after = JSON.stringify((l.body.arcs || []).find((a) => a.id === offer.id));
}
log(after === before ? 'arc text unchanged after 90 s (template plan, or the planner was skipped)' : 'arc after planning:');
console.log(after);
