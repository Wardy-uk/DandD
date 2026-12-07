// Phase 4b: region snapshots and rollback for the nightly world tick.
//
// While a tick changes the world, every row it touches is recorded once per
// tick in tick_rows: the BEFORE image (null for a row the tick inserted) the
// first time it is touched, and the AFTER image when its changes are sealed.
// Each row belongs to one region (where the change happened), so a snapshot
// is the rows of one (tick, region).
//
// Rollback (Nick's call, 7 Dec 2026) reverses THAT tick's own diff for that
// region only, never anything players did since: if a row it would restore
// is no longer what the tick left (a later tick or play changed it, or play
// now points at a row the tick made), it refuses and names every conflict.
// Facts the tick wrote are removed (the news stops showing them). Snapshots
// are pruned after SNAPSHOT_KEEP_DAYS.
import type { DatabaseSync } from 'node:sqlite';
import { SNAPSHOT_KEEP_DAYS } from '../rules/worldtick.ts';
import { tx } from './db.ts';

/** The tables a tick may change, and the columns that identify a row. Nothing else is ever read or written here. */
export const TABLE_KEYS: Record<string, readonly string[]> = {
  bands: ['id'],
  raids: ['id'],
  npcs: ['id'],
  leads: ['id'],
  world_events: ['id'],
  faction_holdings: ['place_id'],
  factions: ['id'],
  faction_relations: ['a', 'b'],
  region_world: ['rx', 'ry'],
  arcs: ['id'],
};

export type Key = Record<string, string | number>;

function keyCols(tbl: string): readonly string[] {
  const k = TABLE_KEYS[tbl];
  if (!k) throw new Error(`snapshot: table ${tbl} is not one a tick may change`);
  return k;
}

/** The key as stored: its values in the table's key order, as JSON. */
export function rowKey(tbl: string, key: Key): string {
  return JSON.stringify(keyCols(tbl).map((c) => key[c]));
}

function keyOf(tbl: string, stored: string): Key {
  const vals = JSON.parse(stored) as Array<string | number>;
  return Object.fromEntries(keyCols(tbl).map((c, i) => [c, vals[i]]));
}

/** A row as JSON (column order as the table has it), or null when there is no such row. */
export function readRow(db: DatabaseSync, tbl: string, key: Key): string | null {
  const cols = keyCols(tbl);
  const r = db.prepare(`SELECT * FROM ${tbl} WHERE ${cols.map((c) => `${c} = ?`).join(' AND ')}`).get(...cols.map((c) => key[c])) as Record<string, unknown> | undefined;
  return r ? JSON.stringify(r) : null;
}

/**
 * Records one tick's changes. Active only while the tick changes the world
 * synchronously (never across an await, when players may act).
 */
export class Snap {
  readonly tickId: number;
  private db: DatabaseSync;
  private rows = new Map<string, { rx: number; ry: number; tbl: string; key: Key }>();
  /** Lines (engine wording) and counts per region, written as they come. */
  regions = new Map<string, { rx: number; ry: number; rules: number; story: number }>();

  constructor(db: DatabaseSync, tickId: number) {
    this.db = db;
    this.tickId = tickId;
  }

  private region(rx: number, ry: number): { rx: number; ry: number; rules: number; story: number } {
    const k = `${rx},${ry}`;
    let r = this.regions.get(k);
    if (!r) {
      r = { rx, ry, rules: 0, story: 0 };
      this.regions.set(k, r);
    }
    return r;
  }

  /** Whether this tick has already touched a row. */
  has(tbl: string, key: Key): boolean {
    return this.rows.has(`${tbl}|${rowKey(tbl, key)}`);
  }

  private add(rx: number, ry: number, tbl: string, key: Key, before: string | null, note: string | null): void {
    const rk = rowKey(tbl, key);
    const k = `${tbl}|${rk}`;
    if (this.rows.has(k)) return; // the first before-image stands
    this.rows.set(k, { rx, ry, tbl, key });
    this.region(rx, ry);
    this.db.prepare('INSERT OR IGNORE INTO tick_rows (tick_id, rx, ry, tbl, row_key, before, note) VALUES (?, ?, ?, ?, ?, ?, ?)').run(this.tickId, rx, ry, tbl, rk, before, note);
  }

