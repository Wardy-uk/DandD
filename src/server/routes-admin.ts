import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { safeEqual } from './auth.ts';
import type { Ctx } from './db.ts';
import type { Game } from './game.ts';
import { checkBody, errorHandler, jsonOnly, parseId, sendBodyError } from './http.ts';
import { monthKey, round4 } from '../ai/budget.ts';
import { report } from '../ai/ledger.ts';
import { ALLOWED_MODELS } from '../ai/pricing.ts';
import { validatePatch, writeSettings } from '../ai/settings.ts';
import { ALLOWED_EFFORTS } from './config.ts';
import {
  countActivePlayers,
  createInvite,
  createReset,
  listInvites,
  listPlayers,
  removePlayer,
  revokeInvite,
} from './invites.ts';

export const ADMIN_TOKEN_HEADER = 'x-quest-admin-token';
export const FUNNEL_HEADER = 'tailscale-funnel-request';

/**
 * The admin API for NEURO. It runs as its own Express app on its own port and
 * is never mounted on the public one. Every request needs the admin token;
 * anything that came through Tailscale Funnel is refused outright.
 */
export function createAdminApp(ctx: Ctx, game?: Game): express.Express {
  const app = express();
  app.disable('x-powered-by');

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.headers[FUNNEL_HEADER] !== undefined) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const given = req.headers[ADMIN_TOKEN_HEADER];
    const expected = ctx.config.adminToken;
    if (expected === '' || typeof given !== 'string' || !safeEqual(given, expected)) {
      res.status(401).json({ error: 'unauthorised' });
      return;
    }
    next();
  });
  app.use(jsonOnly);
  app.use(express.json({ limit: '16kb' }));

  const link = (token: string): string => `${ctx.config.publicUrl}/invite/${token}`;

  /** For routes that take no body: nothing, or an empty object. */
  const noBody = (req: Request, res: Response, next: NextFunction): void => {
    const check = checkBody(req.body, [], true);
    if (!check.ok) sendBodyError(res, check);
    else next();
  };

  app.get('/admin/health', (_req, res) => {
    const out: Record<string, unknown> = { ok: true, version: ctx.config.version, players: countActivePlayers(ctx) };
    if (game) {
      const b = game.ai.budget();
      out.aiCapPct = round4(b.capPct);
      out.aiBand = b.band;
    }
    res.json(out);
  });

  /** The AI spend tab's contract (README "Admin AI"). Amounts in GBP at the current rate, 4 dp, numbers only. */
  const aiReport = (g: Game): Record<string, unknown> => {
    const now = ctx.clock();
    const s = g.ai.settings();
    const b = g.ai.budget(now);
    const r = report(ctx.db, now, s.usdToGbp);
    return {
      month: monthKey(now),
      capGbp: round4(s.capGbp),
      spentGbp: round4(b.spentMonthGbp),
      spentUsd: round4(b.spentMonthUsd),
      capPct: round4(b.capPct),
      todayAllowanceGbp: round4(b.allowanceGbp),
      spentTodayGbp: round4(b.spentTodayGbp),
      band: b.band,
      byPlayer: r.byPlayer,
      byFeature: r.byFeature,
      daily: r.daily,
      outcomes: r.outcomes,
      settings: { dmModel: s.dmModel, fastModel: s.fastModel, dmEffort: s.dmEffort, fastEffort: s.fastEffort, plannerModel: s.plannerModel, plannerEffort: s.plannerEffort, usdToGbp: s.usdToGbp, usdToGbpIsAssumption: s.usdToGbpIsAssumption },
      allowedModels: [...ALLOWED_MODELS],
      allowedEfforts: [...ALLOWED_EFFORTS],
      queue: { pending: g.naming.pending() },
    };
  };

  app.get('/admin/ai', (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(aiReport(game));
  });

  app.put('/admin/ai/settings', (req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const v = validatePatch(req.body);
    if (!v.ok) {
      res.status(400).json({ error: 'invalid_body', fields: v.fields });
      return;
    }
    writeSettings(ctx.db, v.patch, ctx.clock().toISOString());
    res.json(aiReport(game));
  });

  app.get('/admin/players', (_req, res) => {
    res.json({ players: listPlayers(ctx) });
  });

  app.get('/admin/invites', (_req, res) => {
    res.json({ invites: listInvites(ctx) });
  });

  app.post('/admin/invites', (req, res) => {
    const check = checkBody(req.body, ['note'], true);
    if (!check.ok) {
      sendBodyError(res, check);
      return;
    }
    const note = check.body.note;
    if (note !== undefined && (typeof note !== 'string' || [...note].length < 1 || [...note].length > 80)) {
      res.status(400).json({ error: 'invalid_note', field: 'note', message: 'note must be a string of 1 to 80 characters.' });
      return;
    }
    const { invite, token } = createInvite(ctx, note ?? null);
    res.status(201).json({ invite, link: link(token) });
  });

  app.delete('/admin/invites/:id', noBody, (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const result = revokeInvite(ctx, id);
    if (result === 'not_found') res.status(404).json({ error: 'not_found' });
    else if (result === 'not_open') res.status(409).json({ error: 'not_open' });
    else res.json({ ok: true });
  });

  app.post('/admin/players/:id/reset', noBody, (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const created = createReset(ctx, id);
    if (!created) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.status(201).json({ invite: created.invite, link: link(created.token) });
  });

  app.delete('/admin/players/:id', noBody, (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const result = removePlayer(ctx, id);
    if (result === 'not_found') res.status(404).json({ error: 'not_found' });
    else if (result === 'already_removed') res.status(409).json({ error: 'already_removed' });
    else {
      game?.removePlayer(id);
      res.json({ ok: true });
    }
  });

  app.get('/admin/world', (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const createdAt = game.worldCreatedAt;
    res.json({
      seed: game.seed,
      createdAt,
      ageDays: Math.floor((ctx.clock().getTime() - Date.parse(createdAt)) / 86_400_000),
      chunksGenerated: game.generatedChunks().length,
      regions: game.regions().map((r) => ({ rx: r.rx, ry: r.ry, name: r.name, theme: r.theme, danger: r.danger })),
      adventurers: game.adminAdventurers(),
    });
  });

  /**
   * Phase 3b: life on the map, for NEURO later. Roamers simulated right now
   * (by kind), the last tick's cost, monster bands with their target and ETA,
   * burnt hamlets, open happenings, and counts. Unknown is never zero: the
   * counts are what the server holds now, and say so.
   */
  app.get('/admin/world/life', (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const living = game.living.admin();
    res.json({
      at: ctx.clock().toISOString(),
      entities: game.life.stats(),
      happenings: game.happenings.count(),
      ...living,
      places: Object.fromEntries((ctx.db.prepare('SELECT kind, COUNT(*) AS n FROM places GROUP BY kind').all() as Array<{ kind: string; n: number }>).map((r) => [r.kind, Number(r.n)])),
    });
  });

  /**
   * Phase 4a, read only (for NEURO's World tab in 4b): every faction with its
   * holdings and relations, arcs by status, and the chronicle's size.
   */
  app.get('/admin/world/factions', (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ at: ctx.clock().toISOString(), factions: game.factions.admin(), arcs: game.arcs.counts(), chronicle: game.chronicle.counts() });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use(errorHandler);
  return app;
}
