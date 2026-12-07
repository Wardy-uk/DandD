// AI settings: models, effort, the monthly cap in GBP and the dollar rate.
// Stored in the database and changeable from the admin API; the environment
// only supplies defaults (config.ts). A value set from the admin always wins.
import type { DatabaseSync } from 'node:sqlite';
import { ALLOWED_EFFORTS } from '../server/config.ts';
import type { AiDefaults, Effort } from '../server/config.ts';
import { ALLOWED_MODELS } from './pricing.ts';
import type { ModelId } from './pricing.ts';

export type AiSettings = AiDefaults;

export const SETTING_FIELDS = ['capGbp', 'dmModel', 'fastModel', 'dmEffort', 'fastEffort', 'plannerModel', 'plannerEffort', 'usdToGbp'] as const;
export type SettingField = (typeof SETTING_FIELDS)[number];
export type SettingsPatch = Partial<Pick<AiSettings, SettingField>>;

export function readSettings(db: DatabaseSync, defaults: AiDefaults): AiSettings {
  const rows = db.prepare('SELECT key, value FROM ai_settings').all() as Array<{ key: string; value: string }>;
  const s: AiSettings = { ...defaults };
  for (const r of rows) {
    let v: unknown;
    try {
      v = JSON.parse(r.value);
    } catch {
      continue;
    }
    const check = validateValue(r.key, v);
    if (!check) continue; // a stored value that no longer passes is ignored, never trusted
    (s as unknown as Record<string, unknown>)[r.key] = v;
    if (r.key === 'usdToGbp') s.usdToGbpIsAssumption = false;
  }
  return s;
}

function validateValue(key: string, v: unknown): boolean {
  switch (key) {
    case 'capGbp':
      return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1000;
    case 'usdToGbp':
      return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 5;
    case 'dmModel':
    case 'fastModel':
    case 'plannerModel':
      return typeof v === 'string' && (ALLOWED_MODELS as readonly string[]).includes(v);
    case 'dmEffort':
    case 'fastEffort':
    case 'plannerEffort':
      return typeof v === 'string' && (ALLOWED_EFFORTS as readonly string[]).includes(v);
    default:
      return false;
  }
}

/**
 * A PUT body: any non-empty subset of the setting fields, each valid. Junk is
 * refused, never corrected: unknown fields, wrong types (null included:
 * omitted is not null) and values out of range are all named in `fields`.
 */
export function validatePatch(raw: unknown): { ok: true; patch: SettingsPatch } | { ok: false; fields: string[] } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, fields: [] };
  const body = raw as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length === 0) return { ok: false, fields: [] };
  const bad: string[] = [];
  const patch: Record<string, unknown> = {};
  for (const k of keys) {
    if (!(SETTING_FIELDS as readonly string[]).includes(k) || !validateValue(k, body[k])) bad.push(k);
    else patch[k] = body[k];
  }
  if (bad.length) return { ok: false, fields: bad };
  return { ok: true, patch: patch as SettingsPatch };
}

export function writeSettings(db: DatabaseSync, patch: SettingsPatch, nowIso: string): void {
  const up = db.prepare('INSERT INTO ai_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
  for (const [k, v] of Object.entries(patch)) up.run(k, JSON.stringify(v), nowIso);
  db.prepare('INSERT INTO ai_settings_log (ts, changes) VALUES (?, ?)').run(nowIso, JSON.stringify(patch));
}

export type { Effort, ModelId };
