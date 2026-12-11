// Shared fixtures for the *.test.ts files. Not a test file itself.
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type express from 'express';
import type { Config } from './config.ts';
import { AI_DEFAULTS, DEFAULT_FRAME_ANCESTORS } from './config.ts';
import { migrate, openDb } from './db.ts';
import type { Ctx } from './db.ts';

export const T0 = new Date('2026-12-06T12:00:00.000Z');
export const ADMIN_TOKEN = 'test-admin-token-0123456789abcdefghijklmnop';

export interface PinnedClock {
  (): Date;
  set(d: Date): void;
  advance(ms: number): void;
}

/** A clock that only moves when the test moves it. */
export function pinnedClock(start: Date = T0): PinnedClock {
  let now = start.getTime();
  const clock = (() => new Date(now)) as PinnedClock;
  clock.set = (d: Date) => {
    now = d.getTime();
  };
  clock.advance = (ms: number) => {
    now += ms;
  };
  return clock;
}

export interface TestEnv {
  ctx: Ctx;
  clock: PinnedClock;
  dir: string;
  cleanup(): void;
}

/** A fresh, migrated DB in its own temp folder, with a pinned clock. */
export function makeEnv(overrides: Partial<Config> = {}): TestEnv {
  const dir = mkdtempSync(join(tmpdir(), 'quest-test-'));
  const clock = pinnedClock();
  const db = openDb(join(dir, 'quest.db'));
  migrate(db, clock);
  const config: Config = {
    production: false,
    port: 0,
    adminPort: 0,
    adminHost: '',
    dbPath: join(dir, 'quest.db'),
    publicUrl: 'https://quest.example.test/quest',
    adminToken: ADMIN_TOKEN,
    version: '2.0.0-test',
    ai: { ...AI_DEFAULTS },
    frameAncestors: [...DEFAULT_FRAME_ANCESTORS],
    ...overrides,
  };
  return {
    ctx: { db, clock, config },
    clock,
    dir,
    cleanup() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface Running {
  url: string;
  close(): Promise<void>;
}

export function listen(app: express.Express): Promise<Running> {
  return new Promise((resolve) => {
    const server: Server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

export interface JsonResponse {
  status: number;
  body: any;
  headers: Headers;
  cookie: string | null;
}

/** fetch + JSON parse. `cookie` is the quest_session value from Set-Cookie, if any. */
export async function call(
  base: string,
  method: string,
  path: string,
  options: { json?: unknown; rawBody?: string; headers?: Record<string, string>; cookie?: string | null } = {},
): Promise<JsonResponse> {
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  } else if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers['content-type'] ??= 'application/json';
  }
  if (options.cookie) headers.cookie = `quest_session=${options.cookie}`;
  const res = await fetch(base + path, { method, headers, body });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text === '' ? null : JSON.parse(text);
  } catch {
    // leave as text
  }
  let cookie: string | null = null;
  for (const c of res.headers.getSetCookie()) {
    const m = /^quest_session=([^;]*)/.exec(c);
    if (m) cookie = m[1];
  }
  return { status: res.status, body: parsed, headers: res.headers, cookie };
}

/** The token part of an invite link. */
export function tokenFromLink(link: string): string {
  return link.slice(link.lastIndexOf('/') + 1);
}
