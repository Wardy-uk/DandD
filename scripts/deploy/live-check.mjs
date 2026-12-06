// Live check of Quest v2. Usage: node scripts/deploy/live-check.mjs <invite-token> [username]
// QUEST_URL overrides the address (default: the real Funnel address), e.g. QUEST_URL=http://localhost:3002/quest
// Steps: accept the invite, make an adventurer, walk over the WebSocket, then
// (phase 2) create the character fully, walk out until something attacks, and
// play that fight to the end with a simple policy. Losing is a valid finish.
// Then (phase 3) travel to the nearest known settlement, type a question to
// the DM, talk to an NPC there, and print the replies and any roll lines.
// Phase 3b: while walking, count the roamers seen (visible entities over the
// WebSocket, by kind) and walk at the first hostile one in view, so the fight
// comes from contact with something visible (its source is "roam"); report
// how many tiles that took. Every step is time-capped. No admin secret is used.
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
let failed = false;
const story = [];
const waiters = [];
// Phase 3b: roamers this adventurer has seen (id -> kind), and the latest view.
const seenRoamers = new Map();
let roamers = [];
let lifeMsgs = 0;
ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  msgs.push(m);
  if (m.t === 'pos' && m.id === advId) pos = [m.x, m.y, m.moving];
  if (m.t === 'fight' && m.fight.combatants.some((c) => c.id === `h${advId}`)) fight = m.fight;
  if (m.t === 'fightEnd' && m.results.some((r) => r.advId === advId)) fightEnd = m;
  if (m.t === 'story' && m.line && m.line.advId === advId) story.push(m.line);
  if (m.t === 'life' && m.advId === advId) {
    lifeMsgs++;
    roamers = m.entities || [];
    for (const e of roamers) seenRoamers.set(e.id, e.kind);
  }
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
      // Phase 3b: a hostile roamer in view? Walk at it (re-aimed every second) so it reaches us.
      const hostile = roamers.filter((e) => e.hostile).sort((a, b) => cheb(a.x, a.y, pos[0], pos[1]) - cheb(b.x, b.y, pos[0], pos[1]))[0];
      if (hostile && i % 2 === 0) ws.send(JSON.stringify({ t: 'move', x: hostile.x, y: hostile.y }));
      else if (pos[2] === false && i > 1) break;
    }
  }
}
const kinds = {};
for (const k of seenRoamers.values()) kinds[k] = (kinds[k] || 0) + 1;
log(`roamers seen while walking: ${seenRoamers.size} (${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}) in ${lifeMsgs} life updates over ${tiles} tiles`);
if (!seenRoamers.size) {
  log('no roamers seen at all: life on the map is not working');
  failed = true;
}
if (!fight) {
  log(`no encounter after ${tiles} tiles and ${Math.round((Date.now() - started) / 1000)} s: the walk cap was reached`);
  failed = true;
} else {
  log(`a fight started from contact (source: ${fight.source ? fight.source.kind : 'unknown'}${fight.source && fight.source.species ? `, ${fight.source.species}` : ''})`);
  if (!fight.source || (fight.source.kind !== 'roam' && fight.source.kind !== 'happening')) {
    log('the fight did not come from something visible');
    failed = true;
  }
  await playFight();
}

async function playFight() {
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
  failed = true;
  return;
}
log(`fight over: ${fightEnd.status} after ${turns} turns of ours`);
for (const r of fightEnd.results) log(`  ${r.text}`);
res = await fetch(`${PUB}/api/adventurers/${advId}/sheet`, { headers: { cookie } });
const after = (await res.json()).sheet;
log('sheet after:', `level ${after.level}, XP ${after.xp}, ${after.hp}/${after.derived.maxHp} HP, scars: ${after.scars.length ? after.scars.join(', ') : 'none'}, gold ${after.gold} + ${after.goldUnbanked} unbanked`);
}

