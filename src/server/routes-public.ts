import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  FRAME_SESSION_COOKIE,
  FRAME_SESSION_MS,
  LoginLimiter,
  PASSWORD_MAX,
  SESSION_COOKIE,
  SESSION_MS,
  USERNAME_RE,
  deleteSession,
  isValidPassword,
  login,
  passwordLength,
  sessionFromCookies,
} from './auth.ts';
import type { SessionCookieName } from './auth.ts';
import type { Ctx } from './db.ts';
import { checkBody, errorHandler, jsonOnly, originAllowed, readCookie, sendBodyError } from './http.ts';
import type { Game } from './game.ts';
import { gameRouter } from './routes-game.ts';
import { acceptInvite, peekInvite } from './invites.ts';
import { redeemPlayTicket } from './play-tickets.ts';

export const PREFIX = '/quest';

/**
 * Funnel may or may not strip /quest before proxying, so accept both:
 * "/quest", "/quest/..." and "/quest?..." lose the prefix; "/questing" does not.
 */
export function stripPrefix(req: Request, _res: Response, next: NextFunction): void {
  const url = req.url;
  if (url === PREFIX || url.startsWith(`${PREFIX}/`) || url.startsWith(`${PREFIX}?`)) {
    const rest = url.slice(PREFIX.length);
    req.url = rest.startsWith('/') ? rest : `/${rest}`;
  }
  next();
}

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const USERNAME_MESSAGE = 'Username must be 3 to 20 characters: letters, numbers, _ or -.';
const PASSWORD_MESSAGE = 'Password must be 10 to 200 characters.';

const TICKET_GONE_HTML = `<!doctype html>
<html lang="en-GB">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Quest</title></head>
<body style="font-family: system-ui, sans-serif; background: #111318; color: #e8e6e1; padding: 2rem;">
<h1>This link has run out</h1>
<p>Reopen Quest from NEURO to carry on.</p>
</body>
</html>
`;

export interface PublicAppOptions {
  /** Folder holding the built client (dist/client). Omit to serve the API only. */
  clientDir?: string;
  limiter?: LoginLimiter;
  /** The live world. Omit for an accounts-only app (phase 0 tests). */
  game?: Game;
}

export { readCookie };

