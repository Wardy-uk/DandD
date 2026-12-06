// HTTP side of the world, for signed-in players. Live movement is over the
// WebSocket (realtime.ts); this serves chunks, lists and adventurer creation.
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { SESSION_COOKIE, lookupSession } from './auth.ts';
import type { PublicPlayer } from './auth.ts';
import type { Ctx } from './db.ts';
import type { Game } from './game.ts';
import { MAX_ADVENTURERS, validAdventurerName } from './game.ts';
import { checkBody, parseId, readCookie, sendBodyError } from './http.ts';
import { validateCreation } from '../rules/character.ts';
import { CALLING_DEFS, TALENTS, TALENT_CHOICES, ABILITIES } from '../rules/talents.ts';
import { PLACE_ID_RE } from './dungeons.ts';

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
      fights: game.fights.list(),
      graves: game.graves(),
      piles: game.piles(player.id),
      ground: game.trades.ground(),
      fallen: game.fallenOf(player.id),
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
    const id = (req.player as PublicPlayer).id;
    res.json({ adventurers: game.adventurersOf(id), fallen: game.fallenOf(id), max: MAX_ADVENTURERS });
  });

  /** What creation offers: callings, their level 1 talents and abilities. Static rules data. */
  router.get('/rules', auth, (_req, res) => {
    res.json({
      callings: Object.values(CALLING_DEFS).map((c) => ({
        ...c,
        abilityName: ABILITIES[c.ability].name,
        abilityText: ABILITIES[c.ability].text,
        talents: TALENT_CHOICES[c.id][0].map((id) => ({ id, name: TALENTS[id].name, text: TALENTS[id].text })),
      })),
    });
  });

  // ---------------------------------------------------------------------------
  // One adventurer: sheet, creation, level choice, gear, shop, healer, courier.
  // Every route checks the adventurer is yours; bodies allow only their own fields.

  type Handler = (advId: number, body: Record<string, unknown>, res: Response) => void;
  const mine = (fields: readonly string[], fn: Handler) => (req: Authed, res: Response): void => {
    const id = parseId(req.params.id);
    if (id === null || !game.ownedBy(id, (req.player as PublicPlayer).id)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const check = checkBody(req.body, fields, fields.length === 0);
    if (!check.ok) {
      sendBodyError(res, check);
      return;
    }
    fn(id, check.body, res);
  };
  const reply = (res: Response, r: { ok: boolean; error?: string; message?: string; field?: string } & Record<string, unknown>): void => {
    if (r.ok) {
      res.json(r);
      return;
    }
    const status = r.error === 'in_fight' || r.error === 'already_created' || r.error === 'not_enough_gold' ? 409 : 400;
    res.status(status).json({ error: r.error, ...(r.message ? { message: r.message } : {}), ...(r.field ? { field: r.field } : {}) });
  };

  router.get('/adventurers/:id/sheet', auth, mine([], (id, _b, res) => {
    res.json({ sheet: game.sheet(id), parcels: game.trades.parcelsFor(id), trade: (() => {
      const t = game.trades.tradeOf(id);
      return t ? game.trades.publicTrade(t) : null;
    })() });
  }));

  router.post('/adventurers/:id/create', auth, (req: Authed, res) => {
    const id = parseId(req.params.id);
    if (id === null || !game.ownedBy(id, (req.player as PublicPlayer).id)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const v = validateCreation(req.body);
    if (!v.ok) {
      res.status(400).json({ error: v.error, field: v.field, message: v.message });
      return;
    }
    reply(res, game.createCharacter(id, v.value));
  });

  router.post('/adventurers/:id/level', auth, mine(['talent', 'stat'], (id, b, res) => reply(res, game.chooseLevel(id, b.talent, b.stat))));
  router.post('/adventurers/:id/equip', auth, mine(['item'], (id, b, res) => reply(res, game.equip(id, b.item, true))));
  router.post('/adventurers/:id/unequip', auth, mine(['item'], (id, b, res) => reply(res, game.equip(id, b.item, false))));
  router.post('/adventurers/:id/drink', auth, mine(['item'], (id, b, res) => reply(res, game.drink(id, b.item))));
  router.get('/adventurers/:id/shop', auth, mine([], (id, _b, res) => reply(res, game.shop(id))));
  router.post('/adventurers/:id/buy', auth, mine(['base'], (id, b, res) => reply(res, game.buy(id, b.base))));
  router.post('/adventurers/:id/sell', auth, mine(['item'], (id, b, res) => reply(res, game.sell(id, b.item))));
  router.post('/adventurers/:id/heal', auth, mine([], (id, _b, res) => reply(res, game.heal(id))));
  router.post('/adventurers/:id/scar', auth, mine(['stat'], (id, b, res) => reply(res, game.removeScar(id, b.stat))));
  router.post('/adventurers/:id/salvage', auth, mine(['item'], (id, b, res) => reply(res, game.forge.salvage(id, b.item))));
  router.post('/adventurers/:id/forge', auth, mine(['op', 'item', 'other', 'prop'], (id, b, res) => {
    if (b.op !== 'combine' && b.op !== 'upgrade' && b.op !== 'reforge') {
      res.status(400).json({ error: 'invalid_op', field: 'op' });
      return;
    }
    reply(res, game.forge.craft(id, b.op, b.item, b.other, b.prop));
  }));
  router.get('/adventurers/:id/board', auth, mine([], (id, _b, res) => {
    const a = game.adv(id);
    const board = a ? game.jobs.boardAt(a) : null;
    if (!board) {
      res.status(400).json({ error: 'not_in_settlement', message: 'Quest boards are in the settlements.' });
      return;
    }
    res.json({ ...board, taken: game.jobs.takenToday(id), active: game.jobs.list(id) });
  }));
  router.post('/adventurers/:id/jobs', auth, mine(['job'], (id, b, res) => reply(res, game.jobs.take(id, b.job))));
  router.post('/adventurers/:id/jobs/:jid/:what', auth, (req: Authed, res, next) => {
    const jid = parseId(req.params.jid);
    const what = req.params.what;
    if (jid === null || (what !== 'turnin' && what !== 'abandon')) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    mine([], (id, _b, r2) => reply(r2, what === 'turnin' ? game.jobs.turnIn(id, jid) : game.jobs.abandon(id, jid)))(req, res);
    void next;
  });
  router.post('/adventurers/:id/courier', auth, mine(['to', 'items', 'gold'], (id, b, res) => reply(res, game.trades.send(id, b.to, b.items, b.gold))));

  /** Everyone a parcel can go to: living, created adventurers of active players. */
  router.get('/recipients', auth, (_req, res) => {
    res.json({ recipients: game.adventurers().filter((a) => a.created).map((a) => ({ id: a.id, name: a.name, player: a.player })) });
  });

  /** A dungeon interior, for players with an adventurer inside it. */
  router.get('/dungeon/:placeId', auth, (req: Authed, res) => {
    const placeId = req.params.placeId as string;
    if (!PLACE_ID_RE.test(placeId)) {
      res.status(400).json({ error: 'invalid_place' });
      return;
    }
    const payload = game.dungeonPayload(placeId, (req.player as PublicPlayer).id);
    if (!payload) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(payload);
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
