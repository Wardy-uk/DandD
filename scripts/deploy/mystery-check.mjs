// Live check of phase 5c (mysteries, the world clock, Open questions). Prints numbers, ids and counts only:
// never a seed's text, a DM line or a thread's question (SPOILER RULE: Nick plays this mystery).
//
//   node scripts/deploy/mystery-check.mjs <invite-token> [second-invite-token]
//     With QUEST_ADMIN_URL (e.g. http://<pi-apps tailnet address>:3012) and QUEST_ADMIN_TOKEN set it first reads
//     GET /admin/mysteries (acceptance 1: one active mystery in the start region, not the start town, at most 2
//     attempts, cost per attempt under $0.40, 2 or more routes at every stage). Then it accepts the invite as a fresh
//     check-xxxxxx player, makes a Warrior, prints the clock from the world payload (acceptance 2), walks to the
//     mystery's settlement and counts the arrival reply's sentences and the open threads (3), takes up to 10 directed
//     turns until a Found line appears, printing word and sentence counts and the median (5), reads the admin route
//     again for the next step's due time (7) and, with a second invite, walks a second check player there and checks
//     neither sees the other's rows (6). Remove the printed players in NEURO afterwards, then run `recount`.
//   node scripts/deploy/mystery-check.mjs gate <copy-of-a-backup.db> <adventurer-id>
//     Acceptance 4, on a COPY only (the engine opens it and may write): builds that adventurer's scene and a shared
//     scene with the engine and prints the mystery fact ids in each by stage against the adventurer's stage.
//   node scripts/deploy/mystery-check.mjs recount <mystery-id>
//     Acceptance 8: after the check players are removed, POST /admin/mysteries/:id/recount-contact so Nick's own
//     arrival starts the escalation clock (refused once a step has run).
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const PUB = process.env.QUEST_URL || 'https://pi-apps.tailecb90f.ts.net/quest';
const ADMIN = process.env.QUEST_ADMIN_URL || '';
const ADMIN_TOKEN = process.env.QUEST_ADMIN_TOKEN || '';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
const words = (t) => t.split(/\s+/).filter(Boolean).length;
const sentences = (t) => (t.match(/[.!?](\s|$)/g) || []).length;
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] : null);

