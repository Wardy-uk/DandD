// HTTP side of the world, for signed-in players. Live movement is over the
// WebSocket (realtime.ts); this serves chunks, lists and adventurer creation.
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { SESSION_COOKIE, lookupSession } from './auth.ts';
import type { PublicPlayer } from './auth.ts';
import type { Ctx } from './db.ts';
import type { Game } from './game.ts';
import { MAX_ADVENTURERS, validAdventurerName } from './game.ts';
import { checkBody, readCookie, sendBodyError } from './http.ts';

const CHUNK_COORD = /^-?(0|[1-9][0-9]{0,6})$/;

type Authed = Request & { player?: PublicPlayer };

export function gameRouter(ctx: Ctx, game: Game): express.Router {
  const router = express.Router();

  // Per route, so unknown /api paths still fall through to a plain 404.
  const auth = (req: Authed, res: Response, next: NextFunction): void => {
    const token = readCookie(req, SESSION_COOKIE);
    const session = token ? lookupSession(ctx, token) : null;
    if (!session) {
      res.status(401).json({ error: 'signed_out' });
      return;
    }
    req.player = session.player;
    next();
  };

  router.get('/world', auth, (req: Authed, res) => {
    const player = req.player as PublicPlayer;
    res.json({
      you: player,
      maxAdventurers: MAX_ADVENTURERS,
      adventurers: game.adventurers(),
      places: game.discoveredPlaces(),
      chunks: game.generatedChunks(),
      regions: game.regions(),
    });
  });

  router.get('/world/trails', auth, (_req, res) => {
    res.json({ trails: game.trails() });
  });

  router.get('/world/chunk/:cx/:cy', auth, (req: Authed, res) => {
    const { cx, cy } = req.params as { cx: string; cy: string };
    if (!CHUNK_COORD.test(cx) || !CHUNK_COORD.test(cy)) {
      res.status(400).json({ error: 'invalid_chunk' });
      return;
    }
    let seenBy: number | undefined;
    const a = req.query.a;
    if (a !== undefined) {
      if (typeof a !== 'string' || !/^[1-9][0-9]{0,9}$/.test(a) || !game.ownedBy(Number(a), (req.player as PublicPlayer).id)) {
        res.status(400).json({ error: 'invalid_adventurer' });
        return;
      }
      seenBy = Number(a);
    }
    // Reads never generate: a chunk nobody has come near does not exist yet.
    const payload = game.chunkPayload(Number(cx), Number(cy), seenBy);
    if (!payload) {
      res.status(404).json({ error: 'not_generated' });
      return;
    }
    res.json(payload);
  });

  router.get('/adventurers', auth, (req: Authed, res) => {
    res.json({ adventurers: game.adventurersOf((req.player as PublicPlayer).id), max: MAX_ADVENTURERS });
  });

  router.post('/adventurers', auth, (req: Authed, res) => {
    const check = checkBody(req.body, ['name'], false);
    if (!check.ok) {
      sendBodyError(res, check);
      return;
    }
    const name = check.body.name;
    if (!validAdventurerName(name)) {
      res.status(400).json({
        error: 'invalid_name',
        field: 'name',
        message: 'A name is 2 to 24 characters: letters, spaces, apostrophes or hyphens, not starting or ending with a space.',
      });
      return;
    }
    const player = req.player as PublicPlayer;
    const result = game.createAdventurer(player.id, player.username, name);
    if (!result.ok) {
      res.status(409).json({ error: 'limit_reached', message: `You can have up to ${MAX_ADVENTURERS} adventurers.` });
      return;
    }
    res.status(201).json({ adventurer: result.adventurer });
  });

  return router;
}
