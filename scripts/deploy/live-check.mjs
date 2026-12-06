// Live check of Quest v2 through the real Funnel address. Usage: node scripts/deploy/live-check.mjs <invite-token> [username]
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');
const PUB = 'https://pi-apps.tailecb90f.ts.net/quest';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const token = process.argv[2];
const pw = randomBytes(12).toString('hex');
const USER = process.argv[3] || `check-${randomBytes(3).toString('hex')}`;
console.log('username:', USER, '(remove it in NEURO afterwards)');
let res = await fetch(`${PUB}/api/invite/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: USER, password: pw }) });
const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
log('accept invite:', res.status, JSON.stringify(await res.json()));
res = await fetch(`${PUB}/api/adventurers`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ name: 'Test Walker' }) });
const adv = await res.json();
log('create adventurer:', res.status, JSON.stringify(adv).slice(0, 120));
const advId = adv.adventurer ? adv.adventurer.id : adv.id;

const ws = new WebSocket(`${PUB.replace('https', 'wss')}/ws`, { headers: { cookie } });
const msgs = [];
let pos = null;
ws.on('message', (d) => { const m = JSON.parse(d.toString()); msgs.push(m); if (m.t === 'pos' && m.id === advId) pos = [m.x, m.y, m.moving]; });
await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
log('websocket through Funnel /quest/ws: open');
ws.send(JSON.stringify({ t: 'play', id: advId }));
await sleep(1500);
log('playing:', msgs.some((m) => m.t === 'playing'));
let moved = false;
for (const [dx, dy] of [[20, 0], [0, 20], [-20, 0], [0, -20], [15, 15]]) {
  const n = msgs.length;
  ws.send(JSON.stringify({ t: 'move', x: dx, y: dy }));
  await sleep(1500);
  const reply = msgs.slice(n).find((m) => m.t === 'path' || m.t === 'error');
  if (reply && reply.t === 'path') { log(`move to ${dx},${dy}: path accepted`); moved = true; break; }
  log(`move to ${dx},${dy}:`, reply ? JSON.stringify(reply).slice(0, 100) : 'no reply');
}
if (moved) { for (let i = 0; i < 40; i++) { await sleep(500); if (pos && pos[2] === false && i > 2) break; } }
log('position now:', pos ? `${pos[0]},${pos[1]}` : 'unknown', `| pos updates received: ${msgs.filter((m) => m.t === 'pos').length}`);
res = await fetch(`${PUB}/api/world`, { headers: { cookie } });
const w = await res.json();
log('world:', res.status, `places found: ${(w.places || []).map((p) => `${p.name} (${p.kind})`).join(', ') || 'none'}`);
ws.close();
await sleep(500);