const admin = async (method, path, body) => {
  if (!ADMIN || !ADMIN_TOKEN) return null;
  const r = await fetch(`${ADMIN}${path}`, { method, headers: { 'content-type': 'application/json', 'x-quest-admin-token': ADMIN_TOKEN }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

/** The admin view, counts only (it carries no prose by design). */
async function mysteryReport(label, startPlaceId) {
  const r = await admin('GET', '/admin/mysteries');
  if (!r) {
    log(`${label}: QUEST_ADMIN_URL / QUEST_ADMIN_TOKEN not set; admin checks skipped`);
    return null;
  }
  log(`${label}: GET /admin/mysteries ${r.status}; game clock ${r.body.clock ? clockText(r.body.clock, Date.parse(r.body.at)) : '-'}`);
  let found = null;
  for (const reg of r.body.regions || []) {
    const costs = (reg.attempts.recent || []).map((x) => x.costUsd);
    log(`  region ${reg.rx},${reg.ry}: attempts ${reg.attempts.count} (ok ${reg.attempts.ok}), cost $${reg.attempts.costUsd}, per attempt ${costs.map((c) => `$${c.toFixed(3)}`).join(', ') || '-'}${costs.some((c) => c >= 0.4) ? ' OVER $0.40' : ''}, codes ${(reg.attempts.recent || []).map((x) => x.why || 'ok').join(' | ')}`);
    for (const m of reg.mysteries) {
      const ladder = m.routesPerStage.some((s) => s.routes < 2);
      log(`  mystery ${m.id}: ${m.status} in ${m.settlementId}${m.settlementId === startPlaceId ? ' (THE START TOWN)' : ''}; ${m.stages} stages, routes ${m.routesPerStage.map((s) => `${s.stage}:${s.routes}`).join(' ')}${ladder ? ' (A STAGE WITH ONE ROUTE)' : ''}; ${m.threads} threads; steps ${m.steps.map((s) => `${s.kind}/${s.after} ${s.n}`).join(', ')}; resolution ${m.resolution}`);
      log(`    first contact ${m.firstContactAt || '-'}; harms ${m.harms.length ? m.harms.map((h) => `${h.step}:${h.kind}${h.skipped ? ` skipped ${h.skipped}` : ''}${h.appliedAt ? ' applied' : ''}${h.undoneAt ? ' undone' : ''}`).join(', ') : 'none'}; next step ${m.nextStep ? `${m.nextStep.step} ${m.nextStep.kind} due ${m.nextStep.dueGame} (real ${m.nextStep.dueAt})` : '-'}; adventurers per stage ${JSON.stringify(m.adventurersPerStage)}`);
      if (m.status === 'active' && reg.rx === 0 && reg.ry === 0) found = m;
    }
  }
  return found;
}

function clockText(c, now) {
  const g = c.gameMs + (now - Date.parse(c.epochAt)) * c.speed;
  const mins = Math.floor((((g % 86_400_000) + 86_400_000) % 86_400_000) / 60_000);
  const h = Math.floor(mins / 60);
  const phase = h >= 5 && h < 7 ? 'Dawn' : h >= 7 && h < 18 ? 'Day' : h >= 18 && h < 20 ? 'Dusk' : 'Night';
  return `${String(h).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')} · ${phase} (day ${Math.floor(g / 86_400_000) + 1})`;
}

/** A fresh check player with a Warrior, its WebSocket and story. */
async function checkPlayer(invite, name) {
  const WebSocket = require('ws');
  const user = `check-${randomBytes(3).toString('hex')}`;
  console.log('username:', user, '(remove it in NEURO afterwards)');
  let res = await fetch(`${PUB}/api/invite/${invite}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: randomBytes(12).toString('hex') }) });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  log('accept invite:', res.status);
  res = await fetch(`${PUB}/api/adventurers`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ name }) });
  const adv = await res.json();
  const advId = adv.adventurer ? adv.adventurer.id : adv.id;
  res = await fetch(`${PUB}/api/adventurers/${advId}/create`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ calling: 'warrior', stats: { might: 3, agility: 2, wits: 0, spirit: 1 }, skills: ['athletics', 'notice'], talent: 'warrior.iron_hide', deathMode: 'normal' }) });
  log(`create character ${advId}:`, res.status);
  const p = { user, cookie, advId, story: [], pos: null, msgs: [], ws: null };
  p.ws = new WebSocket(`${PUB.replace(/^http/, 'ws')}/ws`, { headers: { cookie } });
  p.ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    p.msgs.push(m);
    if (m.t === 'pos' && m.id === advId) p.pos = [m.x, m.y, m.moving];
    if (m.t === 'story' && m.line && m.line.advId === advId) p.story.push(m.line);
  });
  await new Promise((r) => p.ws.on('open', r));
  p.ws.send(JSON.stringify({ t: 'play', id: advId }));
  await sleep(2000);
  return p;
}

const get = async (p, path) => (await fetch(`${PUB}/api${path}`, { headers: { cookie: p.cookie } })).json();

/** Travel if the place is found, else hop towards it over the WebSocket. Returns true when within 3 tiles. */
async function walkTo(p, placeId, at) {
  const w = await get(p, '/world');
  const me = (w.adventurers || []).find((a) => a.id === p.advId);
  if (me) p.pos = [me.x, me.y, false];
  const known = (w.places || []).find((x) => x.id === placeId);
  const t0 = Date.now();
  if (known) {
    p.ws.send(JSON.stringify({ t: 'travel', placeId }));
    log(`travelling to ${placeId} (${p.pos ? cheb(p.pos[0], p.pos[1], at.x, at.y) : '?'} tiles)`);
    while (Date.now() - t0 < 300_000) {
      await sleep(1000);
      if (p.pos && cheb(p.pos[0], p.pos[1], at.x, at.y) <= 3 && p.pos[2] === false) return true;
    }
    return false;
  }
  log(`${placeId} is not found yet: walking there in hops`);
  for (let hop = 0; hop < 40 && Date.now() - t0 < 420_000; hop++) {
    if (!p.pos) await sleep(1000);
    if (!p.pos) continue;
    if (cheb(p.pos[0], p.pos[1], at.x, at.y) <= 3) return true;
    const step = (d) => Math.max(-24, Math.min(24, d));
    const bx = p.pos[0] + step(at.x - p.pos[0]);
    const by = p.pos[1] + step(at.y - p.pos[1]);
    let ok = false;
    for (const [ox, oy] of [[0, 0], [2, 0], [0, 2], [-2, 0], [0, -2], [4, 4], [-4, -4], [4, -4], [-4, 4]]) {
      const n = p.msgs.length;
      p.ws.send(JSON.stringify({ t: 'move', x: bx + ox, y: by + oy }));
      await sleep(1200);
      const reply = p.msgs.slice(n).find((m) => m.t === 'path' || m.t === 'error');
      if (reply && reply.t === 'path') {
        ok = true;
        break;
      }
    }
    if (!ok) {
      log(`hop ${hop}: no path from ${p.pos[0]},${p.pos[1]}`);
      return false;
    }
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      if (p.pos && p.pos[2] === false && i > 2) break;
    }
  }
  return p.pos ? cheb(p.pos[0], p.pos[1], at.x, at.y) <= 3 : false;
}

/** Counts of the DM's lines since `from` (never their words). */
function replyCounts(p, from) {
  return p.story.slice(from).filter((l) => l.kind === 'dm').map((l) => ({ words: words(l.text), sentences: sentences(l.text) }));
}
async function waitForReply(p, from, ms = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await sleep(500);
    if (p.story.slice(from).some((l) => l.kind === 'dm' || l.kind === 'npc')) {
      await sleep(4000);
      return true;
    }
  }
  return false;
}

/** The Open questions payload as counts and ids. */
async function panelCounts(p) {
  const k = await get(p, `/adventurers/${p.advId}/knowledge`);
  const threads = k.threads || [];
  const rowIds = [...(k.lines || []).map((l) => l.id), ...threads.flatMap((t) => [...t.found, ...t.nowhere, ...t.guesses].map((r) => r.id))];
  const ALLOWED = new Set(['id', 'question', 'origin', 'at', 'answered', 'found', 'nowhere', 'guesses']);
  const extra = [...new Set(threads.flatMap((t) => Object.keys(t)).filter((x) => !ALLOWED.has(x)))];
  return {
    threads: threads.length,
    open: threads.filter((t) => !t.answered).length,
    found: threads.reduce((s, t) => s + t.found.length, 0),
    nowhere: threads.reduce((s, t) => s + t.nowhere.length, 0),
    guesses: threads.reduce((s, t) => s + t.guesses.length, 0),
    threadIds: threads.map((t) => t.id),
    rowIds,
    fresh: k.fresh,
    extra,
  };
}
const show = (c) => `threads ${c.threads} (open ${c.open}, ids ${c.threadIds.join(',') || '-'}), found ${c.found}, went nowhere ${c.nowhere}, guesses ${c.guesses}, rows ${c.rowIds.length}, fresh ${c.fresh}, extra fields ${c.extra.length ? c.extra.join(',') : 'none'}`;

const TURNS = [
  'I look around carefully. What here seems out of place?',
  'I ask the nearest person what has been troubling this place lately.',
  'I ask who has seen anything strange, and when.',
  'I look closely at whatever everyone seems to avoid.',
  'I ask what people are afraid of here, and why.',
  'I search the place where the trouble seems to start.',
  'I ask whether anyone has gone missing, or come back changed.',
  'I tell the DM what I think is going on and ask what fits.',
  'I look for marks, tracks or anything left behind.',
  'I ask who would know more, and go to them.',
];

async function live() {
  const [invite, invite2] = process.argv.slice(2);
  const p = await checkPlayer(invite, 'Test Mystery');
  try {
    const w = await get(p, '/world');
    const start = (w.places || []).find((x) => x.start);
    log(`clock from the world payload: ${w.clock ? `${clockText(w.clock, Date.now())} (epoch ${w.clock.epochAt}, game ms ${w.clock.gameMs}, speed ${w.clock.speed}); compare the readout to the minute` : 'MISSING'}`);
    const m = await mysteryReport('before', start ? start.id : null);
    if (!m) {
      log('no active mystery found in the start region (or no admin access): stopping before the walk');
      return;
    }
    if (!m.settlementAt) return log('the admin view gives no settlement position: stopping');
    // 3. The hook.
    const from = p.story.length;
    const there = await walkTo(p, m.settlementId, m.settlementAt);
    log(`at ${m.settlementId}: ${there} (${p.pos ? `${p.pos[0]},${p.pos[1]}` : 'position unknown'})`);
    await waitForReply(p, from, 60_000);
    const hook = replyCounts(p, from);
    log(`arrival replies: ${hook.map((r) => `${r.words} words, ${r.sentences} sentences`).join('; ') || 'none'}${hook.some((r) => r.sentences > 8) ? ' (OVER 8 SENTENCES)' : ''}`);
    let c = await panelCounts(p);
    log(`after arrival: ${show(c)}`);
    // 5. Play: directed turns until something is filed under a thread.
    const counts = [];
    for (let i = 0; i < TURNS.length && c.found === 0; i++) {
      const n = p.story.length;
      const r = await fetch(`${PUB}/api/adventurers/${p.advId}/say`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: p.cookie }, body: JSON.stringify({ text: TURNS[i] }) });
      const got = (await waitForReply(p, n)) ? replyCounts(p, n) : [];
      for (const x of got) counts.push(x.words);
      c = await panelCounts(p);
      log(`turn ${i + 1}: say ${r.status}; reply ${got.map((x) => `${x.words} words, ${x.sentences} sentences`).join('; ') || 'none within 90 s'}; ${show(c)}`);
      await sleep(3000);
    }
    log(`turn replies: ${counts.length}, median ${median(counts) ?? '-'} words (5b's line: 70 or fewer); Found lines ${c.found}`);
    // 7. Escalation: the next step's due time after first contact.
    await mysteryReport('after first contact', start ? start.id : null);
    // 6. Isolation: a second check player at the same place.
    if (invite2) {
      const q = await checkPlayer(invite2, 'Test Mystery Two');
      try {
        const f2 = q.story.length;
        log(`second player at ${m.settlementId}: ${await walkTo(q, m.settlementId, m.settlementAt)}`);
        await waitForReply(q, f2, 60_000);
        const a = await panelCounts(p);
        const b = await panelCounts(q);
        const shared = b.rowIds.filter((id) => a.rowIds.includes(id));
        log(`second player: ${show(b)}`);
        log(`isolation: rows of the first in the second's payload: ${shared.length} (want 0)`);
      } finally {
        q.ws.close();
      }
    } else log('no second invite: isolation (acceptance 6) skipped');
    log(`clean-up: remove ${p.user}${invite2 ? ' and the second player' : ''} in NEURO, then: node scripts/deploy/mystery-check.mjs recount ${m.id}`);
  } finally {
    p.ws.close();
  }
}

async function gate(path, advId) {
  const repo = resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '../..');
  const imp = (f) => import(pathToFileURL(resolve(repo, f)).href);
  const { migrate, openDb, systemClock } = await imp('src/server/db.ts');
  const { loadConfig } = await imp('src/server/config.ts');
  const { Game } = await imp('src/server/game.ts');
  const { buildScene, buildPublicScene } = await imp('src/server/context.ts');
  console.log(`gate check on ${path} (a COPY: the engine opens it and may write to it)`);
  const db = openDb(path);
  migrate(db, systemClock);
  const config = { ...loadConfig({ QUEST_ADMIN_TOKEN: 'x'.repeat(40), QUEST_DB_PATH: path, QUEST_PUBLIC_URL: 'http://localhost/quest' }), dbPath: path };
  const game = new Game({ db, clock: systemClock, config }, { aiTransport: null, openingScenes: false });
  const a = game.adv(advId);
  if (!a) throw new Error(`no adventurer ${advId}`);
  const scenes = {
    own: buildScene(game, a, { members: [a], npcId: null, pace: 'normal', hook: false }),
    shared: buildPublicScene(game, a, [a], 'normal', null),
  };
  let bad = 0;
  for (const m of game.mysteries.all()) {
    const stage = game.mysteries.stageOf(a.id, m.id);
    const facts = db.prepare('SELECT id, stage FROM facts WHERE mystery_id = ? ORDER BY id').all(m.id);
    for (const [kind, text] of Object.entries(scenes)) {
      const shown = facts.filter((f) => new RegExp(`\\bf${f.id}\\b`).test(text));
      const above = shown.filter((f) => Number(f.stage) > stage);
      bad += above.length;
      const byStage = {};
      for (const f of shown) (byStage[f.stage] ||= []).push(Number(f.id));
      log(`mystery ${m.id} (${m.status}), adventurer ${a.id} at stage ${stage}, ${kind} scene: fact ids by stage ${JSON.stringify(byStage)}; above their stage: ${above.length ? above.map((f) => f.id).join(',') : 'none'}`);
    }
  }
  log(bad ? `FAIL: ${bad} fact(s) above the adventurer's stage` : 'pass: nothing above their stage');
  process.exit(bad ? 1 : 0);
}

async function recount(id) {
  const r = await admin('POST', `/admin/mysteries/${id}/recount-contact`, {});
  if (!r) return log('set QUEST_ADMIN_URL and QUEST_ADMIN_TOKEN');
  log(`recount-contact ${id}: ${r.status} ${JSON.stringify(r.body)}`);
}

const [mode, a1, a2] = process.argv.slice(2);
if (mode === 'gate') await gate(resolve(a1), Number(a2));
else if (mode === 'recount') await recount(Number(a1));
else if (mode) await live();
else console.log('usage: mystery-check.mjs <invite-token> [second-invite-token] | gate <copy.db> <adventurer-id> | recount <mystery-id>');
