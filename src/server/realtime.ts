// Live presence and movement over a WebSocket on the public server.
// Same session cookie as HTTP; the same /quest prefix rule as HTTP.
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import { lookupSession, sessionFromCookies } from './auth.ts';
import type { Ctx } from './db.ts';
import type { Game, GameEvent } from './game.ts';
import { originAllowed } from './http.ts';
import { PREFIX } from './routes-public.ts';

export const WS_PATH = '/ws';
const MAX_MESSAGE_BYTES = 4096;
const MAX_MESSAGES_PER_SECOND = 20;
const PING_MS = 30_000;

/** Phase 2 message types and the only fields each may carry (besides t). */
const SHAPES: Record<string, readonly string[]> = {
  fight: ['a', 'x', 'y', 'target', 'thrown', 'ability', 'item'],
  join: ['fight'],
  rest: ['mode'],
  stopRest: [],
  enter: [],
  leave: [],
  loot: ['kind', 'id'],
  chest: ['id'],
  drop: ['item'],
  pickup: ['item'],
  trade: ['a', 'with', 'items', 'gold'],
  // Phase 3b: hail road folk (to talk to them), and choose a happening's option.
  hail: ['entity'],
  happening: ['id', 'choice'],
};

interface Client {
  ws: WebSocket;
  playerId: number;
  token: string;
  /** The lifetime of the cookie the token came in (the frame cookie's is shorter). */
  ttlMs: number;
  advId: number | null;
  windowStart: number;
  windowCount: number;
  alive: boolean;
}

