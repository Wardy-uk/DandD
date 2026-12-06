import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  LoginLimiter,
  PASSWORD_MAX,
  SESSION_COOKIE,
  SESSION_MS,
  USERNAME_RE,
  deleteSession,
  isValidPassword,
  login,
  lookupSession,
  passwordLength,
} from './auth.ts';
import type { Ctx } from './db.ts';
import { checkBody, errorHandler, jsonOnly, sendBodyError } from './http.ts';
import { acceptInvite, peekInvite } from './invites.ts';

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

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return null;
      }
    }
  }
  return null;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const USERNAME_MESSAGE = 'Username must be 3 to 20 characters: letters, numbers, _ or -.';
const PASSWORD_MESSAGE = 'Password must be 10 to 200 characters.';

export interface PublicAppOptions {
  /** Folder holding the built client (dist/client). Omit to serve the API only. */
  clientDir?: string;
  limiter?: LoginLimiter;
}

export function createPublicApp(ctx: Ctx, options: PublicAppOptions = {}): express.Express {
  const app = express();
  const limiter = options.limiter ?? new LoginLimiter(ctx.clock);
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: ctx.config.production,
    path: '/',
  };

  app.disable('x-powered-by');
  // Funnel proxies from loopback; trust its X-Forwarded-For, nobody else's.
  app.set('trust proxy', 'loopback');
  app.use(stripPrefix);
  app.use(jsonOnly);
  app.use(express.json({ limit: '16kb' }));

  const setSessionCookie = (res: Response, token: string): void => {
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS });
  };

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
    const token = readCookie(req, SESSION_COOKIE);
    if (token) deleteSession(ctx, token);
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.json({ ok: true });
  });

  app.get('/api/me', (req, res) => {
    const token = readCookie(req, SESSION_COOKIE);
    const session = token ? lookupSession(ctx, token) : null;
    if (!session || !token) {
      if (token) res.clearCookie(SESSION_COOKIE, cookieOptions);
      res.status(401).json({ error: 'signed_out' });
      return;
    }
    if (session.refreshed) setSessionCookie(res, token);
    res.json({ player: session.player });
  });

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
