// Live check of Quest v2. Usage: node scripts/deploy/live-check.mjs <invite-token> [username]
// QUEST_URL overrides the address (default: the real Funnel address), e.g. QUEST_URL=http://localhost:3002/quest
// Steps: accept the invite, make an adventurer, walk over the WebSocket, then
// (phase 2) create the character fully, walk out until something attacks, and
// play that fight to the end with a simple policy. Losing is a valid finish.
// No admin secret is used.
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');
const PUB = process.env.QUEST_URL || 'https://pi-apps.tailecb90f.ts.net/quest';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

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

const ws = new WebSocket(`${PUB.replace(/^http/, 'ws')}/ws`, { headers: { cookie } });
const msgs = [];
let pos = null;
let fight = null;
let fightEnd = null;
const waiters = [];
ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  msgs.push(m);
  if (m.t === 'pos' && m.id === advId) pos = [m.x, m.y, m.moving];
  if (m.t === 'fight' && m.fight.combatants.some((c) => c.id === `h${advId}`)) fight = m.fight;
  if (m.t === 'fightEnd' && m.results.some((r) => r.advId === advId)) fightEnd = m;
  for (const w of [...waiters]) if (w.pred(m)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(m));
});
const next = (pred, ms = 5000) =>
  new Promise((resolve) => {
    const w = { pred, resolve };
    waiters.push(w);
    setTimeout(() => (waiters.includes(w) ? (waiters.splice(waiters.indexOf(w), 1), resolve(null)) : null), ms);
  });
await new Promise((r, j) => {
  ws.on('open', r);
  ws.on('error', j);
});
log(`websocket ${PUB.replace(/^http/, 'ws')}/ws: open`);
ws.send(JSON.stringify({ t: 'play', id: advId }));
await sleep(1500);
log('playing:', msgs.some((m) => m.t === 'playing'));
let moved = false;
for (const [dx, dy] of [[20, 0], [0, 20], [-20, 0], [0, -20], [15, 15]]) {
  const n = msgs.length;
  ws.send(JSON.stringify({ t: 'move', x: dx, y: dy }));
  await sleep(1500);
  const reply = msgs.slice(n).find((m) => m.t === 'path' || m.t === 'error');
  if (reply && reply.t === 'path') {
    log(`move to ${dx},${dy}: path accepted`);
    moved = true;
    break;
  }
  log(`move to ${dx},${dy}:`, reply ? JSON.stringify(reply).slice(0, 100) : 'no reply');
}
if (moved) for (let i = 0; i < 40; i++) {
  await sleep(500);
  if (pos && pos[2] === false && i > 2) break;
}
log('position now:', pos ? `${pos[0]},${pos[1]}` : 'unknown', `| pos updates received: ${msgs.filter((m) => m.t === 'pos').length}`);
res = await fetch(`${PUB}/api/world`, { headers: { cookie } });
const w = await res.json();
log('world:', res.status, `places found: ${(w.places || []).map((p) => `${p.name} (${p.kind})`).join(', ') || 'none'}`);

// ---------------------------------------------------------------------------
// Phase 2: create the character, then start and finish a fight.

res = await fetch(`${PUB}/api/adventurers/${advId}/create`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({ calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, skills: ['athletics', 'notice'], talent: 'warrior.iron_hide', deathMode: 'normal' }),
});
log('create character:', res.status, JSON.stringify(await res.json()));
res = await fetch(`${PUB}/api/adventurers/${advId}/sheet`, { headers: { cookie } });
const sheet = (await res.json()).sheet;
log('sheet:', `level ${sheet.level} ${sheet.callingName}, ${sheet.hp}/${sheet.derived.maxHp} HP, Guard ${sheet.derived.guard.total}, ${sheet.deathMode} death`);