export function createPublicApp(ctx: Ctx, options: PublicAppOptions = {}): express.Express {
  const app = express();
  const limiter = options.limiter ?? new LoginLimiter(ctx.clock);
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: ctx.config.production,
    path: '/',
  };
  // NEURO's frame (play tickets). SameSite=None and Partitioned both require
  // Secure, so it is Secure even in development (browsers treat
  // http://localhost as secure).
  const frameCookieOptions = {
    httpOnly: true,
    sameSite: 'none' as const,
    secure: true,
    partitioned: true,
    path: '/',
  };
  const cookieKinds: Record<SessionCookieName, { options: typeof cookieOptions | typeof frameCookieOptions; maxAge: number }> = {
    [SESSION_COOKIE]: { options: cookieOptions, maxAge: SESSION_MS },
    [FRAME_SESSION_COOKIE]: { options: frameCookieOptions, maxAge: FRAME_SESSION_MS },
  };
  const clearSessionCookie = (res: Response, name: SessionCookieName): void => {
    res.clearCookie(name, cookieKinds[name].options);
  };

  // Only these may frame Quest (NEURO and Quest itself): no clickjacking from anywhere else.
  const csp = `frame-ancestors ${ctx.config.frameAncestors.join(' ')}`;
  const publicOrigin = new URL(ctx.config.publicUrl).origin;
  // The game's root as the browser sees it ("/quest/"), from the public URL.
  const gameRoot = `${new URL(ctx.config.publicUrl).pathname.replace(/\/+$/, '')}/`;

  app.disable('x-powered-by');
  // Funnel proxies from loopback; trust its X-Forwarded-For, nobody else's.
  app.set('trust proxy', 'loopback');
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', csp);
    next();
  });
  app.use(stripPrefix);
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || originAllowed(req.headers.origin, req.headers.host, publicOrigin)) {
      next();
      return;
    }
    res.status(403).json({ error: 'cross_origin' });
  });
  app.use(jsonOnly);
  app.use(express.json({ limit: '16kb' }));

  const setSessionCookie = (res: Response, token: string): void => {
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS });
  };

  /**
   * NEURO's frame lands here with a ticket from the admin API. A good ticket
   * becomes a session in quest_frame_session, a partitioned cookie (CHIPS: it
   * lives only under the site that embeds the frame), then a 303 takes the
   * ticket out of the address bar. Anything else gets one page that does not
   * say why. HEAD is refused, so a link previewer or prefetch cannot use it.
   */
  app.get('/play', (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'HEAD') {
      res.setHeader('Allow', 'GET');
      res.status(405).end();
      return;
    }
    const ticket = req.query.ticket;
    const redeemed = typeof ticket === 'string' && TOKEN_RE.test(ticket) ? redeemPlayTicket(ctx, ticket) : null;
    if (!redeemed) {
      res.status(410).type('html').send(TICKET_GONE_HTML);
      return;
    }
    // Each NEURO open replaces the frame's session rather than piling them up.
    const old = readCookie(req, FRAME_SESSION_COOKIE);
    if (old) deleteSession(ctx, old);
    res.cookie(FRAME_SESSION_COOKIE, redeemed.sessionToken, { ...frameCookieOptions, maxAge: FRAME_SESSION_MS });
    res.redirect(303, gameRoot);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, version: ctx.config.version });
  });

  app.get('/api/invite/:token', (req, res) => {
    const token = req.params.token;
    const peek = TOKEN_RE.test(token) ? peekInvite(ctx, token) : ({ status: 'not_found' } as const);
    if (peek.status === 'not_found') {
      res.status(404).json({ error: 'not_found' });
    } else if (peek.status !== 'open') {
      res.status(410).json({ error: peek.status });
    } else if (peek.kind === 'invite') {
      res.json({ kind: 'invite' });
    } else {
      res.json({ kind: 'reset', username: peek.username });
    }
  });

  app.post('/api/invite/:token', async (req, res) => {
    const token = req.params.token;
    const peek = TOKEN_RE.test(token) ? peekInvite(ctx, token) : ({ status: 'not_found' } as const);
    if (peek.status === 'not_found') {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (peek.status !== 'open') {
      res.status(410).json({ error: peek.status });
      return;
    }

    const allowed = peek.kind === 'invite' ? ['username', 'password'] : ['password'];
    const check = checkBody(req.body, allowed, false);
    if (!check.ok) {
      sendBodyError(res, check);
      return;
    }
    const { username, password } = check.body;
    if (peek.kind === 'invite' && (typeof username !== 'string' || !USERNAME_RE.test(username))) {
      res.status(400).json({ error: 'invalid_username', field: 'username', message: USERNAME_MESSAGE });
      return;
    }
    if (typeof password !== 'string' || !isValidPassword(password)) {
      res.status(400).json({ error: 'invalid_password', field: 'password', message: PASSWORD_MESSAGE });
      return;
    }

    const result = await acceptInvite(ctx, token, {
      password,
      ...(peek.kind === 'invite' ? { username: username as string } : {}),
    });
    if (!result.ok) {
      if (result.error === 'not_found') res.status(404).json({ error: 'not_found' });
      else if (result.error === 'username_taken') res.status(409).json({ error: 'username_taken', field: 'username', message: 'That username is taken.' });
      else if (result.error === 'wrong_kind') res.status(400).json({ error: 'invalid_body', message: 'This link changed while you were using it.' });
      else res.status(410).json({ error: result.error });
      return;
    }
    setSessionCookie(res, result.sessionToken);
    res.json({ player: result.player });
  });

  app.post('/api/login', async (req, res) => {
    const check = checkBody(req.body, ['username', 'password'], false);
    if (!check.ok) {
      sendBodyError(res, check);
      return;
    }
    const { username, password } = check.body;
    if (typeof username !== 'string' || username.length === 0 || username.length > 200) {
      res.status(400).json({ error: 'invalid_username', field: 'username', message: 'Enter your username.' });
      return;
    }
    if (typeof password !== 'string' || password.length === 0 || passwordLength(password) > PASSWORD_MAX) {
      res.status(400).json({ error: 'invalid_password', field: 'password', message: 'Enter your password.' });
      return;
    }
    const result = await login(ctx, limiter, req.ip ?? 'unknown', username, password);
    if (!result.ok) {
      if (result.error === 'rate_limited') {
        res.status(429).json({ error: 'rate_limited', message: 'Too many failed attempts. Try again in 15 minutes.' });
      } else {
        res.status(401).json({ error: 'bad_login', message: 'Wrong username or password.' });
      }
      return;
    }
    setSessionCookie(res, result.token);
    res.json({ player: result.player });
  });

  app.post('/api/logout', (req, res) => {
    const check = checkBody(req.body, [], true);
    if (!check.ok) {
      sendBodyError(res, check);
      return;
    }
    for (const name of [SESSION_COOKIE, FRAME_SESSION_COOKIE] as const) {
      const token = readCookie(req, name);
      if (token) deleteSession(ctx, token);
      clearSessionCookie(res, name);
    }
    res.json({ ok: true });
  });

  app.get('/api/me', (req, res) => {
    const session = sessionFromCookies(ctx, (name) => readCookie(req, name));
    if (!session) {
      for (const name of [SESSION_COOKIE, FRAME_SESSION_COOKIE] as const) if (readCookie(req, name)) clearSessionCookie(res, name);
      res.status(401).json({ error: 'signed_out' });
      return;
    }
    // Re-sent as the cookie it came in, with that cookie's own attributes.
    if (session.refreshed) res.cookie(session.cookie, session.token, { ...cookieKinds[session.cookie].options, maxAge: cookieKinds[session.cookie].maxAge });
    res.json({ player: session.player });
  });

  if (options.game) app.use('/api', gameRouter(ctx, options.game));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  if (options.clientDir) {
    const clientDir = options.clientDir;
    const indexHtml = join(clientDir, 'index.html');
    app.use(express.static(clientDir, { index: false }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (!existsSync(indexHtml)) {
        res.status(404).type('text/plain').send('The Quest client is not built yet: run npm run build.');
        return;
      }
      res.sendFile(indexHtml, { headers: { 'Cache-Control': 'no-cache' } });
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use(errorHandler);
  return app;
}
