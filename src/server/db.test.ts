import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MIGRATIONS, migrate, openDb, schemaVersion, tx } from './db.ts';
import { pinnedClock } from './test-helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'quest-db-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('openDb creates the folder, uses WAL and enforces foreign keys', () => {
  const db = openDb(join(dir, 'nested', 'deeper', 'quest.db'));
  try {
    const mode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    assert.equal(mode.journal_mode, 'wal');
    const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    assert.equal(fk.foreign_keys, 1);
  } finally {
    db.close();
  }
});

test('migrate applies every migration once, records it, and is idempotent', () => {
  const db = openDb(join(dir, 'migrate.db'));
  try {
    const clock = pinnedClock();
    assert.equal(migrate(db, clock), MIGRATIONS.length);
    assert.equal(migrate(db, clock), MIGRATIONS.length);
    const rows = db.prepare('SELECT version, applied_at FROM schema_version').all();
    assert.equal(rows.length, MIGRATIONS.length);
    assert.equal((rows[0] as { applied_at: string }).applied_at, clock().toISOString());
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => (r as { name: string }).name);
    for (const t of ['players', 'invites', 'sessions', 'schema_version']) assert.ok(tables.includes(t), t);
  } finally {
    db.close();
  }
});

test('a later migration runs on top; a failing one rolls back and leaves the version alone', () => {
  const db = openDb(join(dir, 'later.db'));
  try {
    const clock = pinnedClock();
    migrate(db, clock);
    // Relative to the newest real migration, so this keeps working as phases add more.
    const top = MIGRATIONS[MIGRATIONS.length - 1].version;
    const extra = [...MIGRATIONS, { version: top + 1, sql: 'CREATE TABLE extra (id INTEGER PRIMARY KEY);' }];
    assert.equal(migrate(db, clock, extra), top + 1);
    const broken = [...extra, { version: top + 2, sql: 'CREATE TABLE ok3 (id INTEGER); THIS IS NOT SQL;' }];
    assert.throws(() => migrate(db, clock, broken));
    assert.equal(schemaVersion(db), top + 1);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'ok3'").get(), undefined);
  } finally {
    db.close();
  }
});

test('schema rules: invite kind is checked, usernames are unique ignoring case, FKs hold', () => {
  const db = openDb(join(dir, 'rules.db'));
  try {
    migrate(db, pinnedClock());
    const now = '2026-12-06T12:00:00.000Z';
    db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run('Wren', 'x', now);
    assert.throws(() => db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run('WREN', 'x', now));
    db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run('Kestrel', 'x', now);
    assert.throws(() =>
      db.prepare('INSERT INTO invites (kind, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)').run('party', 'h1', now, now),
    );
    db.prepare('INSERT INTO invites (kind, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)').run('invite', 'h2', now, now);
    assert.throws(() =>
      db.prepare('INSERT INTO sessions (token_hash, player_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').run('s', 999, now, now, now),
    );
    db.prepare('INSERT INTO sessions (token_hash, player_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').run('s', 1, now, now, now);
  } finally {
    db.close();
  }
});

test('tx commits on success and rolls back on throw', () => {
  const db = openDb(join(dir, 'tx.db'));
  try {
    db.exec('CREATE TABLE t (v INTEGER)');
    tx(db, () => db.prepare('INSERT INTO t VALUES (1)').run());
    assert.throws(() =>
      tx(db, () => {
        db.prepare('INSERT INTO t VALUES (2)').run();
        throw new Error('boom');
      }),
    );
    const values = db.prepare('SELECT v FROM t').all().map((r) => (r as { v: number }).v);
    assert.deepEqual(values, [1]);
  } finally {
    db.close();
  }
});

