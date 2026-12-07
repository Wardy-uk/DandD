// Character rows and items in the database. The rules live in src/rules;
// this module only reads and writes them.
import type { DatabaseSync } from 'node:sqlite';
import type { ItemSpec } from '../rules/items.ts';
import { RARITIES, SLOTS } from '../rules/types.ts';
import type { CallingId, Character, DeathMode, Item, Prop, Skill, Slot, Stat, Stats } from '../rules/types.ts';

export interface Deeds {
  fightsWon: number;
  kills: number;
  discovered: number;
}

export const NO_DEEDS: Deeds = { fightsWon: 0, kills: 0, discovered: 0 };

export interface CharRow {
  created: number;
  calling: string | null;
  stats: string | null;
  skills: string | null;
  talents: string | null;
  level: number | null;
  xp: number | null;
  hp: number | null;
  scars: string | null;
  death_mode: string | null;
  gold: number;
  gold_unbanked: number;
  pool: number;
  safe_place: string | null;
  deeds: string;
  died_at: string | null;
  plane: string;
}

export const CHAR_COLUMNS = 'created, calling, stats, skills, talents, level, xp, hp, scars, death_mode, gold, gold_unbanked, pool, safe_place, deeds, died_at, plane';

function parse<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseDeeds(raw: string | null): Deeds {
  const d = parse<Partial<Deeds>>(raw, {});
  return { fightsWon: Number(d.fightsWon ?? 0), kills: Number(d.kills ?? 0), discovered: Number(d.discovered ?? 0) };
}

export interface ItemRow {
  id: number;
  base: string;
  rarity: string;
  props: string;
  name: string;
  named_by: string;
  slot: string | null;
  banked: number;
  qty: number;
  lore?: string | null;
}

export function itemFromRow(r: ItemRow): Item {
  return {
    id: Number(r.id),
    base: r.base,
    rarity: (RARITIES as readonly string[]).includes(r.rarity) ? (r.rarity as Item['rarity']) : 'common',
    props: parse<Prop[]>(r.props, []),
    name: r.name,
    namedBy: r.named_by as Item['namedBy'],
    slot: r.slot !== null && (SLOTS as readonly string[]).includes(r.slot) ? (r.slot as Slot) : null,
    banked: r.banked === 1,
    qty: Number(r.qty ?? 1),
    // Phase 4a: a rare or legendary item's one-line history (the naming pass), shown on the sheet.
    ...(r.lore ? { lore: r.lore } : {}),
  };
}

export type Holder = 'adventurer' | 'pile' | 'grave' | 'parcel' | 'ground';

export function loadItems(db: DatabaseSync, holder: Holder, holderId: number): Item[] {
  const rows = db.prepare('SELECT id, base, rarity, props, name, named_by, slot, banked, qty, lore FROM items WHERE holder = ? AND holder_id = ? ORDER BY id').all(holder, holderId) as unknown as ItemRow[];
  return rows.map(itemFromRow);
}

export function insertItem(db: DatabaseSync, spec: ItemSpec & { qty?: number }, holder: Holder, holderId: number, slot: Slot | null, banked: boolean, nowIso: string): Item {
  const qty = spec.qty ?? 1;
  const r = db
    .prepare('INSERT INTO items (base, rarity, props, name, named_by, holder, holder_id, slot, banked, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(spec.base, spec.rarity, JSON.stringify(spec.props), spec.name, spec.namedBy, holder, holderId, slot, banked ? 1 : 0, qty, nowIso);
  return { id: Number(r.lastInsertRowid), base: spec.base, rarity: spec.rarity, props: spec.props, name: spec.name, namedBy: spec.namedBy, slot, banked, qty };
}

/** Moves items to another holder, unequipped. `banked` sets the flag (picking something up makes it unbanked). */
export function moveItems(db: DatabaseSync, ids: number[], holder: Holder, holderId: number, banked: boolean): void {
  const st = db.prepare('UPDATE items SET holder = ?, holder_id = ?, slot = NULL, banked = ? WHERE id = ?');
  for (const id of ids) st.run(holder, holderId, banked ? 1 : 0, id);
}

export function deleteItem(db: DatabaseSync, id: number): void {
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
}

export function setSlot(db: DatabaseSync, id: number, slot: Slot | null): void {
  db.prepare('UPDATE items SET slot = ? WHERE id = ?').run(slot, id);
}

export function bankAll(db: DatabaseSync, advId: number): void {
  db.prepare("UPDATE items SET banked = 1 WHERE holder = 'adventurer' AND holder_id = ? AND banked = 0").run(advId);
}

/** The character stored in a row, or null when the adventurer still has a name only. */
export function characterFromRow(row: CharRow, items: Item[]): Character | null {
  if (row.created !== 1 || row.calling === null) return null;
  return {
    calling: row.calling as CallingId,
    stats: parse<Stats>(row.stats, { might: 0, agility: 0, wits: 0, spirit: 0 }),
    scars: parse<Stat[]>(row.scars, []),
    skills: parse<Skill[]>(row.skills, []),
    talents: parse<string[]>(row.talents, []),
    level: Number(row.level ?? 1),
    items,
    pool: Number(row.pool ?? 0),
  };
}

export function deathModeOf(row: CharRow): DeathMode | null {
  return row.death_mode === 'normal' || row.death_mode === 'hardcore' ? row.death_mode : null;
}