// Walk out of town in widening legs until something attacks (a cap so it always ends).
const WALK_CAP_MS = 8 * 60_000;
const started = Date.now();
let leg = 0;
let tiles = 0;
let last = pos ? [pos[0], pos[1]] : [0, 0];
const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
while (!fight && Date.now() - started < WALK_CAP_MS) {
  const [dx, dy] = dirs[leg % dirs.length];
  const reach = 30 + 10 * Math.floor(leg / dirs.length);
  const base = leg % 2 === 0 ? [0, 0] : last;
  const tx = base[0] + dx * reach;
  const ty = base[1] + dy * reach;
  leg++;
  ws.send(JSON.stringify({ t: 'move', x: tx, y: ty }));
  const reply = await next((m) => (m.t === 'path' && m.id === advId) || m.t === 'error', 3000);
  if (!reply || reply.t === 'error') continue;
  for (let i = 0; i < 120 && !fight; i++) {
    await sleep(500);
    if (pos) {
      tiles += cheb(pos[0], pos[1], last[0], last[1]);
      last = [pos[0], pos[1]];
      if (pos[2] === false && i > 1) break;
    }
  }
}
if (!fight) {
  log(`no encounter after ${tiles} tiles and ${Math.round((Date.now() - started) / 1000)} s: the walk cap was reached`);
  ws.close();
  process.exit(1);
}
log(`encounter after about ${tiles} tiles: ${fight.combatants.filter((c) => c.side === 'foe').map((c) => c.name).join(', ')}`);

// Play it: close in and attack the nearest foe; drink the potion when low.
const me = `h${advId}`;
const act = async (a) => {
  ws.send(JSON.stringify({ t: 'fight', ...a }));
  const r = await next((m) => (m.t === 'ok' || m.t === 'error') && m.for === 'fight', 4000);
  return r && r.t === 'ok';
};
let turns = 0;
const fightStart = Date.now();
while (!fightEnd && Date.now() - fightStart < 10 * 60_000) {
  await sleep(300);
  if (!fight || fight.status !== 'active' || fight.turn?.id !== me) continue;
  turns++;
  const self = fight.combatants.find((c) => c.id === me);
  const foes = fight.combatants.filter((c) => c.side === 'foe' && c.status === 'up').sort((a, b) => cheb(a.x, a.y, self.x, self.y) - cheb(b.x, b.y, self.x, self.y));
  if (!foes.length) {
    await act({ a: 'end' });
    continue;
  }
  const potion = (self.char?.items || []).find((i) => i.base === 'potion');
  if (self.hp <= self.maxHp * 0.35 && potion && (await act({ a: 'item', item: potion.id }))) {
    log(`turn ${turns}: drank a potion`);
    await act({ a: 'end' });
    continue;
  }
  const foe = foes[0];
  if (cheb(foe.x, foe.y, self.x, self.y) > 1) {
    const spots = [];
    for (let ddy = -1; ddy <= 1; ddy++) for (let ddx = -1; ddx <= 1; ddx++) if (ddx || ddy) spots.push([foe.x + ddx, foe.y + ddy]);
    spots.sort((a, b) => cheb(a[0], a[1], self.x, self.y) - cheb(b[0], b[1], self.x, self.y));
    let ok = false;
    for (const [x, y] of spots) if (!ok) ok = await act({ a: 'move', x, y });
    if (!ok) {
      // Too far: step part of the way along the line to it.
      for (let k = 6; k >= 1 && !ok; k--) {
        const t = k / Math.max(1, cheb(foe.x, foe.y, self.x, self.y));
        ok = await act({ a: 'move', x: Math.round(self.x + (foe.x - self.x) * t), y: Math.round(self.y + (foe.y - self.y) * t) });
      }
    }
    await sleep(200);
  }
  const now = fight.combatants.find((c) => c.id === me);
  const target = fight.combatants.filter((c) => c.side === 'foe' && c.status === 'up' && cheb(c.x, c.y, now.x, now.y) <= 1)[0];
  if (target) {
    const hit = (await act({ a: 'ability', ability: 'challenge', target: target.id })) || (await act({ a: 'attack', target: target.id }));
    const last = fight.log.filter((l) => l.dice).slice(-1)[0];
    log(`turn ${turns}: ${hit ? (last ? last.text : 'attacked') : 'could not attack'}`);
  } else log(`turn ${turns}: closing in`);
  if (fight.turn?.id === me) await act({ a: 'end' });
}
if (!fightEnd) {
  log('the fight did not finish within the cap');
  ws.close();
  process.exit(1);
}
log(`fight over: ${fightEnd.status} after ${turns} turns of ours`);
for (const r of fightEnd.results) log(`  ${r.text}`);
res = await fetch(`${PUB}/api/adventurers/${advId}/sheet`, { headers: { cookie } });
const after = (await res.json()).sheet;
log('sheet after:', `level ${after.level}, XP ${after.xp}, ${after.hp}/${after.derived.maxHp} HP, scars: ${after.scars.length ? after.scars.join(', ') : 'none'}, gold ${after.gold} + ${after.goldUnbanked} unbanked`);
ws.close();
await sleep(500);