test('migration 5 rebuilds places on a live schema 4 database: rows, children and foreign keys survive; new kinds allowed', () => {
  const db = openDb(join(dir, 'm5.db'));
  try {
    const clock = pinnedClock();
    migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 4));
    assert.equal(schemaVersion(db), 4);
    const now = '2026-12-06T12:00:00.000Z';
    db.prepare('INSERT INTO players (username, password_hash, created_at) VALUES (?, ?, ?)').run('Nick', 'x', now);
    db.prepare('INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, ?, 0, 0, ?, ?)').run('Wren', now, now);
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, is_start, created_at, discovered_at, discovered_by, shrine) VALUES ('0_0_0', 0, 0, 'settlement', 'Brackwell', 'dm', 0, 0, 1, ?, ?, 1, 0)").run(now, now);
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at, shrine) VALUES ('0_0_3', 0, 0, 'landmark', 'The Old Shrine', 'template', 40, 9, ?, 1)").run(now);
    db.prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, x, y, created_at) VALUES ('0_0_0', 0, 'smith', 'Agna Hale', 'template', 1, 1, ?)").run(now);
    db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (0, 0, '0_0_3', 'Lights at the shrine.', 'template', ?)").run(now);
    db.prepare("INSERT INTO wanted (adventurer_id, place_id, bounty, since, clears_at) VALUES (1, '0_0_0', 50, ?, ?)").run(now, now);
    db.prepare("INSERT INTO ai_queue (kind, target, next_at, created_at) VALUES ('region', '0,0', ?, ?)").run(now, now);
    assert.equal(migrate(db, clock), MIGRATIONS.length);
    const places = db.prepare('SELECT id, kind, name, named_by, is_start, discovered_by, shrine FROM places ORDER BY id').all();
    assert.deepEqual(places.map((p) => ({ ...p })), [
      { id: '0_0_0', kind: 'settlement', name: 'Brackwell', named_by: 'dm', is_start: 1, discovered_by: 1, shrine: 0 },
      { id: '0_0_3', kind: 'landmark', name: 'The Old Shrine', named_by: 'template', is_start: 0, discovered_by: null, shrine: 1 },
    ]);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM npcs').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ai_queue').get() as { n: number }).n, 1);
    // Foreign keys are back on and still point at the rebuilt table.
    assert.equal((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
    assert.throws(() => db.prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, x, y, created_at) VALUES ('nowhere', 0, 'smith', 'X', 'template', 1, 1, ?)").run(now));
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at) VALUES ('0_0_s0', 0, 0, 'hamlet', 'Ashcote', 'template', 60, 60, ?)").run(now);
    assert.throws(() => db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at) VALUES ('0_0_s1', 0, 0, 'castle', 'No', 'template', 70, 70, ?)").run(now));
    db.prepare("INSERT INTO ai_queue (kind, target, next_at, created_at) VALUES ('news', '0_0_0:20428', ?, ?)").run(now, now);
    assert.equal((db.prepare('SELECT sites FROM chunks LIMIT 1').get() as unknown) ?? null, null, 'chunks gained a sites column (no rows here)');
  } finally {
    db.close();
  }
});

