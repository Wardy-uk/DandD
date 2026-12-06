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