function cookieFrom(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** The path of an upgrade request after the same /quest strip the HTTP side does. */
export function upgradePath(url: string | undefined): string {
  let path = (url ?? '/').split('?')[0];
  if (path === PREFIX || path.startsWith(`${PREFIX}/`)) path = path.slice(PREFIX.length) || '/';
  return path;
}

function refuse(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * `build` names the client bundle the server is serving (from dist/client/index.html),
 * sent in hello so a page left open across a deploy can say "reload".
 */
export function attachRealtime(server: Server, ctx: Ctx, game: Game, build = ''): { close(): void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  const clients = new Set<Client>();
  const publicOrigin = new URL(ctx.config.publicUrl).origin;

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (upgradePath(req.url) !== WS_PATH) {
      refuse(socket, 404, 'Not Found');
      return;
    }
    // The play-ticket cookie is SameSite=None: only Quest's own pages may open the socket with it.
    if (!originAllowed(req.headers.origin, req.headers.host, publicOrigin)) {
      refuse(socket, 403, 'Forbidden');
      return;
    }
    // quest_session, or NEURO's frame cookie (quest_frame_session).
    const session = sessionFromCookies(ctx, (name) => cookieFrom(req, name));
    if (!session) {
      refuse(socket, 401, 'Unauthorized');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { ws, playerId: session.player.id, token: session.token, ttlMs: session.ttlMs, advId: null, windowStart: 0, windowCount: 0, alive: true };
      clients.add(client);
      game.playerConnection(client.playerId, 1);
      send(client, { t: 'hello', player: session.player, build });
      ws.on('message', (data: RawData) => onMessage(client, data));
      // An oversized or malformed frame makes ws emit 'error' (then it closes the
      // socket with 1009 or 1002). Without a listener that error would crash the server.
      ws.on('error', () => {});
      ws.on('pong', () => {
        client.alive = true;
      });
      ws.on('close', () => {
        clients.delete(client);
        game.playerConnection(client.playerId, -1);
        if (client.advId !== null) game.attach(client.advId, -1);
        client.advId = null;
      });
    });
  });

  function send(client: Client, msg: unknown): void {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(msg));
  }

  const unsubscribe = game.onEvent((e: GameEvent) => {
    if (e.to === 'kick') {
      for (const c of clients) if (c.playerId === e.playerId) c.ws.close(4001, 'signed out');
      return;
    }
    const text = JSON.stringify(e.msg);
    for (const c of clients) {
      if (e.to === 'player' && c.playerId !== e.playerId) continue;
      if (c.ws.readyState === WebSocket.OPEN) c.ws.send(text);
    }
  });

  function onMessage(client: Client, data: RawData): void {
    // The session must still be good (logout, reset and removal all end it).
    const session = lookupSession(ctx, client.token, client.ttlMs);
    if (!session || session.player.id !== client.playerId) {
      client.ws.close(4001, 'signed out');
      return;
    }
    const now = ctx.clock().getTime();
    if (now - client.windowStart >= 1000) {
      client.windowStart = now;
      client.windowCount = 0;
    }
    if (++client.windowCount > MAX_MESSAGES_PER_SECOND) {
      send(client, { t: 'error', error: 'too_fast' });
      return;
    }
    let msg: unknown;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      send(client, { t: 'error', error: 'invalid_json' });
      return;
    }
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
      send(client, { t: 'error', error: 'invalid_message' });
      return;
    }
    const m = msg as Record<string, unknown>;
    switch (m.t) {
      case 'play': {
        const id = m.id;
        if (typeof id !== 'number' || !Number.isInteger(id) || !game.ownedBy(id, client.playerId)) {
          send(client, { t: 'error', error: 'not_yours' });
          return;
        }
        if (client.advId !== id) {
          if (client.advId !== null) game.attach(client.advId, -1);
          client.advId = id;
          game.attach(id, 1);
        }
        send(client, { t: 'playing', id });
        return;
      }
      case 'move': {
        if (client.advId === null) {
          send(client, { t: 'error', error: 'not_playing' });
          return;
        }
        if (typeof m.x !== 'number' || typeof m.y !== 'number') {
          send(client, { t: 'error', error: 'invalid_target' });
          return;
        }
        const r = game.requestMove(client.advId, m.x, m.y);
        if (!r.ok) send(client, { t: 'error', error: r.error });
        return;
      }
      case 'travel': {
        if (client.advId === null) {
          send(client, { t: 'error', error: 'not_playing' });
          return;
        }
        if (typeof m.placeId !== 'string' || m.placeId.length > 64) {
          send(client, { t: 'error', error: 'unknown_place' });
          return;
        }
        // Phase 5a: Travel is a Go to a found place: it walks the whole way and stops for trouble.
        const r = game.walks.go(client.advId, `place:${m.placeId}`);
        if (!r.ok) send(client, { t: 'error', error: r.error });
        return;
      }
      // Phase 5a: Go from "What now" (or Carry on). The key is resolved by the server for this adventurer only.
      case 'go': {
        if (client.advId === null) {
          send(client, { t: 'error', error: 'not_playing' });
          return;
        }
        if (typeof m.key !== 'string' || m.key.length > 80) {
          send(client, { t: 'error', error: 'no_target' });
          return;
        }
        const r = game.walks.go(client.advId, m.key);
        if (!r.ok) send(client, { t: 'error', error: r.error, ...(r.message ? { message: r.message } : {}) });
        return;
      }
      case 'stop': {
        if (client.advId !== null) game.stop(client.advId);
        return;
      }
      default:
        break;
    }
    // Phase 2 messages: each needs an adventurer being played, and only its own fields.
    const shape = SHAPES[String(m.t)];
    if (!shape) {
      send(client, { t: 'error', error: 'unknown_message' });
      return;
    }
    if (!Object.keys(m).every((k) => k === 't' || shape.includes(k))) {
      send(client, { t: 'error', error: 'invalid_message', for: m.t });
      return;
    }
    if (client.advId === null) {
      send(client, { t: 'error', error: 'not_playing' });
      return;
    }
    const id = client.advId;
    const err = (e: string | null | undefined, extra: Record<string, unknown> = {}): void => {
      if (e) send(client, { t: 'error', error: e, for: m.t, ...extra });
      else send(client, { t: 'ok', for: m.t });
    };
    const res = (r: { ok: boolean; error?: string; message?: string }): void => (r.ok ? err(null) : err(r.error, r.message ? { message: r.message } : {}));
    switch (m.t) {
      case 'fight':
        err(game.fights.action(id, m));
        return;
      case 'join':
        err(game.fights.join(id, m.fight));
        return;
      case 'rest':
        if (m.mode !== 'plain' && m.mode !== 'meditate' && m.mode !== 'pray') return err('invalid_mode');
        return res(game.startRest(id, m.mode));
      case 'stopRest':
        return res(game.stopRest(id));
      case 'enter':
        return res(game.enterDungeon(id));
      case 'leave':
        return res(game.leaveDungeon(id));
      case 'loot':
        return res(game.loot(id, m.kind, m.id));
      case 'chest':
        return res(game.openChest(id, m.id));
      case 'drop':
        return res(game.trades.drop(id, m.item));
      case 'pickup':
        return res(game.trades.pickup(id, m.item));
      case 'hail': {
        const r = game.life.hail(id, m.entity);
        if (!r.ok) return err(r.error, r.message ? { message: r.message } : {});
        send(client, { t: 'hailed', advId: id, npc: r.npc });
        return err(null);
      }
      case 'happening':
        return res(game.happenings.choose(id, m.id, m.choice));
      case 'trade': {
        if (m.a === 'open') return res(game.trades.open(id, m.with));
        if (m.a === 'offer') return res(game.trades.offer(id, m.items, m.gold));
        if (m.a === 'accept') return res(game.trades.accept(id));
        if (m.a === 'cancel') return res(game.trades.cancelFor(id, 'Trade cancelled.'));
        return err('invalid_message');
      }
      default:
        send(client, { t: 'error', error: 'unknown_message' });
    }
  }

  const ping = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }, PING_MS);
  ping.unref();

  return {
    close() {
      clearInterval(ping);
      unsubscribe();
      for (const c of clients) c.ws.terminate();
      wss.close();
    },
  };
}