test('phase 4a: schema 6 migrates a schema 5 database additively (rows kept, facts weighted and tagged, new tables empty)', () => {
  const db = openDb(join(dir, 'from5.db'));
  try {
    const clock = pinnedClock();
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 5)), 5);
    const now = clock().toISOString();
    db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('wren', 'x', ?)").run(now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Ada', 0, 0, ?, ?)").run(now, now);
    db.prepare("INSERT INTO regions (rx, ry, name, theme, danger, named_by, created_at) VALUES (0, 0, 'Ashford', 'meadow', 1, 'template', ?)").run(now);
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at) VALUES ('0_0_p0', 0, 0, 'settlement', 'Brackwell', 'template', 0, 0, ?)").run(now);
    const ev = db.prepare('INSERT INTO world_events (ts, kind, rx, ry, place_id, text) VALUES (?, ?, 0, 0, ?, ?)');
    ev.run(now, 'raid', '0_0_p0', 'A raid.');
    ev.run(now, 'found', '0_0_p0', 'Found.');
    ev.run(now, 'death', null, 'A death.');
    const before: Record<string, number> = {};
    for (const t of ['players', 'adventurers', 'regions', 'places', 'world_events']) before[t] = Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 6)), 6);
    for (const t of Object.keys(before)) assert.equal(Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n), before[t], `${t} kept`);
    const weights = db.prepare('SELECT kind, weight FROM world_events ORDER BY id').all() as Array<{ kind: string; weight: number }>;
    assert.deepEqual(weights.map((w) => [w.kind, w.weight]), [['raid', 3], ['found', 2], ['death', 3]]);
    const tags = db.prepare('SELECT event_id, kind, ref FROM event_tags ORDER BY event_id').all() as Array<{ event_id: number; kind: string; ref: string }>;
    assert.deepEqual(tags.map((t) => [t.event_id, t.kind, t.ref]), [[1, 'place', '0_0_p0'], [2, 'place', '0_0_p0']], 'facts tagged with the place they name');
    for (const t of ['factions', 'region_factions', 'faction_holdings', 'faction_relations', 'standing', 'standing_log', 'arcs', 'arc_beats', 'arc_members']) {
      assert.equal(Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n), 0, `${t} exists and is empty`);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    // The arcs' rules hold in the schema: one offer per player per origin, statuses checked.
    db.prepare("INSERT INTO arcs (adventurer_id, player_id, status, origin, origin_key, kind, rx, ry, danger, goal, pitch, created_at) VALUES (1, 1, 'offered', 'lead', 'lead:1', 'clear', 0, 0, 1, 'g', 'p', ?)").run(now);
    assert.throws(() => db.prepare("INSERT INTO arcs (adventurer_id, player_id, status, origin, origin_key, kind, rx, ry, danger, goal, pitch, created_at) VALUES (1, 1, 'offered', 'lead', 'lead:1', 'clear', 0, 0, 1, 'g', 'p', ?)").run(now), /UNIQUE/);
    assert.throws(() => db.prepare("INSERT INTO arcs (adventurer_id, player_id, status, origin, origin_key, kind, rx, ry, danger, goal, pitch, created_at) VALUES (1, 1, 'pondering', 'lead', 'lead:2', 'clear', 0, 0, 1, 'g', 'p', ?)").run(now), /CHECK/);
  } finally {
    db.close();
  }
});

test('phase 4b: schema 7 migrates a schema 6 database additively (every table keeps its rows; new tables empty; arcs gain world_tick)', () => {
  const db = openDb(join(dir, 'from6.db'));
  try {
    const clock = pinnedClock();
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 6)), 6);
    const now = clock().toISOString();
    db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('wren', 'x', ?)").run(now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Ada', 0, 0, ?, ?)").run(now, now);
    db.prepare("INSERT INTO regions (rx, ry, name, theme, danger, named_by, created_at) VALUES (0, 0, 'Ashford', 'meadow', 1, 'template', ?)").run(now);
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at) VALUES ('0_0_p0', 0, 0, 'settlement', 'Brackwell', 'template', 0, 0, ?)").run(now);
    db.prepare("INSERT INTO world_events (ts, kind, rx, ry, place_id, text, weight) VALUES (?, 'raid', 0, 0, '0_0_p0', 'A raid.', 3)").run(now);
    db.prepare("INSERT INTO event_tags (event_id, kind, ref) VALUES (1, 'place', '0_0_p0')").run();
    db.prepare("INSERT INTO arcs (adventurer_id, player_id, status, origin, origin_key, kind, rx, ry, danger, goal, pitch, created_at) VALUES (1, 1, 'active', 'lead', 'lead:1', 'clear', 0, 0, 1, 'g', 'p', ?)").run(now);
    db.prepare('INSERT INTO adventurer_trail (adventurer_id, x, y, at) VALUES (1, 3, 4, ?)').run(now);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    const count = (t: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    const before = Object.fromEntries(tables.map((t) => [t, count(t)]));
    assert.ok(before.arcs === 1 && before.world_events === 1 && before.adventurer_trail === 1, 'the fixture has rows to keep');
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 7)), 7);
    assert.equal(schemaVersion(db), 7);
    for (const t of tables) assert.equal(count(t), before[t] + (t === 'schema_version' ? 1 : 0), `${t} kept`);
    for (const t of ['world_ticks', 'tick_regions', 'tick_changes', 'tick_rows', 'living_state', 'region_world', 'recaps']) assert.equal(count(t), 0, `${t} exists and is empty`);
    assert.equal((db.prepare('SELECT world_tick FROM arcs WHERE id = 1').get() as { world_tick: number | null }).world_tick, null, 'an old arc is not settled by any tick');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    // The new tables' rules hold: roads and prices stay in range, one living_state row, a tick's trigger checked.
    assert.throws(() => db.prepare('INSERT INTO region_world (rx, ry, roads, prices, updated_at) VALUES (0, 0, 3, 0, ?)').run(now), /CHECK/);
    assert.throws(() => db.prepare('INSERT INTO region_world (rx, ry, roads, prices, updated_at) VALUES (0, 0, 0, 11, ?)').run(now), /CHECK/);
    assert.throws(() => db.prepare('INSERT INTO living_state (id, paused_at, updated_at) VALUES (2, NULL, ?)').run(now), /CHECK/);
    assert.throws(() => db.prepare("INSERT INTO world_ticks (trigger, status, started_at) VALUES ('cron', 'running', ?)").run(now), /CHECK/);
    assert.throws(() => db.prepare("INSERT INTO recaps (adventurer_id, since, created_at, lines, source) VALUES (99, ?, ?, '[]', 'template')").run(now, now), /FOREIGN KEY/);
  } finally {
    db.close();
  }
});

