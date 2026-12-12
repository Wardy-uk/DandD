import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from './config.ts';
import type { Config } from './config.ts';
import { migrate, openDb, systemClock } from './db.ts';
import type { Ctx } from './db.ts';
import { Game } from './game.ts';
import { anthropicTransport } from '../ai/client.ts';
import { attachRealtime } from './realtime.ts';
import { createAdminApp } from './routes-admin.ts';
import { createPublicApp } from './routes-public.ts';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const db = openDb(config.dbPath);
const version = migrate(db, systemClock);
const ctx: Ctx = { db, clock: systemClock, config };

// The AI is on only when ANTHROPIC_API_KEY is set; otherwise every line comes from templates.
const aiTransport = anthropicTransport();
const game = new Game(ctx, { aiTransport });
const s0 = game.ai.settings();
console.log(`[quest] AI ${aiTransport ? 'on' : 'off (no ANTHROPIC_API_KEY): templates only'}; DM ${s0.dmModel}, fast ${s0.fastModel}, cap £${s0.capGbp}`);
// Phase 5c: the start region gets its mystery at boot (entering a region seeds the others).
game.mysteries.boot();
const TICK_MS = 100;
const ticker = setInterval(() => {
  try {
    game.tick();
  } catch (err) {
    console.error('[quest] tick failed:', err);
  }
}, TICK_MS);

// The background naming queue: one job at a time, paused unless the budget band is full.
const QUEUE_MS = 3000;
const namer = setInterval(() => {
  void game.naming.pump().catch((err: unknown) => console.error('[quest] naming pump failed:', err));
}, QUEUE_MS);

const clientDir = fileURLToPath(new URL('../../dist/client', import.meta.url));
const publicServer = createPublicApp(ctx, { clientDir, game }).listen(config.port, () => {
  console.log(`[quest] v${config.version} public on :${config.port} (schema ${version}, ${config.production ? 'production' : 'development'})`);
});
// The client bundle being served, e.g. "index-DJaHGd2a.js": a page running an older one is told to reload.
let clientBuild = '';
try {
  clientBuild = /assets\/(index-[A-Za-z0-9_-]+\.js)/.exec(readFileSync(join(clientDir, 'index.html'), 'utf8'))?.[1] ?? '';
} catch {
  clientBuild = '';
}
const realtime = attachRealtime(publicServer, ctx, game, clientBuild);
const adminApp = createAdminApp(ctx, game);
const adminServer = config.adminHost === '' ? adminApp.listen(config.adminPort, onAdminListening) : adminApp.listen(config.adminPort, config.adminHost, onAdminListening);
function onAdminListening(): void {
  console.log(`[quest] admin API on ${config.adminHost || '*'}:${config.adminPort}${config.adminToken === '' ? ' (disabled: no QUEST_ADMIN_TOKEN)' : ''}`);
}

for (const server of [publicServer, adminServer]) {
  server.on('error', (err) => {
    console.error('[quest] server error:', err.message);
    process.exit(1);
  });
}

function shutdown(signal: string): void {
  console.log(`[quest] ${signal}: shutting down`);
  clearInterval(ticker);
  clearInterval(namer);
  realtime.close();
  let open = 2;
  const done = (): void => {
    open -= 1;
    if (open === 0) {
      db.close();
      process.exit(0);
    }
  };
  publicServer.close(done);
  adminServer.close(done);
  publicServer.closeAllConnections();
  adminServer.closeAllConnections();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
