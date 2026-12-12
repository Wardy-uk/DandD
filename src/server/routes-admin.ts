import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { safeEqual } from './auth.ts';
import type { Ctx } from './db.ts';
import type { Game } from './game.ts';
import { checkBody, errorHandler, jsonOnly, parseId, sendBodyError } from './http.ts';
import { adminChartSvg } from './worldchart.ts';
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
import { createPlayTicket } from './play-tickets.ts';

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

  /**
   * A single-use ticket, good for 60 seconds, that opens Quest signed in as
   * this player inside NEURO's frame (README "Playing inside NEURO"). The
   * ticket is shown only here. Takes no body at all, not even {}.
   */
  app.post('/admin/players/:id/play-ticket', (req, res) => {
    if (req.body !== undefined) {
      res.status(400).json({ error: 'invalid_body', message: 'This route takes no body.' });
      return;
    }
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const r = createPlayTicket(ctx, id);
    if (!r.ok) {
      res.status(r.error === 'not_found' ? 404 : 409).json({ error: r.error });
      return;
    }
    // Audit: who was handed a signed-in frame. Never the ticket or its url.
    console.log(`[quest] admin: play ticket issued for player ${r.player.id} (${r.player.username})`);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ ticket: r.ticket, url: `${ctx.config.publicUrl}/play?ticket=${r.ticket}`, expiresAt: r.expiresAt });
  });

  /**
   * Repairs a DM slip (11 Dec 2026: a job "handed in" only in the story): completes a
   * taken job that is not done or given up as if it had been turned in, paying its
   * reward, without the place or materials checks and taking no materials.
   */
  app.post('/admin/adventurers/:id/jobs/:takenId/credit', noBody, (req, res) => {
    const id = parseId(req.params.id);
    const takenId = parseId(req.params.takenId);
    if (!game || id === null || takenId === null) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const r = game.jobs.credit(id, takenId);
    if (!r.ok) {
      res.status(r.error === 'not_found' ? 404 : 409).json({ error: r.error });
      return;
    }
    // Audit: which job was paid out by hand, and what it paid.
    console.log(`[quest] admin: job credited for adventurer ${id} (${game.adv(id)?.name ?? '?'}), taken job ${takenId} (${r.title}): ${r.gold} gold, ${r.xp} XP${r.item ? `, ${r.item}` : ''}`);
    res.json({ ok: true, gold: r.gold, xp: r.xp, item: r.item, title: r.title });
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

  /**
   * Phase 5b, read only: canon refusals counted by day, tool and field, and the
   * latest as refs (adventurer, subject, field, the fact it clashed with). No
   * prose: the admin never reads the story.
   */
  app.get('/admin/canon-refusals', (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ at: ctx.clock().toISOString(), ...game.knowledge.refusals() });
  });

  // -------------------------------------------------------------------------
  // Phase 5c: mysteries. Counts, ids, kinds, stages, times and costs only: no
  // story prose (the admin never reads the story; SPOILER RULE).

  app.get('/admin/mysteries', (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ at: ctx.clock().toISOString(), clock: game.clockView(), regions: game.mysteries.adminView() });
  });

  /** One seed now for a region with no active mystery (it counts against the AI cap like any other call). */
  app.post('/admin/mysteries/seed', (req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const check = checkBody(req.body, ['rx', 'ry'], false);
    if (!check.ok) {
      sendBodyError(res, check);
      return;
    }
    const { rx, ry } = check.body as { rx: unknown; ry: unknown };
    if (typeof rx !== 'number' || typeof ry !== 'number' || !Number.isInteger(rx) || !Number.isInteger(ry)) {
      res.status(400).json({ error: 'invalid_region', message: 'rx and ry must be integers.' });
      return;
    }
    const r = game.mysteries.seed(rx, ry);
    if (!r.ok) {
      res.status(409).json({ error: r.error });
      return;
    }
    res.status(202).json({ ok: true, rx, ry });
  });

  /** Live acceptance 8: after check players are removed, a mystery's first contact is recounted from the adventurers still playing. */
  app.post('/admin/mysteries/:id/recount-contact', noBody, (req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'invalid_id' });
      return;
    }
    const r = game.mysteries.recountContact(id);
    if (!r.ok) {
      res.status(r.error === 'no_mystery' ? 404 : 409).json({ error: r.error });
      return;
    }
    res.json(r);
  });

  // -------------------------------------------------------------------------
  // Phase 4b: the world turns (for NEURO's World tab). Contract in the README.

  /** The whole world's chart, explored ground in ink, with the region grid, active regions, adventurers and bands. */
  app.get('/admin/world/chart', (_req, res) => {
    const svg = game ? adminChartSvg(game) : null;
    if (!svg) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.type('image/svg+xml').send(svg);
  });

  app.get('/admin/world/living', (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(game.worldTick.livingView());
  });

  /** Pause or resume the living world: exactly {"paused": true|false}. */
  app.put('/admin/world/living', (req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const body = req.body as unknown;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'invalid_body', fields: [] });
      return;
    }
    const b = body as Record<string, unknown>;
    const fields = [...Object.keys(b).filter((k) => k !== 'paused'), ...(typeof b.paused === 'boolean' ? [] : ['paused'])];
    if (fields.length) {
      res.status(400).json({ error: 'invalid_body', fields });
      return;
    }
    const r = b.paused ? game.worldTick.pause() : game.worldTick.resume();
    if (!r.ok) {
      res.status(409).json({ error: r.error });
      return;
    }
    res.json(game.worldTick.livingView());
  });

  /** Runs a tick now: 202 with its summary (the story half goes on in the background). */
  app.post('/admin/world/ticks', noBody, (_req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const r = game.worldTick.start('admin');
    if (!r.ok) {
      res.status(409).json(r.error === 'tick_running' ? { error: r.error, tickId: r.tickId } : { error: r.error });
      return;
    }
    res.status(202).json(r.summary);
  });

  app.get('/admin/world/ticks', (req, res) => {
    if (!game) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const raw = req.query.limit;
    const unknown = Object.keys(req.query).filter((k) => k !== 'limit');
    const limit = raw === undefined ? 20 : typeof raw === 'string' && /^[1-9][0-9]{0,2}$/.test(raw) && Number(raw) <= 100 ? Number(raw) : null;
    if (limit === null || unknown.length) {
      res.status(400).json({ error: 'invalid_query', fields: [...(limit === null ? ['limit'] : []), ...unknown] });
      return;
    }
    res.json({ ticks: game.worldTick.list(limit) });
  });

  app.get('/admin/world/ticks/:id', (req, res) => {
    const id = parseId(req.params.id);
    const d = game && id !== null ? game.worldTick.detail(id) : null;
    if (!d) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(d);
  });

  /** Rolls back one tick's changes in one region (refused, naming every conflict, when anything has changed since). */
  app.post('/admin/world/ticks/:id/regions/:rx/:ry/rollback', noBody, (req, res) => {
    const id = parseId(req.params.id);
    const coord = (v: string): number | null => (/^-?(0|[1-9][0-9]{0,6})$/.test(v) ? Number(v) : null);
    const rx = coord(String(req.params.rx));
    const ry = coord(String(req.params.ry));
    if (!game || id === null || rx === null || ry === null) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const r = game.worldTick.rollback(id, rx, ry);
    if (!r.ok) {
      if (r.error === 'not_found') res.status(404).json({ error: 'not_found' });
      else if (r.error === 'conflicts') res.status(409).json({ error: 'conflicts', conflicts: r.conflicts });
      else if (r.error === 'tick_running') res.status(409).json({ error: 'tick_running', tickId: r.tickId });
      else res.status(409).json({ error: r.error });
      return;
    }
    res.json({ tick: game.worldTick.detail(id), reverted: r.reverted });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use(errorHandler);
  return app;
}