  /** Before a row is changed (or deleted): its before-image. `note` marks a change that cannot be undone. */
  touch(rx: number, ry: number, tbl: string, key: Key, note: string | null = null): void {
    this.add(rx, ry, tbl, key, readRow(this.db, tbl, key), note);
  }

  /** After a row was inserted: no before-image (rollback deletes it). */
  inserted(rx: number, ry: number, tbl: string, key: Key): void {
    this.add(rx, ry, tbl, key, null, null);
  }

  /** One change in engine wording (for the tick's detail). */
  line(rx: number, ry: number, kind: string, line: string, story = false): void {
    const r = this.region(rx, ry);
    if (story) r.story++;
    else r.rules++;
    this.db.prepare('INSERT INTO tick_changes (tick_id, rx, ry, kind, line, story) VALUES (?, ?, ?, ?, ?, ?)').run(this.tickId, rx, ry, kind, line, story ? 1 : 0);
  }

  /** The after-image of every row touched so far (re-read: a row touched again later is sealed again). */
  seal(): void {
    const up = this.db.prepare('UPDATE tick_rows SET after = ? WHERE tick_id = ? AND tbl = ? AND row_key = ?');
    for (const r of this.rows.values()) up.run(readRow(this.db, r.tbl, r.key), this.tickId, r.tbl, rowKey(r.tbl, r.key));
  }
}

export interface Conflict {
  table: string;
  row: string;
  what: string;
  at: string | null;
  by: 'play' | 'later_tick' | 'unknown';
}

interface TickRow {
  id: number;
  tbl: string;
  row_key: string;
  before: string | null;
  after: string | null;
  note: string | null;
}

/** What changed between the tick's after-image and the row now, in words (column names as stored). */
function describe(after: string | null, now: string | null): { what: string; at: string | null } {
  if (after !== null && now === null) return { what: 'the row was deleted since', at: null };
  if (after === null && now !== null) return { what: 'a row was made where the tick left none', at: null };
  const a = JSON.parse(after as string) as Record<string, unknown>;
  const n = JSON.parse(now as string) as Record<string, unknown>;
  const cols = Object.keys(n).filter((c) => JSON.stringify(a[c]) !== JSON.stringify(n[c]));
  const what = cols.map((c) => `${c} was ${JSON.stringify(a[c])} after the tick, now ${JSON.stringify(n[c])}`).join('; ');
  // When it changed, if a changed timestamp column says so.
  const ts = cols.map((c) => n[c]).find((v): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) ?? null;
  return { what: what || 'changed since', at: ts };
}

/** Rows that play has pointed at since a tick made them (a band or raid with a job or an arc on it, a lead someone heard). */
function referencedBy(db: DatabaseSync, tbl: string, key: Key): { what: string; at: string } | null {
  if (tbl === 'bands' || tbl === 'raids') {
    const id = Number(key.id);
    const pre = tbl === 'bands' ? ['band', 'broken'] : ['raid'];
    const arc = db.prepare(`SELECT id, created_at FROM arcs WHERE origin_key IN (${pre.map(() => '?').join(',')}) ORDER BY id LIMIT 1`).get(...pre.map((p) => `${p}:${id}`)) as { id: number; created_at: string } | undefined;
    if (arc) return { what: `arc ${arc.id} was offered on it`, at: arc.created_at };
    const job = db.prepare('SELECT id, taken_at FROM jobs_taken WHERE job_id LIKE ? ORDER BY id LIMIT 1').get(`%:${tbl === 'bands' ? 'b' : 'r'}${id}`) as { id: number; taken_at: string } | undefined;
    if (job) return { what: 'a job on it was taken', at: job.taken_at };
  }
  if (tbl === 'leads') {
    const h = db.prepare('SELECT heard_at FROM leads_heard WHERE lead_id = ? ORDER BY heard_at LIMIT 1').get(Number(key.id)) as { heard_at: string } | undefined;
    if (h) return { what: 'someone has heard this lead', at: h.heard_at };
  }
  return null;
}

/**
 * The conflicts that stop a (tick, region) rollback: every row it would
 * restore that is no longer the tick's after-image. Facts are never a
 * conflict (they are simply removed).
 */