test('phase 5a: schema 9 migrates a schema 8 database additively (offers waiting are not parked or reminded, the DM may mention each once, old story lines are plain lines)', () => {
  const db = openDb(join(dir, 'from8.db'));
  try {
    const clock = pinnedClock();
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 8)), 8);
    const now = clock().toISOString();
    db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('wren', 'x', ?)").run(now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Ada', 0, 0, ?, ?)").run(now, now);
    db.prepare("INSERT INTO arcs (adventurer_id, player_id, status, origin, origin_key, kind, rx, ry, danger, goal, pitch, offer_expires_at, created_at) VALUES (1, 1, 'offered', 'lead', 'lead:1', 'clear', 0, 0, 1, 'g', 'p', ?, ?)").run(now, now);
    db.prepare("INSERT INTO arcs (adventurer_id, player_id, status, origin, origin_key, kind, rx, ry, danger, goal, pitch, created_at) VALUES (1, 1, 'active', 'lead', 'lead:2', 'clear', 0, 0, 1, 'g', 'p', ?)").run(now);
    db.prepare("INSERT INTO story_lines (adventurer_id, ts, kind, speaker, text) VALUES (1, ?, 'system', NULL, 'Something to take on.')").run(now);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    const count = (t: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    const before = Object.fromEntries(tables.map((t) => [t, count(t)]));
    assert.ok(before.arcs === 2 && before.story_lines === 1, 'the fixture has rows to keep');
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 9)), 9);
    assert.equal(schemaVersion(db), 9);
    for (const t of tables) assert.equal(count(t), before[t] + (t === 'schema_version' ? 1 : 0), `${t} kept`);
    const arcs = db.prepare('SELECT status, parked_at, reminded_at, dm_left FROM arcs ORDER BY id').all() as Array<{ status: string; parked_at: string | null; reminded_at: string | null; dm_left: number }>;
    assert.deepEqual(arcs.map((a) => [a.status, a.parked_at, a.reminded_at, a.dm_left]), [['offered', null, null, 1], ['active', null, null, 1]]);
    const line = db.prepare('SELECT text, card, arc_id FROM story_lines').get() as { text: string; card: string | null; arc_id: number | null };
    assert.deepEqual([line.text, line.card, line.arc_id], ['Something to take on.', null, null]);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 9)), 9, 'idempotent');
  } finally {
    db.close();
  }
});