// ---------------------------------------------------------------------------
// Phase 3: the DM. Travel to the nearest known settlement, ask a question,
// talk to someone there. Capped: 3 minutes to arrive, 90 s per reply.

const printLines = (from) => {
  for (const l of story.slice(from)) log(`  [${l.kind}] ${l.speaker ? `${l.speaker}: ` : ''}${l.text}`);
};
const waitForReply = async (from, ms = 90_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await sleep(500);
    if (story.slice(from).some((l) => l.kind === 'dm' || l.kind === 'npc')) {
      await sleep(3000); // let the rest of the turn (more lines) arrive
      return true;
    }
  }
  return false;
};
try {
  if (fightEnd || !fight) await sleep(1500);
  res = await fetch(`${PUB}/api/world`, { headers: { cookie } });
  const w2 = await res.json();
  const meNow = (w2.adventurers || []).find((a) => a.id === advId);
  const towns = (w2.places || []).filter((p) => p.kind === 'settlement');
  if (!meNow || !towns.length) throw new Error('no adventurer or no known settlement');
  towns.sort((a, b) => cheb(a.x, a.y, meNow.x, meNow.y) - cheb(b.x, b.y, meNow.x, meNow.y));
  const town = towns[0];
  if (cheb(town.x, town.y, meNow.x, meNow.y) > 3) {
    ws.send(JSON.stringify({ t: 'travel', placeId: town.id }));
    log(`travelling to ${town.name} (${cheb(town.x, town.y, meNow.x, meNow.y)} tiles)`);
    const t0 = Date.now();
    while (Date.now() - t0 < 180_000) {
      await sleep(1000);
      if (pos && cheb(pos[0], pos[1], town.x, town.y) <= 3 && pos[2] === false) break;
      if (fight && fight.status === 'active' && fight.combatants.some((c) => c.id === `h${advId}` && c.status === 'up')) {
        log('attacked on the road; the DM steps run anyway (fights stay buttons)');
        break;
      }
    }
  }
  log(`at ${town.name}: ${pos ? `${pos[0]},${pos[1]}` : 'position unknown'}`);
  let n = story.length;
  res = await fetch(`${PUB}/api/adventurers/${advId}/say`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ text: 'What is this place, and who here is worth talking to?' }) });
  log('say (question):', res.status, res.status === 202 ? '' : JSON.stringify(await res.json()));
  log((await waitForReply(n)) ? 'the DM answered:' : 'no DM reply within 90 s; lines so far:');
  printLines(n);
  res = await fetch(`${PUB}/api/world`, { headers: { cookie } });
  const npcs = ((await res.json()).npcs || []).filter((p) => p.placeId === town.id);
  const who = npcs.find((p) => p.role === 'shopkeeper') || npcs.find((p) => p.role === 'innkeeper') || npcs[0];
  if (!who) throw new Error(`nobody at ${town.name}`);
  await sleep(2500); // the per-player gap between messages
  n = story.length;
  res = await fetch(`${PUB}/api/adventurers/${advId}/say`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ text: `I try to talk ${who.name.split(' ')[0]} down on price. Any chance of a deal for a weary traveller?`, npc: who.id }),
  });
  log(`say (to ${who.name}, ${who.role}):`, res.status, res.status === 202 ? '' : JSON.stringify(await res.json()));
  log((await waitForReply(n)) ? 'replies:' : 'no reply within 90 s; lines so far:');
  printLines(n);
  const rolls = story.filter((l) => l.kind === 'roll');
  log(rolls.length ? `roll lines: ${rolls.map((l) => l.text).join(' | ')}` : 'no roll lines this time (the DM did not ask for a check)');
  res = await fetch(`${PUB}/api/adventurers/${advId}/story?limit=100`, { headers: { cookie } });
  log('story via HTTP:', res.status, `${(await res.json()).lines.length} lines kept`);
} catch (err) {
  log('DM steps failed:', err instanceof Error ? err.message : err);
  failed = true;
}
ws.close();
await sleep(500);
if (failed) process.exit(1);
