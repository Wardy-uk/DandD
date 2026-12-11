// Live check of phase 5a ("What now" and Go). Usage: node scripts/deploy/whatnow-check.mjs <invite-token>
// Accepts the invite as a fresh check-xxxxxx player, makes a Warrior, reads "What now" (push and HTTP),
// presses Go on the first item that has one, and prints the walk's story lines and banners for up to 60 s.
// Remove the printed player in NEURO afterwards.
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
res = await fetch(`${PUB}/api/adventurers`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ name: 'Test Goer' }) });
const adv = await res.json();
const advId = adv.adventurer ? adv.adventurer.id : adv.id;
res = await fetch(`${PUB}/api/adventurers/${advId}/create`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, skills: ['athletics', 'notice'], talent: 'warrior.iron_hide', deathMode: 'normal' }) });
log('create character:', res.status);
const ws = new WebSocket(`${PUB.replace(/^http/, 'ws')}/ws`, { headers: { cookie } });
let items = null;
const events = [];
ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  if (m.t === 'whatnow' && m.advId === advId) items = m.items;
  if (m.t === 'notice') events.push(`banner: ${m.text}`);
  if (m.t === 'story' && m.line && m.line.advId === advId && m.line.kind === 'system') events.push(`story: ${m.line.speaker ? m.line.speaker + ': ' : ''}${m.line.text}`);
  if (m.t === 'error') events.push(`error: ${m.error} ${m.message ?? ''}`);
  if (m.t === 'fight') events.push('a fight started');
});
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ t: 'play', id: advId }));
await sleep(3000);
res = await fetch(`${PUB}/api/adventurers/${advId}/whatnow`, { headers: { cookie } });
const http = await res.json();
log('whatnow HTTP:', res.status);
const list = items ?? http.items ?? [];
for (const i of list) log('  -', i.title ?? i.headline, '|', i.detail ?? i.sub, '|', i.action ?? i.button ?? '', i.key ?? '');
const goItem = list.find((i) => i.action === 'go' && i.key);
if (!goItem) { log('no item with a Go key'); process.exit(0); }
log('Go:', goItem.key);
ws.send(JSON.stringify({ t: 'go', key: goItem.key }));
for (let s = 0; s < 60; s++) {
  await sleep(1000);
  if (events.some((e) => /banner: (You are at|Stopped)/.test(e) || e === 'a fight started')) break;
}
for (const e of events) log(' ', e);
log('whatnow after:', (items ?? []).map((i) => i.title ?? i.headline).join(' / '));
ws.close();
process.exit(0);
