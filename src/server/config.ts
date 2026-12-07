import { readFileSync } from 'node:fs';
import { ALLOWED_MODELS } from '../ai/pricing.ts';
import type { ModelId } from '../ai/pricing.ts';

export const ALLOWED_EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof ALLOWED_EFFORTS)[number];

/** AI settings from the environment: only defaults. Once a value is set from the admin API, the database wins. */
export interface AiDefaults {
  capGbp: number;
  dmModel: ModelId;
  fastModel: ModelId;
  dmEffort: Effort;
  fastEffort: Effort;
  /** Phase 4a: arc planning (one call when an arc is accepted). */
  plannerModel: ModelId;
  plannerEffort: Effort;
  usdToGbp: number;
  /** True when usdToGbp is the built-in assumption (no env value). */
  usdToGbpIsAssumption: boolean;
}

export const AI_DEFAULTS: AiDefaults = {
  capGbp: 30,
  dmModel: 'claude-sonnet-5-5',
  fastModel: 'claude-haiku-5-5',
  dmEffort: 'low',
  fastEffort: 'low',
  plannerModel: 'claude-opus-5-5',
  plannerEffort: 'low',
  usdToGbp: 0.79,
  usdToGbpIsAssumption: true,
};

export interface Config {
  production: boolean;
  port: number;
  adminPort: number;
  /** Interface the admin API binds to; '' means all interfaces. */
  adminHost: string;
  dbPath: string;
  publicUrl: string;
  /** Empty string means the admin API is disabled (development only). */
  adminToken: string;
  version: string;
  ai: AiDefaults;
}

export type Env = Record<string, string | undefined>;

export const MIN_ADMIN_TOKEN_LENGTH = 32;

export class ConfigError extends Error {}

function readVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: unknown };
  return typeof pkg.version === 'string' ? pkg.version : 'unknown';
}

function parsePort(name: string, raw: string | undefined, fallback: number, problems: string[]): number {
  if (raw === undefined || raw === '') return fallback;
  if (!/^[0-9]{1,5}$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    problems.push(`${name} must be a port number between 1 and 65535`);
    return fallback;
  }
  return Number(raw);
}

/**
 * Reads configuration from the environment. Problems are reported by
 * variable NAME only: values are never echoed, because the same .env holds
 * unrelated secrets.
 */
export function loadConfig(env: Env = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const problems: string[] = [];

  const port = parsePort('PORT', env.PORT, 3002, problems);
  const adminPort = parsePort('QUEST_ADMIN_PORT', env.QUEST_ADMIN_PORT, 3012, problems);
  if (port === adminPort) problems.push('PORT and QUEST_ADMIN_PORT must differ');

  const adminHost = env.QUEST_ADMIN_HOST ?? '';
  if (adminHost !== '' && !/^[0-9A-Za-z.:-]+$/.test(adminHost)) problems.push('QUEST_ADMIN_HOST must be an IP address or host name');

  const dbPath = env.QUEST_DB_PATH || './data/quest.db';

  let publicUrl = env.QUEST_PUBLIC_URL ?? '';
  if (publicUrl === '') {
    if (production) problems.push('QUEST_PUBLIC_URL is required in production');
    else publicUrl = 'http://localhost:5173/quest';
  } else {
    let parsed: URL | null = null;
    try {
      parsed = new URL(publicUrl);
    } catch {
      problems.push('QUEST_PUBLIC_URL must be an absolute http(s) URL');
    }
    if (parsed && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      problems.push('QUEST_PUBLIC_URL must be an absolute http(s) URL');
    }
    if (publicUrl.endsWith('/')) problems.push('QUEST_PUBLIC_URL must not end with a slash');
  }

  const adminToken = env.QUEST_ADMIN_TOKEN ?? '';
  if (production && adminToken === '') {
    problems.push('QUEST_ADMIN_TOKEN is required in production');
  } else if (production && adminToken.length < MIN_ADMIN_TOKEN_LENGTH) {
    problems.push(`QUEST_ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters`);
  }

  const ai = readAiDefaults(env, problems);

  if (problems.length > 0) {
    throw new ConfigError(`Quest cannot start:\n- ${problems.join('\n- ')}`);
  }

  return { production, port, adminPort, adminHost, dbPath, publicUrl, adminToken, version: readVersion(), ai };
}

/**
 * Phase 3 AI defaults. New names on purpose: v1's QUEST_AI_MODEL (Opus) and
 * QUEST_AI_EFFORT are still in the live .env and are NOT read, so the DM
 * defaults to Sonnet 5.5 unless QUEST_AI_DM_MODEL or the admin API says
 * otherwise. QUEST_AI_FAST_MODEL keeps its v1 name (and value). The API key
 * (ANTHROPIC_API_KEY) is read by the SDK only and never stored or echoed here.
 */
function readAiDefaults(env: Env, problems: string[]): AiDefaults {
  const ai: AiDefaults = { ...AI_DEFAULTS };
  const model = (name: string): ModelId | null => {
    const v = env[name];
    if (v === undefined || v === '') return null;
    if (!(ALLOWED_MODELS as readonly string[]).includes(v)) {
      problems.push(`${name} must be one of ${ALLOWED_MODELS.join(', ')}`);
      return null;
    }
    return v as ModelId;
  };
  const effort = (name: string): Effort | null => {
    const v = env[name];
    if (v === undefined || v === '') return null;
    if (!(ALLOWED_EFFORTS as readonly string[]).includes(v)) {
      problems.push(`${name} must be one of ${ALLOWED_EFFORTS.join(', ')}`);
      return null;
    }
    return v as Effort;
  };
  const num = (name: string, max: number): number | null => {
    const v = env[name];
    if (v === undefined || v === '') return null;
    const n = Number(v);
    if (!/^[0-9]+(\.[0-9]+)?$/.test(v) || !(n > 0) || n > max) {
      problems.push(`${name} must be a number above 0 and at most ${max}`);
      return null;
    }
    return n;
  };
  ai.dmModel = model('QUEST_AI_DM_MODEL') ?? ai.dmModel;
  ai.fastModel = model('QUEST_AI_FAST_MODEL') ?? ai.fastModel;
  ai.dmEffort = effort('QUEST_AI_DM_EFFORT') ?? ai.dmEffort;
  ai.fastEffort = effort('QUEST_AI_FAST_EFFORT') ?? ai.fastEffort;
  ai.plannerModel = model('QUEST_AI_PLANNER_MODEL') ?? ai.plannerModel;
  ai.plannerEffort = effort('QUEST_AI_PLANNER_EFFORT') ?? ai.plannerEffort;
  ai.capGbp = num('QUEST_AI_CAP_GBP', 1000) ?? ai.capGbp;
  const rate = num('QUEST_AI_USD_TO_GBP', 5);
  if (rate !== null) {
    ai.usdToGbp = rate;
    ai.usdToGbpIsAssumption = false;
  }
  return ai;
}
