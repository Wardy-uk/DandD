// HTTP side of the world, for signed-in players. Live movement is over the
// WebSocket (realtime.ts); this serves chunks, lists and adventurer creation.
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { sessionFromCookies } from './auth.ts';
import type { PublicPlayer } from './auth.ts';
import type { Ctx } from './db.ts';
import type { Game } from './game.ts';
import { MAX_ADVENTURERS, validAdventurerName } from './game.ts';
import { checkBody, parseId, readCookie, sendBodyError } from './http.ts';
import { validateCreation } from '../rules/character.ts';
import { CALLING_DEFS, TALENTS, TALENT_CHOICES, ABILITIES } from '../rules/talents.ts';
import { PLACE_ID_RE } from './dungeons.ts';
import { MAX_INPUT_CHARS } from './dm.ts';

const CHUNK_COORD = /^-?(0|[1-9][0-9]{0,6})$/;

type Authed = Request & { player?: PublicPlayer };

export function gameRouter(ctx: Ctx, game: Game): express.Router {
  const router = express.Router();

  // Per route, so unknown /api paths still fall through to a plain 404.
  const auth = (req: Authed, res: Response, next: NextFunction): void => {
    // quest_session, or NEURO's frame cookie (quest_frame_session).
    const session = sessionFromCookies(ctx, (name) => readCookie(req, name));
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
      npcs: game.npcs.publicAll(),
      // Phase 3b: monster bands people know of, and burnt hamlets.
      living: game.living.publicView(),
      // Phase 4a: factions, with only the holdings someone has found.
      factions: game.factions.publicView(),
      // Phase 5c: the world clock's epochs and speed, once; the client runs the clock itself.
      clock: game.clockView(),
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
    const status = r.error === 'in_fight' || r.error === 'already_created' || r.error === 'not_enough_gold' || r.error === 'duplicate_target' ? 409 : 400;
    res.status(status).json({ error: r.error, ...(r.message ? { message: r.message } : {}), ...(r.field ? { field: r.field } : {}) });
  };

  router.get('/adventurers/:id/sheet', auth, mine([], (id, _b, res) => {
    const h = game.happenings.of(id);
    const a = game.adv(id);
    res.json({ sheet: game.sheet(id), parcels: game.trades.parcelsFor(id), trade: (() => {
      const t = game.trades.tradeOf(id);
      return t ? game.trades.publicTrade(t) : null;
    })(), happening: h ? game.happenings.publicOf(h) : null, life: a ? game.life.visibleTo(a) : { entities: [], tracks: [] } });
  }));

  /** Phase 3b: today's news and rumours where the adventurer stands (a settlement or hamlet). */
  router.get('/adventurers/:id/news', auth, mine([], (id, _b, res) => {
    const a = game.adv(id);
    const town = a ? game.settlementAt(a) : null;
    if (!a || !town) {
      res.status(400).json({ error: 'not_in_settlement', message: 'News is told in settlements and hamlets.' });
      return;
    }
    const news = game.living.newsAt(town.id);
    if (!news) {
      res.status(400).json({ error: 'not_in_settlement' });
      return;
    }
    // Seen by a player: worth rewording (in the background, when the budget allows).
    if (news.source === 'template') game.naming.queueNews(town.id, town.name, news.day, news.stable);
    res.json({ place: { id: town.id, name: town.name, kind: town.kind }, day: news.day, lines: news.lines, source: news.source });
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
  /** Search the ground where the adventurer stands for materials (outside settlements; a few a day). */
  router.post('/adventurers/:id/gather', auth, mine([], (id, _b, res) => reply(res, game.gathering.gather(id))));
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
    const open = game.townCheck(id, 'board');
    if (!open.ok) {
      res.status(open.error === 'in_fight' ? 409 : 400).json({ error: open.error, ...(open.message ? { message: open.message } : {}) });
      return;
    }
    // Seen by a player: worth rewording (in the background, when the budget allows).
    game.naming.queueJobs(board.jobs);
    // Phase 4a: a notice-board posting can be offered as an arc (one per board a day, never twice).
    if (a) game.arcs.offer(a, { k: 'board', placeId: board.settlement.id, day: board.day });
    res.json({ ...board, jobs: game.naming.overlay(board.jobs), taken: game.jobs.takenToday(id), active: game.jobs.list(id), wanted: a ? game.npcs.wanted(a.id) : [] });
  }));
  router.post('/adventurers/:id/jobs', auth, mine(['job'], (id, b, res) => {
    const open = game.townCheck(id, 'board');
    if (!open.ok) return reply(res, open);
    reply(res, game.jobs.take(id, b.job));
  }));
  router.post('/adventurers/:id/jobs/:jid/:what', auth, (req: Authed, res, next) => {
    const jid = parseId(req.params.jid);
    const what = req.params.what;
    if (jid === null || (what !== 'turnin' && what !== 'abandon')) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    mine([], (id, _b, r2) => {
      if (what === 'turnin') {
        const open = game.townCheck(id, 'board');
        if (!open.ok) return reply(r2, open);
      }
      reply(r2, what === 'turnin' ? game.jobs.turnIn(id, jid) : game.jobs.abandon(id, jid));
    })(req, res);
    void next;
  });
  router.post('/adventurers/:id/courier', auth, mine(['to', 'items', 'gold'], (id, b, res) => reply(res, game.trades.send(id, b.to, b.items, b.gold))));

  // ---------------------------------------------------------------------------
  // Phase 3: the DM's story, typing to the DM, leads and bounties.

  /** A page of the story, oldest first. ?before=<line id> pages back; ?limit=1..100 (default 40). */
  router.get('/adventurers/:id/story', auth, mine([], (id, _b, res) => {
    const q = (res.req as Request).query;
    for (const k of Object.keys(q)) {
      if (k !== 'before' && k !== 'limit') {
        res.status(400).json({ error: 'unknown_field', field: k });
        return;
      }
    }
    let before: number | null = null;
    if (q.before !== undefined) {
      before = parseId(q.before);
      if (before === null) {
        res.status(400).json({ error: 'invalid_before', field: 'before' });
        return;
      }
    }
    let limit = 40;
    if (q.limit !== undefined) {
      const n = parseId(q.limit);
      if (n === null || n > 100) {
        res.status(400).json({ error: 'invalid_limit', field: 'limit', message: 'limit is 1 to 100.' });
        return;
      }
      limit = n;
    }
    res.json(game.dm.history(id, before, limit));
  }));

  /**
   * Type to the DM. `text` is 1 to 500 characters on one line, with no control
   * characters, tabs or newlines
   * (junk is refused, never trimmed to fit); `npc` optionally addresses an NPC
   * by id. 202: the reply arrives over the WebSocket as story lines.
   */
  router.post('/adventurers/:id/say', auth, mine(['text', 'npc'], (id, b, res) => {
    const text = b.text;
    if (typeof text !== 'string' || text.trim() === '' || [...text].length > MAX_INPUT_CHARS || /[\u0000-\u001f\u007f]/.test(text)) {
      res.status(400).json({ error: 'invalid_text', field: 'text', message: `Say something: 1 to ${MAX_INPUT_CHARS} characters.` });
      return;
    }
    let npc: number | null = null;
    if (b.npc !== undefined) {
      if (typeof b.npc !== 'number' || !Number.isInteger(b.npc) || b.npc <= 0) {
        res.status(400).json({ error: 'invalid_npc', field: 'npc' });
        return;
      }
      npc = b.npc;
    }
    const r = game.dm.say(id, text.trim(), npc);
    if (!r.ok) {
      res.status(r.error === 'too_fast' || r.error === 'busy' ? 429 : r.error === 'create_first' ? 409 : 400).json({ error: r.error, message: r.message });
      return;
    }
    res.status(202).json({ ok: true });
  }));

  // ---------------------------------------------------------------------------
  // Phase 4a: arcs. Every route checks the adventurer is yours, and every arc
  // action checks this adventurer is offered, invited to or on that arc.

  router.get('/adventurers/:id/arcs', auth, mine([], (id, _b, res) => {
    res.json({ arcs: game.arcs.list(id) });
  }));

  // Phase 5a: "What now?" for this adventurer (also pushed live as 'whatnow').
  router.get('/adventurers/:id/whatnow', auth, mine([], (id, _b, res) => {
    const a = game.adv(id);
    res.json({ items: a ? game.whatNow.items(a) : [] });
  }));

  // Phase 5b: What you know. This adventurer's own beliefs as words and times (no fact ids, no links, no truth),
  // and opening the panel marks them seen (the "N new" badge). Pushed as a 'knowledge' nudge; the client refetches.
  router.get('/adventurers/:id/knowledge', auth, mine([], (id, _b, res) => {
    res.json(game.knowledge.panel(id));
  }));
  router.post('/adventurers/:id/knowledge/seen', auth, mine([], (id, _b, res) => {
    game.knowledge.markSeen(id);
    res.json({ ok: true, fresh: 0 });
  }));

  const arcStatus = (error: string): number => (error === 'no_such_offer' || error === 'no_such_arc' ? 404 : error === 'too_many_arcs' || error === 'not_enough' || error === 'same_target' ? 409 : 400);
  router.post('/adventurers/:id/arcs/:aid/:what', auth, (req: Authed, res) => {
    const aid = parseId(req.params.aid);
    const what = req.params.what;
    if (aid === null || !['accept', 'park', 'decline', 'abandon', 'choose', 'handover'].includes(what as string)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    mine(what === 'choose' ? ['choice'] : [], (id, b, r2) => {
      const r =
        what === 'accept'
          ? game.arcs.accept(id, aid)
          : what === 'park'
            ? game.arcs.park(id, aid)
            : what === 'decline'
            ? game.arcs.decline(id, aid)
            : what === 'abandon'
              ? game.arcs.abandon(id, aid)
              : what === 'choose'
                ? game.arcs.choose(id, aid, b.choice)
                : game.arcs.handOver(id, aid);
      if (r.ok) {
        r2.json({ ...r, arcs: game.arcs.list(id) });
        return;
      }
      r2.status(arcStatus(r.error)).json({ error: r.error, ...('message' in r && r.message ? { message: r.message } : {}) });
    })(req, res);
  });

  // ---------------------------------------------------------------------------
  // Phase 4b: "while you were away". Shown once per return until dismissed.

  router.get('/adventurers/:id/recap', auth, mine([], (id, _b, res) => {
    res.json({ recap: game.recaps.current(id) });
  }));

  router.post('/adventurers/:id/recap/:rid/dismiss', auth, (req: Authed, res) => {
    const rid = parseId(req.params.rid);
    if (rid === null) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    mine([], (id, _b, r2) => {
      if (!game.recaps.dismiss(id, rid)) {
        r2.status(404).json({ error: 'not_found' });
        return;
      }
      r2.json({ ok: true });
    })(req, res);
  });

  /** Leads this adventurer has heard, with where each points (the rumour markers). */
  router.get('/adventurers/:id/leads', auth, mine([], (id, _b, res) => {
    res.json({ leads: game.dm.leadsOf(id) });
  }));

  /** Pay a bounty at another settlement's board: clears being wanted there. */
  router.post('/adventurers/:id/bounty', auth, mine(['wanted'], (id, b, res) => {
    const a = game.adv(id);
    if (!a) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    reply(res, game.npcs.payBounty(a, b.wanted));
  }));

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
