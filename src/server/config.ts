import { readFileSync } from 'node:fs';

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

  if (problems.length > 0) {
    throw new ConfigError(`Quest cannot start:\n- ${problems.join('\n- ')}`);
  }

  return { production, port, adminPort, adminHost, dbPath, publicUrl, adminToken, version: readVersion() };
}