test('phase 5b: schema 10 migrates a schema 9 database additively (heard leads become rumours, NPC notes become memory facts in order, approximate, at last_met)', () => {
  const db = openDb(join(dir, 'from9.db'));
  try {
    const clock = pinnedClock();
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 9)), 9);
    const now = clock().toISOString();
    db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('wren', 'x', ?)").run(now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Ada', 0, 0, ?, ?)").run(now, now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Bo', 0, 0, ?, ?)").run(now, now);
    db.prepare("INSERT INTO regions (rx, ry, name, theme, danger, named_by, created_at) VALUES (0, 0, 'Ashford', 'meadow', 1, 'template', ?)").run(now);
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at) VALUES ('0_0_p0', 0, 0, 'settlement', 'Brackwell', 'template', 0, 0, ?)").run(now);
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at) VALUES ('0_0_p1', 0, 0, 'ruin', 'Old Keep', 'template', 9, 9, ?)").run(now);
    db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (0, 0, '0_0_p1', 'Stones to the north.', 'template', ?)").run(now);
    db.prepare("INSERT INTO leads (rx, ry, place_id, text, source, created_at) VALUES (0, 0, '0_0_p0', 'Bread in Brackwell.', 'template', ?)").run(now);
    db.prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, x, y, created_at) VALUES ('0_0_p0', 0, 'smith', 'Hild Wick', 'template', 0, 0, ?)").run(now);
    db.prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, x, y, created_at) VALUES ('0_0_p0', 1, 'healer', 'Marrick', 'template', 1, 0, ?)").run(now);
    db.prepare('INSERT INTO leads_heard (adventurer_id, lead_id, heard_at, from_npc) VALUES (1, 1, ?, 2)').run('2026-12-05T10:00:00.000Z');
    db.prepare('INSERT INTO leads_heard (adventurer_id, lead_id, heard_at, from_npc) VALUES (2, 2, ?, NULL)').run('2026-12-04T09:00:00.000Z');
    db.prepare('INSERT INTO leads_heard (adventurer_id, lead_id, heard_at, from_npc) VALUES (1, 2, ?, NULL)').run('2026-12-06T08:00:00.000Z');
    db.prepare('INSERT INTO npc_relations (npc_id, adventurer_id, disposition, notes, last_met) VALUES (1, 1, 2, ?, ?)').run(JSON.stringify(['Bought a sword.', 'Haggled hard.', 'Came back hurt.']), '2026-12-05T12:00:00.000Z');
    db.prepare("INSERT INTO npc_relations (npc_id, adventurer_id, disposition, notes, last_met) VALUES (2, 1, 0, '[]', NULL)").run();
    db.prepare('INSERT INTO npc_relations (npc_id, adventurer_id, disposition, notes, last_met) VALUES (1, 2, -1, ?, NULL)').run(JSON.stringify(['Owes me.']));
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    const count = (t: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    const before = Object.fromEntries(tables.map((t) => [t, count(t)]));
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 10)), 10);
    assert.equal(schemaVersion(db), 10);
    for (const t of tables) assert.equal(count(t), before[t] + (t === 'schema_version' ? 1 : 0), `${t} kept (nothing dropped or emptied)`);
    // Heard leads: rumours that point at the lead (no copied words), in the order they were heard, times and sources kept.
    const k = db.prepare('SELECT adventurer_id, status, lead_id, fact_id, text, source_kind, source_npc_id, learned_at, approx_time FROM knowledge ORDER BY id').all() as Array<Record<string, unknown>>;
    assert.deepEqual(
      k.map((r) => [r.adventurer_id, r.status, r.lead_id, r.fact_id, r.text, r.source_kind, r.source_npc_id, r.learned_at, r.approx_time]),
      [
        [2, 'rumour', 2, null, null, 'heard', null, '2026-12-04T09:00:00.000Z', 0],
        [1, 'rumour', 1, null, null, 'npc', 2, '2026-12-05T10:00:00.000Z', 0],
        [1, 'rumour', 2, null, null, 'heard', null, '2026-12-06T08:00:00.000Z', 0],
      ],
    );
    // Notes: memory facts about the adventurer, in list order (ids follow it), at last_met (else the migration's time), marked approximate.
    const f = db.prepare('SELECT id, kind, subject_kind, subject_ref, about_adv, text, source, created_at, approx_time, hidden, supersedes FROM facts ORDER BY id').all() as Array<Record<string, unknown>>;
    assert.deepEqual(
      f.map((r) => [r.kind, r.subject_kind, r.subject_ref, r.about_adv, r.text, r.source, r.approx_time, r.hidden, r.supersedes]),
      [
        ['memory', 'npc', '1', 1, 'Bought a sword.', 'migration', 1, 0, null],
        ['memory', 'npc', '1', 1, 'Haggled hard.', 'migration', 1, 0, null],
        ['memory', 'npc', '1', 1, 'Came back hurt.', 'migration', 1, 0, null],
        ['memory', 'npc', '1', 2, 'Owes me.', 'migration', 1, 0, null],
      ],
    );
    assert.deepEqual(f.slice(0, 3).map((r) => r.created_at), ['2026-12-05T12:00:00.000Z', '2026-12-05T12:00:00.000Z', '2026-12-05T12:00:00.000Z']);
    assert.match(String(f[3].created_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'no last_met: a real time, still marked approximate');
    assert.equal((db.prepare('SELECT disposition FROM npc_relations WHERE npc_id = 1 AND adventurer_id = 1').get() as { disposition: number }).disposition, 2, 'disposition stays a structured field');
    assert.deepEqual((db.prepare('SELECT knowledge_seen_at FROM adventurers ORDER BY id').all() as Array<{ knowledge_seen_at: string | null }>).map((r) => r.knowledge_seen_at), [null, null]);
    assert.equal(count('canon_refusals'), 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 10)), 10, 'idempotent');
  } finally {
    db.close();
  }
});

