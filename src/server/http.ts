import type { NextFunction, Request, Response } from 'express';

/** A request that carries a body must carry JSON. */
export function jsonOnly(req: Request, res: Response, next: NextFunction): void {
  const length = req.headers['content-length'];
  const hasBody = (length !== undefined && length !== '0') || req.headers['transfer-encoding'] !== undefined;
  if (hasBody && !req.is('application/json')) {
    res.status(400).json({ error: 'json_only', message: 'Send the body as application/json.' });
    return;
  }
  next();
}

/** 400 for malformed JSON, 413 for oversized bodies, 500 (logged, generic) otherwise. */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  const type = (err as { type?: unknown } | null)?.type;
  if (type === 'entity.parse.failed') {
    res.status(400).json({ error: 'invalid_json', message: 'The body is not valid JSON.' });
    return;
  }
  if (type === 'entity.too.large') {
    res.status(413).json({ error: 'too_large' });
    return;
  }
  console.error('[quest] unhandled error:', err instanceof Error ? err.stack : err);
  if (!res.headersSent) res.status(500).json({ error: 'internal' });
}

export type Body = Record<string, unknown>;

export type BodyCheck = { ok: true; body: Body } | { ok: false; error: string; message: string; field?: string };

/**
 * The body must be a plain JSON object with no keys outside `allowed`.
 * `undefined` (no body at all) counts as {} only when `emptyAllowed`.
 */
export function checkBody(raw: unknown, allowed: readonly string[], emptyAllowed: boolean): BodyCheck {
  if (raw === undefined && emptyAllowed) return { ok: true, body: {} };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'invalid_body', message: 'The body must be a JSON object.' };
  }
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      return { ok: false, error: 'unknown_field', field: key, message: `Unexpected field: ${key}.` };
    }
  }
  return { ok: true, body: raw as Body };
}

export function sendBodyError(res: Response, check: Extract<BodyCheck, { ok: false }>): void {
  const payload: Record<string, string> = { error: check.error, message: check.message };
  if (check.field !== undefined) payload.field = check.field;
  res.status(400).json(payload);
}

/** Positive integer ids only: "12" yes; "012", "1.5", "-1", "abc" no. */
export function parseId(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,15}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * False when a browser says the request came from a page on another origin.
 * The play-ticket cookie has to be SameSite=None to work in NEURO's frame, so
 * SameSite no longer stops a page that NEURO embeds from riding on it: POSTs
 * and the WebSocket must come from Quest's own pages. The Origin must be the
 * public URL's origin or name the host the request was sent to. No Origin
 * (curl, the tests) is allowed: only browsers attach cookies by themselves,
 * and they send Origin on every POST and WebSocket.
 */
export function originAllowed(origin: string | undefined, host: string | undefined, publicOrigin: string): boolean {
  if (origin === undefined) return true;
  if (origin === publicOrigin) return true;
  try {
    return host !== undefined && new URL(origin).host === host.toLowerCase();
  } catch {
    return false; // "null" (a sandboxed or opaque page) or junk
  }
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