export function conflicts(db: DatabaseSync, tickId: number, rx: number, ry: number): Conflict[] {
  const rows = db.prepare('SELECT id, tbl, row_key, before, after, note FROM tick_rows WHERE tick_id = ? AND rx = ? AND ry = ? ORDER BY id').all(tickId, rx, ry) as unknown as TickRow[];
  const out: Conflict[] = [];
  const later = db.prepare('SELECT t.started_at FROM tick_rows r JOIN world_ticks t ON t.id = r.tick_id WHERE r.tbl = ? AND r.row_key = ? AND r.tick_id > ? ORDER BY r.tick_id LIMIT 1');
  for (const r of rows) {
    if (r.tbl === 'world_events') continue;
    const row = `${r.tbl} ${r.row_key}`;
    if (r.note) {
      out.push({ table: r.tbl, row, what: r.note, at: null, by: 'unknown' });
      continue;
    }
    const key = keyOf(r.tbl, r.row_key);
    const now = readRow(db, r.tbl, key);
    if (now !== r.after) {
      const l = later.get(r.tbl, r.row_key, tickId) as { started_at: string } | undefined;
      const d = describe(r.after, now);
      if (l) out.push({ table: r.tbl, row, what: d.what, at: l.started_at, by: 'later_tick' });
      else out.push({ table: r.tbl, row, what: d.what, at: d.at, by: d.at ? 'play' : 'unknown' });
      continue;
    }
    if (r.before === null) {
      const ref = referencedBy(db, r.tbl, key);
      if (ref) out.push({ table: r.tbl, row, what: ref.what, at: ref.at, by: 'play' });
    }
  }
  return out;
}

/**
 * Puts back every row of one (tick, region) as it was before the tick, in
 * reverse order: inserted rows deleted, changed rows restored, the tick's
 * facts removed. The caller has checked conflicts() first, in the same
 * synchronous step. Returns how many rows were reverted.
 */
export function revert(db: DatabaseSync, tickId: number, rx: number, ry: number): number {
  const rows = db.prepare('SELECT id, tbl, row_key, before, after, note FROM tick_rows WHERE tick_id = ? AND rx = ? AND ry = ? ORDER BY id DESC').all(tickId, rx, ry) as unknown as TickRow[];
  let n = 0;
  tx(db, () => {
    for (const r of rows) {
      const cols = keyCols(r.tbl);
      const key = keyOf(r.tbl, r.row_key);
      const where = cols.map((c) => `${c} = ?`).join(' AND ');
      const kv = cols.map((c) => key[c]);
      if (r.tbl === 'world_events') {
        db.prepare('DELETE FROM event_tags WHERE event_id = ?').run(Number(key.id));
        n += Number(db.prepare('DELETE FROM world_events WHERE id = ?').run(Number(key.id)).changes);
        continue;
      }
      if (r.before === null) {
        n += Number(db.prepare(`DELETE FROM ${r.tbl} WHERE ${where}`).run(...kv).changes);
        continue;
      }
      const before = JSON.parse(r.before) as Record<string, string | number | null>;
      const names = Object.keys(before);
      if (readRow(db, r.tbl, key) !== null) {
        const set = names.filter((c) => !cols.includes(c));
        if (set.length) db.prepare(`UPDATE ${r.tbl} SET ${set.map((c) => `${c} = ?`).join(', ')} WHERE ${where}`).run(...set.map((c) => before[c]), ...kv);
      } else {
        db.prepare(`INSERT INTO ${r.tbl} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((c) => before[c]));
      }
      n++;
    }
  });
  return n;
}

/** Snapshots older than SNAPSHOT_KEEP_DAYS go (the tick's summary and lines stay). Returns rows removed. */
export function pruneSnapshots(db: DatabaseSync, now: number): number {
  const cut = new Date(now - SNAPSHOT_KEEP_DAYS * 86_400_000).toISOString();
  const n = Number(db.prepare('DELETE FROM tick_rows WHERE tick_id IN (SELECT id FROM world_ticks WHERE started_at < ?)').run(cut).changes);
  db.prepare('UPDATE world_ticks SET pruned = 1 WHERE started_at < ? AND pruned = 0').run(cut);
  return n;
}
