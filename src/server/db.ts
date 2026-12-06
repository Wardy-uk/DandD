import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Config } from './config.ts';

/** Every "now" read goes through this, so tests can pin time. */
export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

export interface Ctx {
  db: DatabaseSync;
  clock: Clock;
  config: Config;
}

export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE players (
        id INTEGER PRIMARY KEY,
        username TEXT UNIQUE NOT NULL COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        removed_at TEXT
      );
      CREATE TABLE invites (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
        token_hash TEXT UNIQUE NOT NULL,
        note TEXT,
        player_id INTEGER REFERENCES players(id),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        revoked_at TEXT
      );
      CREATE INDEX invites_player ON invites(player_id);
      CREATE TABLE sessions (
        id INTEGER PRIMARY KEY,
        token_hash TEXT UNIQUE NOT NULL,
        player_id INTEGER NOT NULL REFERENCES players(id),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX sessions_player ON sessions(player_id);
    `,
  },
  {
    // Phase 1: the world, adventurers and exploration.
    version: 2,
    sql: `
      CREATE TABLE world (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        seed INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE regions (
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        name TEXT NOT NULL,
        theme TEXT NOT NULL,
        danger INTEGER NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('template', 'dm')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (rx, ry)
      );
      CREATE TABLE chunks (
        cx INTEGER NOT NULL,
        cy INTEGER NOT NULL,
        terrain BLOB NOT NULL,
        feature BLOB NOT NULL,
        height BLOB NOT NULL,
        explored BLOB NOT NULL,
        generated_at TEXT NOT NULL,
        PRIMARY KEY (cx, cy)
      );
      CREATE TABLE adventurers (
        id INTEGER PRIMARY KEY,
        player_id INTEGER NOT NULL REFERENCES players(id),
        name TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX adventurers_player ON adventurers(player_id);
      CREATE TABLE places (
        id TEXT PRIMARY KEY,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('settlement', 'dungeon', 'ruin', 'landmark')),
        name TEXT NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('template', 'dm')),
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        is_start INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        discovered_at TEXT,
        discovered_by INTEGER REFERENCES adventurers(id)
      );
      CREATE TABLE adventurer_seen (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        cx INTEGER NOT NULL,
        cy INTEGER NOT NULL,
        bits BLOB NOT NULL,
        PRIMARY KEY (adventurer_id, cx, cy)
      );
      CREATE TABLE adventurer_trail (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX adventurer_trail_adv ON adventurer_trail(adventurer_id, id);
    `,
  },
  {
    // Phase 2: characters, fights, loot, death, graves and dungeons. Every
    // existing row is kept; existing adventurers have a name only, so they
    // are marked as needing creation (created = 0) and get no invented stats.
    version: 3,
    sql: `
      ALTER TABLE adventurers ADD COLUMN plane TEXT NOT NULL DEFAULT 'world';
      ALTER TABLE adventurers ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN calling TEXT;
      ALTER TABLE adventurers ADD COLUMN stats TEXT;
      ALTER TABLE adventurers ADD COLUMN skills TEXT;
      ALTER TABLE adventurers ADD COLUMN talents TEXT;
      ALTER TABLE adventurers ADD COLUMN level INTEGER;
      ALTER TABLE adventurers ADD COLUMN xp INTEGER;
      ALTER TABLE adventurers ADD COLUMN hp INTEGER;
      ALTER TABLE adventurers ADD COLUMN scars TEXT;
      ALTER TABLE adventurers ADD COLUMN death_mode TEXT CHECK (death_mode IN ('normal', 'hardcore'));
      ALTER TABLE adventurers ADD COLUMN gold INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN gold_unbanked INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN pool INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN safe_place TEXT;
      ALTER TABLE adventurers ADD COLUMN deeds TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE adventurers ADD COLUMN died_at TEXT;
      ALTER TABLE places ADD COLUMN shrine INTEGER NOT NULL DEFAULT 0;
      UPDATE places SET shrine = 1 WHERE kind = 'landmark' AND name LIKE '%Shrine';
      CREATE TABLE items (
        -- AUTOINCREMENT: an item id is never reused, so a stale or repeated
        -- request can never land on a different item.
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        base TEXT NOT NULL,
        rarity TEXT NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare', 'legendary')),
        props TEXT NOT NULL DEFAULT '[]',
        name TEXT NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('base', 'template', 'dm')),
        holder TEXT NOT NULL CHECK (holder IN ('adventurer', 'pile', 'grave', 'parcel', 'ground')),
        holder_id INTEGER NOT NULL,
        slot TEXT CHECK (slot IN ('weapon', 'shield', 'armour', 'trinket')),
        banked INTEGER NOT NULL DEFAULT 1,
        qty INTEGER NOT NULL DEFAULT 1 CHECK (qty >= 1),
        created_at TEXT NOT NULL
      );
      CREATE INDEX items_holder ON items(holder, holder_id);
      CREATE TABLE piles (
        id INTEGER PRIMARY KEY,
        owner_id INTEGER NOT NULL REFERENCES adventurers(id),
        plane TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        gold INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        taken_at TEXT
      );
      CREATE TABLE graves (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        plane TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        name TEXT NOT NULL,
        calling TEXT NOT NULL,
        level INTEGER NOT NULL,
        deeds TEXT NOT NULL,
        killed_by TEXT,
        gold INTEGER NOT NULL DEFAULT 0,
        died_at TEXT NOT NULL
      );
      CREATE TABLE dungeons (
        place_id TEXT PRIMARY KEY REFERENCES places(id),
        size INTEGER NOT NULL,
        danger INTEGER NOT NULL,
        terrain BLOB NOT NULL,
        feature BLOB NOT NULL,
        height BLOB NOT NULL,
        explored BLOB NOT NULL,
        plan TEXT NOT NULL,
        groups TEXT NOT NULL,
        chests TEXT NOT NULL,
        generated_at TEXT NOT NULL
      );
      CREATE TABLE fights (
        id INTEGER PRIMARY KEY,
        plane TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'won', 'lost', 'escaped')),
        state TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX fights_status ON fights(status);
      CREATE TABLE parcels (
        id INTEGER PRIMARY KEY,
        from_id INTEGER NOT NULL REFERENCES adventurers(id),
        to_id INTEGER NOT NULL REFERENCES adventurers(id),
        gold INTEGER NOT NULL DEFAULT 0,
        fee INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        returned_at TEXT
      );
      CREATE INDEX parcels_to ON parcels(to_id);
      CREATE INDEX parcels_from ON parcels(from_id);
      CREATE TABLE jobs_taken (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        job_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('bounty', 'clear', 'delivery', 'gather')),
        spec TEXT NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0,
        share REAL NOT NULL DEFAULT 1,
        item_id INTEGER,
        taken_at TEXT NOT NULL,
        resolved_at TEXT,
        done_at TEXT,
        abandoned_at TEXT
      );
      CREATE UNIQUE INDEX jobs_taken_once ON jobs_taken(adventurer_id, job_id);
      CREATE TABLE ground (
        item_id INTEGER PRIMARY KEY REFERENCES items(id),
        plane TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        dropped_by INTEGER REFERENCES adventurers(id),
        dropped_at TEXT NOT NULL
      );
    `,
  },
];

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

/** Runs fn inside BEGIN IMMEDIATE ... COMMIT, rolling back on any throw. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null } | undefined;
  return row?.v ?? 0;
}

/** Applies every migration above the current schema_version, each in its own transaction. */
export function migrate(db: DatabaseSync, clock: Clock, migrations: Migration[] = MIGRATIONS): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const current = schemaVersion(db);
  const pending = [...migrations].filter((m) => m.version > current).sort((a, b) => a.version - b.version);
  for (const m of pending) {
    tx(db, () => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(m.version, clock().toISOString());
    });
  }
  return schemaVersion(db);
}