test('phase 5c: schema 11 migrates a schema 10 database additively (the clock epochs on the world row, new empty tables, nullable columns)', () => {
  const db = openDb(join(dir, 'from10.db'));
  try {
    const clock = pinnedClock();
    assert.equal(migrate(db, clock, MIGRATIONS.filter((m) => m.version <= 10)), 10);
    const now = clock().toISOString();
    db.prepare("INSERT INTO world (id, seed, created_at) VALUES (1, 42, ?)").run(now);
    db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('wren', 'x', ?)").run(now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Ada', 0, 0, ?, ?)").run(now, now);
    db.prepare("INSERT INTO regions (rx, ry, name, theme, danger, named_by, created_at) VALUES (0, 0, 'Ashford', 'meadow', 1, 'template', ?)").run(now);
    db.prepare("INSERT INTO places (id, rx, ry, kind, name, named_by, x, y, created_at) VALUES ('0_0_p0', 0, 0, 'settlement', 'Brackwell', 'template', 0, 0, ?)").run(now);
    db.prepare("INSERT INTO npcs (place_id, slot, role, name, named_by, x, y, created_at) VALUES ('0_0_p0', 0, 'smith', 'Hild Wick', 'template', 0, 0, ?)").run(now);
    db.prepare("INSERT INTO knowledge (adventurer_id, status, text, source_kind, learned_at) VALUES (1, 'suspected', 'The well is bad.', 'hunch', ?)").run(now);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    const count = (t: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    const before = Object.fromEntries(tables.map((t) => [t, count(t)]));
    assert.equal(migrate(db, clock), 11);
    for (const t of tables) assert.equal(count(t), before[t] + (t === 'schema_version' ? 1 : 0), `${t} kept`);
    for (const t of ['mysteries', 'mystery_attempts', 'mystery_threads', 'mystery_progress', 'adventurer_threads', 'mystery_harms']) assert.equal(count(t), 0, `${t} starts empty`);
    const w = db.prepare('SELECT clock_epoch_at, clock_game_ms FROM world').get() as { clock_epoch_at: string; clock_game_ms: number };
    assert.match(w.clock_epoch_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    assert.equal(Number(w.clock_game_ms), 8 * 3_600_000, 'day 1, 08:00');
    const k = db.prepare('SELECT thread_id, via FROM knowledge').get() as { thread_id: number | null; via: string | null };
    assert.deepEqual([k.thread_id, k.via], [null, null]);
    const n = db.prepare('SELECT missing_since, missing_mystery, mystery_id FROM npcs').get() as Record<string, unknown>;
    assert.deepEqual(Object.values(n), [null, null, null]);
    // The new CHECKs hold, NULL cases included.
    assert.throws(() => db.prepare("UPDATE knowledge SET via = 'dream'").run());
    assert.throws(() => db.prepare("INSERT INTO mystery_harms (mystery_id, step_idx, kind) VALUES (1, 0, 'npc_missing')").run(), 'neither applied nor skipped');
    assert.throws(() => db.prepare("INSERT INTO mysteries (rx, ry, place_id, status, seeded_at, seed) VALUES (0, 0, '0_0_p0', 'resolved', ?, '{}')").run(now), 'resolved needs a time');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(migrate(db, clock), 11, 'idempotent');
  } finally {
    db.close();
  }
});

test('phase 5b: a belief can never carry truth, and facts are append-only', () => {
  const db = openDb(join(dir, 'truth.db'));
  try {
    const clock = pinnedClock();
    migrate(db, clock);
    const now = clock().toISOString();
    // Truth lives only in facts and the engine's tables: no knowledge column may even be named for it.
    const cols = (db.prepare('PRAGMA table_info(knowledge)').all() as Array<{ name: string }>).map((c) => c.name);
    assert.ok(cols.length > 10);
    for (const c of cols) assert.doesNotMatch(c, /true|truth|false|correct|real/i, `knowledge.${c}`);
    db.prepare("INSERT INTO players (username, password_hash, created_at) VALUES ('wren', 'x', ?)").run(now);
    db.prepare("INSERT INTO adventurers (player_id, name, x, y, created_at, last_seen_at) VALUES (1, 'Ada', 0, 0, ?, ?)").run(now, now);
    const add = db.prepare("INSERT INTO facts (kind, subject_kind, subject_ref, text, source, created_at, supersedes, reason) VALUES ('canon', 'npc', '7', ?, 'dm', ?, ?, ?)");
    add.run('The bell rings unrung.', now, null, null);
    for (const sql of ["UPDATE facts SET text = 'x' WHERE id = 1", "UPDATE facts SET subject_ref = '8' WHERE id = 1", 'UPDATE facts SET supersedes = 1 WHERE id = 1', 'DELETE FROM facts WHERE id = 1']) {
      assert.throws(() => db.exec(sql), /append-only/, sql);
    }
    assert.throws(() => add.run('The bell is silent.', now, 1, null), /CHECK/, 'superseding needs a reason');
    add.run('The bell is silent.', now, 1, 'The rope was cut.');
    assert.throws(() => add.run('The bell rings again.', now, 1, 'A fork.'), /UNIQUE/, 'a fact is superseded at most once');
    const learn = db.prepare("INSERT INTO knowledge (adventurer_id, status, fact_id, text, relation, rel_fact_id, rel_field, source_kind, learned_at) VALUES (1, 'known', ?, ?, ?, ?, ?, 'seen', ?)");
    assert.throws(() => learn.run(1, 'and words', null, null, null, now), /CHECK/, 'one of fact, lead or own words');
    assert.throws(() => learn.run(null, 'Rowan is at the reeds.', 'contradicts', null, null, now), /CHECK/, 'a relation names its link');
    assert.throws(() => learn.run(null, 'Rowan is at the reeds.', 'contradicts', 1, 'npc:7:alive=dead', now), /CHECK/, 'one link, not two');
    learn.run(null, 'Rowan is at the reeds.', 'contradicts', 2, null, now);
  } finally {
    db.close();
  }
});
