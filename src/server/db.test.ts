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
