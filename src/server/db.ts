import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Config } from './config.ts';

/** Every "now" read goes through this, so tests can pin time. */
export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

export interface Ctx {
  db: DatabaseSync;
  clock: Clock;
  config: Config;
}

export interface Migration {
  version: number;
  sql: string;
  /**
   * Rebuilds a table other tables point at (SQLite cannot change a CHECK in
   * place). Runs with foreign keys off, the documented way, and then checks
   * the tables named here still point at real rows before committing.
   */
  rebuild?: { checkTables: string[] };
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE players (
        id INTEGER PRIMARY KEY,
        username TEXT UNIQUE NOT NULL COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        removed_at TEXT
      );
      CREATE TABLE invites (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
        token_hash TEXT UNIQUE NOT NULL,
        note TEXT,
        player_id INTEGER REFERENCES players(id),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        revoked_at TEXT
      );
      CREATE INDEX invites_player ON invites(player_id);
      CREATE TABLE sessions (
        id INTEGER PRIMARY KEY,
        token_hash TEXT UNIQUE NOT NULL,
        player_id INTEGER NOT NULL REFERENCES players(id),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX sessions_player ON sessions(player_id);
    `,
  },
  {
    // Phase 1: the world, adventurers and exploration.
    version: 2,
    sql: `
      CREATE TABLE world (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        seed INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE regions (
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        name TEXT NOT NULL,
        theme TEXT NOT NULL,
        danger INTEGER NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('template', 'dm')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (rx, ry)
      );
      CREATE TABLE chunks (
        cx INTEGER NOT NULL,
        cy INTEGER NOT NULL,
        terrain BLOB NOT NULL,
        feature BLOB NOT NULL,
        height BLOB NOT NULL,
        explored BLOB NOT NULL,
        generated_at TEXT NOT NULL,
        PRIMARY KEY (cx, cy)
      );
      CREATE TABLE adventurers (
        id INTEGER PRIMARY KEY,
        player_id INTEGER NOT NULL REFERENCES players(id),
        name TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX adventurers_player ON adventurers(player_id);
      CREATE TABLE places (
        id TEXT PRIMARY KEY,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('settlement', 'dungeon', 'ruin', 'landmark')),
        name TEXT NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('template', 'dm')),
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        is_start INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        discovered_at TEXT,
        discovered_by INTEGER REFERENCES adventurers(id)
      );
      CREATE TABLE adventurer_seen (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        cx INTEGER NOT NULL,
        cy INTEGER NOT NULL,
        bits BLOB NOT NULL,
        PRIMARY KEY (adventurer_id, cx, cy)
      );
      CREATE TABLE adventurer_trail (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX adventurer_trail_adv ON adventurer_trail(adventurer_id, id);
    `,
  },
  {
    // Phase 2: characters, fights, loot, death, graves and dungeons. Every
    // existing row is kept; existing adventurers have a name only, so they
    // are marked as needing creation (created = 0) and get no invented stats.
    version: 3,
    sql: `
      ALTER TABLE adventurers ADD COLUMN plane TEXT NOT NULL DEFAULT 'world';
      ALTER TABLE adventurers ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN calling TEXT;
      ALTER TABLE adventurers ADD COLUMN stats TEXT;
      ALTER TABLE adventurers ADD COLUMN skills TEXT;
      ALTER TABLE adventurers ADD COLUMN talents TEXT;
      ALTER TABLE adventurers ADD COLUMN level INTEGER;
      ALTER TABLE adventurers ADD COLUMN xp INTEGER;
      ALTER TABLE adventurers ADD COLUMN hp INTEGER;
      ALTER TABLE adventurers ADD COLUMN scars TEXT;
      ALTER TABLE adventurers ADD COLUMN death_mode TEXT CHECK (death_mode IN ('normal', 'hardcore'));
      ALTER TABLE adventurers ADD COLUMN gold INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN gold_unbanked INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN pool INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE adventurers ADD COLUMN safe_place TEXT;
      ALTER TABLE adventurers ADD COLUMN deeds TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE adventurers ADD COLUMN died_at TEXT;
      ALTER TABLE places ADD COLUMN shrine INTEGER NOT NULL DEFAULT 0;
      UPDATE places SET shrine = 1 WHERE kind = 'landmark' AND name LIKE '%Shrine';
      CREATE TABLE items (
        -- AUTOINCREMENT: an item id is never reused, so a stale or repeated
        -- request can never land on a different item.
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        base TEXT NOT NULL,
        rarity TEXT NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare', 'legendary')),
        props TEXT NOT NULL DEFAULT '[]',
        name TEXT NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('base', 'template', 'dm')),
        holder TEXT NOT NULL CHECK (holder IN ('adventurer', 'pile', 'grave', 'parcel', 'ground')),
        holder_id INTEGER NOT NULL,
        slot TEXT CHECK (slot IN ('weapon', 'shield', 'armour', 'trinket')),
        banked INTEGER NOT NULL DEFAULT 1,
        qty INTEGER NOT NULL DEFAULT 1 CHECK (qty >= 1),
        created_at TEXT NOT NULL
      );
      CREATE INDEX items_holder ON items(holder, holder_id);
      CREATE TABLE piles (
        id INTEGER PRIMARY KEY,
        owner_id INTEGER NOT NULL REFERENCES adventurers(id),
        plane TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        gold INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        taken_at TEXT
      );
      CREATE TABLE graves (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        plane TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        name TEXT NOT NULL,
        calling TEXT NOT NULL,
        level INTEGER NOT NULL,
        deeds TEXT NOT NULL,
        killed_by TEXT,
        gold INTEGER NOT NULL DEFAULT 0,
        died_at TEXT NOT NULL
      );
      CREATE TABLE dungeons (
        place_id TEXT PRIMARY KEY REFERENCES places(id),
        size INTEGER NOT NULL,
        danger INTEGER NOT NULL,
        terrain BLOB NOT NULL,
        feature BLOB NOT NULL,
        height BLOB NOT NULL,
        explored BLOB NOT NULL,
        plan TEXT NOT NULL,
        groups TEXT NOT NULL,
        chests TEXT NOT NULL,
        generated_at TEXT NOT NULL
      );
      CREATE TABLE fights (
        id INTEGER PRIMARY KEY,
        plane TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'won', 'lost', 'escaped')),
        state TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX fights_status ON fights(status);
      CREATE TABLE parcels (
        id INTEGER PRIMARY KEY,
        from_id INTEGER NOT NULL REFERENCES adventurers(id),
        to_id INTEGER NOT NULL REFERENCES adventurers(id),
        gold INTEGER NOT NULL DEFAULT 0,
        fee INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        returned_at TEXT
      );
      CREATE INDEX parcels_to ON parcels(to_id);
      CREATE INDEX parcels_from ON parcels(from_id);
      CREATE TABLE jobs_taken (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        job_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('bounty', 'clear', 'delivery', 'gather')),
        spec TEXT NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0,
        share REAL NOT NULL DEFAULT 1,
        item_id INTEGER,
        taken_at TEXT NOT NULL,
        resolved_at TEXT,
        done_at TEXT,
        abandoned_at TEXT
      );
      CREATE UNIQUE INDEX jobs_taken_once ON jobs_taken(adventurer_id, job_id);
      CREATE TABLE ground (
        item_id INTEGER PRIMARY KEY REFERENCES items(id),
        plane TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        dropped_by INTEGER REFERENCES adventurers(id),
        dropped_at TEXT NOT NULL
      );
    `,
  },
  {
    // Phase 3: the DM. AI settings and the spend ledger, the background naming
    // queue, story lines, NPCs, wanted, talked-down prices, region lore and
    // leads, visits (for first and repeat arrivals) and reworded job text.
    // Names written by the AI use the existing named_by value 'dm'.
    version: 4,
    sql: `
      CREATE TABLE ai_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE ai_settings_log (
        id INTEGER PRIMARY KEY,
        ts TEXT NOT NULL,
        changes TEXT NOT NULL
      );
      CREATE TABLE ai_ledger (
        id INTEGER PRIMARY KEY,
        ts TEXT NOT NULL,
        -- Local calendar day (YYYY-MM-DD) of ts, for monthly and daily pacing.
        day TEXT NOT NULL,
        feature TEXT NOT NULL,
        player_id INTEGER,
        adventurer_id INTEGER,
        model TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'refusal', 'error', 'skipped_budget')),
        fallback INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX ai_ledger_day ON ai_ledger(day);
      CREATE TABLE ai_queue (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('region', 'item', 'job')),
        target TEXT NOT NULL,
        payload TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (kind, target)
      );
      CREATE INDEX ai_queue_status ON ai_queue(status, next_at);
      CREATE TABLE story_lines (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        ts TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('player', 'dm', 'npc', 'roll', 'system')),
        speaker TEXT,
        text TEXT NOT NULL,
        place_id TEXT
      );
      CREATE INDEX story_lines_adv ON story_lines(adventurer_id, id);
      CREATE TABLE npcs (
        id INTEGER PRIMARY KEY,
        -- The settlement an NPC belongs to. Nullable on purpose: NPCs away from
        -- any settlement (travellers, patrols) can exist later, placed by x, y.
        place_id TEXT REFERENCES places(id),
        slot INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('smith', 'healer', 'shopkeeper', 'board_keeper', 'innkeeper', 'local', 'guard')),
        name TEXT NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('template', 'dm')),
        traits TEXT NOT NULL DEFAULT '{}',
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        alive INTEGER NOT NULL DEFAULT 1,
        died_at TEXT,
        killed_by INTEGER,
        replaced_by INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX npcs_place ON npcs(place_id);
      CREATE TABLE npc_relations (
        npc_id INTEGER NOT NULL REFERENCES npcs(id),
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        disposition INTEGER NOT NULL DEFAULT 0 CHECK (disposition BETWEEN -3 AND 3),
        notes TEXT NOT NULL DEFAULT '[]',
        last_met TEXT,
        reward_at TEXT,
        PRIMARY KEY (npc_id, adventurer_id)
      );
      CREATE TABLE wanted (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        place_id TEXT NOT NULL REFERENCES places(id),
        bounty INTEGER NOT NULL,
        since TEXT NOT NULL,
        clears_at TEXT NOT NULL,
        cleared_at TEXT,
        cleared_how TEXT
      );
      CREATE INDEX wanted_adv ON wanted(adventurer_id);
      CREATE TABLE discounts (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        place_id TEXT NOT NULL REFERENCES places(id),
        service TEXT NOT NULL CHECK (service IN ('shop', 'healer', 'forge')),
        npc_id INTEGER NOT NULL REFERENCES npcs(id),
        pct INTEGER NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (adventurer_id, place_id, service)
      );
      CREATE TABLE region_lore (
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        history TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'named')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (rx, ry)
      );
      CREATE TABLE leads (
        id INTEGER PRIMARY KEY,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        place_id TEXT NOT NULL REFERENCES places(id),
        text TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('template', 'dm')),
        created_at TEXT NOT NULL,
        retired_at TEXT
      );
      CREATE INDEX leads_region ON leads(rx, ry);
      CREATE TABLE leads_heard (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        lead_id INTEGER NOT NULL REFERENCES leads(id),
        heard_at TEXT NOT NULL,
        from_npc INTEGER,
        PRIMARY KEY (adventurer_id, lead_id)
      );
      CREATE TABLE adventurer_visits (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        kind TEXT NOT NULL CHECK (kind IN ('place', 'region')),
        target TEXT NOT NULL,
        first_at TEXT NOT NULL,
        last_at TEXT NOT NULL,
        PRIMARY KEY (adventurer_id, kind, target)
      );
      CREATE TABLE job_text (
        job_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      ALTER TABLE items ADD COLUMN lore TEXT;
    `,
  },
  {
    // Phase 3b: a living world. Places get the smaller kinds (sites); the AI
    // queue gets news rewording; chunks and regions note whether their 3b sites
    // are in; new tables for site finds, world events (news), monster bands,
    // raids, per-region band bookkeeping and reworded news.
    version: 5,
    rebuild: { checkTables: ['npcs', 'wanted', 'discounts', 'leads', 'dungeons'] },
    sql: `
      CREATE TABLE places_new (
        id TEXT PRIMARY KEY,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('settlement', 'dungeon', 'ruin', 'landmark',
          'hamlet', 'farmstead', 'mill', 'camp', 'shrine', 'watchtower', 'cave', 'wreck', 'gallows', 'stones')),
        name TEXT NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('template', 'dm')),
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        is_start INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        discovered_at TEXT,
        discovered_by INTEGER REFERENCES adventurers(id),
        shrine INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO places_new (id, rx, ry, kind, name, named_by, x, y, is_start, created_at, discovered_at, discovered_by, shrine)
        SELECT id, rx, ry, kind, name, named_by, x, y, is_start, created_at, discovered_at, discovered_by, shrine FROM places;
      DROP TABLE places;
      ALTER TABLE places_new RENAME TO places;
      CREATE INDEX places_region ON places(rx, ry);

      CREATE TABLE ai_queue_new (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('region', 'item', 'job', 'news')),
        target TEXT NOT NULL,
        payload TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (kind, target)
      );
      INSERT INTO ai_queue_new SELECT id, kind, target, payload, status, attempts, next_at, created_at FROM ai_queue;
      DROP TABLE ai_queue;
      ALTER TABLE ai_queue_new RENAME TO ai_queue;
      CREATE INDEX ai_queue_status ON ai_queue(status, next_at);

      -- 1 once a chunk holds its 3b sites (new chunks are born with them; old ones are patched at boot).
      ALTER TABLE chunks ADD COLUMN sites INTEGER NOT NULL DEFAULT 0;
      -- 1 once a region's 3b sites are in the places table.
      ALTER TABLE regions ADD COLUMN sites INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE site_finds (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        place_id TEXT NOT NULL REFERENCES places(id),
        found_at TEXT NOT NULL,
        what TEXT NOT NULL,
        PRIMARY KEY (adventurer_id, place_id)
      );
      CREATE TABLE world_events (
        id INTEGER PRIMARY KEY,
        ts TEXT NOT NULL,
        kind TEXT NOT NULL,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        place_id TEXT,
        text TEXT NOT NULL,
        data TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX world_events_region ON world_events(rx, ry, ts);
      CREATE TABLE bands (
        id INTEGER PRIMARY KEY,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        name TEXT NOT NULL,
        species TEXT NOT NULL,
        foes TEXT NOT NULL,
        danger INTEGER NOT NULL,
        ox INTEGER NOT NULL,
        oy INTEGER NOT NULL,
        origin_place TEXT REFERENCES places(id),
        target_place TEXT NOT NULL REFERENCES places(id),
        formed_at TEXT NOT NULL,
        arrive_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'roaming' CHECK (status IN ('roaming', 'raided', 'killed')),
        resolved_at TEXT,
        killed_by INTEGER
      );
      CREATE INDEX bands_status ON bands(status);
      CREATE TABLE raids (
        id INTEGER PRIMARY KEY,
        place_id TEXT NOT NULL REFERENCES places(id),
        band_id INTEGER REFERENCES bands(id),
        at TEXT NOT NULL,
        recovers_at TEXT NOT NULL,
        dead INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX raids_place ON raids(place_id);
      CREATE TABLE region_life (
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        band_day INTEGER NOT NULL,
        PRIMARY KEY (rx, ry)
      );
      CREATE TABLE news_text (
        place_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        lines TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (place_id, day)
      );
    `,
  },
  {
    // Phase 4a: arcs and factions. Additive only: no existing table is rebuilt.
    // The chronicle is 3b's world_events with a weight and tags (one store of
    // facts, not a second log); factions with holdings, relations and each
    // adventurer's standing; arcs with their beats and members.
    version: 6,
    sql: `
      ALTER TABLE world_events ADD COLUMN weight INTEGER NOT NULL DEFAULT 1;
      UPDATE world_events SET weight = 3 WHERE kind IN ('death', 'raid', 'boss', 'band_killed', 'npc_death');
      UPDATE world_events SET weight = 2 WHERE kind IN ('found', 'band');
      CREATE INDEX world_events_ts ON world_events(ts);
      CREATE TABLE event_tags (
        event_id INTEGER NOT NULL REFERENCES world_events(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('adv', 'place', 'npc', 'faction', 'arc')),
        ref TEXT NOT NULL,
        PRIMARY KEY (event_id, kind, ref)
      );
      CREATE INDEX event_tags_ref ON event_tags(kind, ref, event_id);
      -- Facts written before 4a are tagged with the place they name.
      INSERT OR IGNORE INTO event_tags (event_id, kind, ref) SELECT id, 'place', place_id FROM world_events WHERE place_id IS NOT NULL;

      CREATE TABLE factions (
        id TEXT PRIMARY KEY,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        slot INTEGER NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        named_by TEXT NOT NULL CHECK (named_by IN ('template', 'dm')),
        seat TEXT REFERENCES places(id),
        aims TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE INDEX factions_region ON factions(rx, ry);
      -- 1 row per region whose factions are made (a region may have none to make).
      CREATE TABLE region_factions (
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        made_at TEXT NOT NULL,
        PRIMARY KEY (rx, ry)
      );
      CREATE TABLE faction_holdings (
        place_id TEXT PRIMARY KEY REFERENCES places(id),
        faction_id TEXT NOT NULL REFERENCES factions(id),
        since TEXT NOT NULL
      );
      CREATE INDEX faction_holdings_faction ON faction_holdings(faction_id);
      CREATE TABLE faction_relations (
        a TEXT NOT NULL REFERENCES factions(id),
        b TEXT NOT NULL REFERENCES factions(id),
        stance TEXT NOT NULL CHECK (stance IN ('war', 'rival', 'neutral', 'ally')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (a, b),
        CHECK (a < b)
      );
      CREATE TABLE standing (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        faction_id TEXT NOT NULL REFERENCES factions(id),
        value INTEGER NOT NULL DEFAULT 0 CHECK (value BETWEEN -3 AND 3),
        met_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (adventurer_id, faction_id)
      );
      -- Every change, for the daily caps (gains per faction per day; one talk nudge a day).
      CREATE TABLE standing_log (
        id INTEGER PRIMARY KEY,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        faction_id TEXT NOT NULL REFERENCES factions(id),
        delta INTEGER NOT NULL,
        source TEXT NOT NULL,
        day TEXT NOT NULL,
        ts TEXT NOT NULL
      );
      CREATE INDEX standing_log_day ON standing_log(adventurer_id, faction_id, day);

      CREATE TABLE arcs (
        -- AUTOINCREMENT: an arc id is never reused, so a stale request never lands on another arc.
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        player_id INTEGER NOT NULL REFERENCES players(id),
        status TEXT NOT NULL CHECK (status IN ('offered', 'active', 'done', 'failed', 'abandoned', 'expired', 'declined')),
        origin TEXT NOT NULL CHECK (origin IN ('lead', 'deed')),
        origin_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        danger INTEGER NOT NULL,
        goal TEXT NOT NULL,
        pitch TEXT NOT NULL,
        factions TEXT NOT NULL DEFAULT '[]',
        patron TEXT,
        deadline_at TEXT,
        offer_expires_at TEXT,
        beat_index INTEGER NOT NULL DEFAULT 0,
        success TEXT NOT NULL DEFAULT '[]',
        failure TEXT NOT NULL DEFAULT '[]',
        -- 'template', 'pending' (an AI plan is on its way) or the model that planned it.
        planner TEXT NOT NULL DEFAULT 'template',
        relic_item INTEGER,
        -- The place the arc is about (from the seed), for engine-written facts that never quote AI text.
        anchor TEXT,
        -- When an AI plan was started (before the call): the per-player daily plan cap counts these, whatever became of the arc.
        plan_started_at TEXT,
        outcome TEXT,
        created_at TEXT NOT NULL,
        accepted_at TEXT,
        resolved_at TEXT
      );
      -- The same thing is never offered twice to one player (any of their adventurers).
      CREATE UNIQUE INDEX arcs_once ON arcs(player_id, origin_key);
      CREATE INDEX arcs_status ON arcs(status);
      -- The lazy clock looks only at arcs that are due (review fix 10).
      CREATE INDEX arcs_deadline ON arcs(status, deadline_at);
      CREATE INDEX arcs_expiry ON arcs(status, offer_expires_at);
      CREATE INDEX arcs_player_plan ON arcs(player_id, plan_started_at);
      CREATE INDEX arcs_adv_created ON arcs(adventurer_id, origin, created_at);
      CREATE TABLE arc_beats (
        arc_id INTEGER NOT NULL REFERENCES arcs(id),
        idx INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('reach', 'talk', 'defeat', 'find', 'deliver', 'choice', 'hold')),
        spec TEXT NOT NULL,
        text TEXT NOT NULL,
        clue TEXT NOT NULL,
        done_at TEXT,
        choice TEXT,
        reached INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (arc_id, idx)
      );
      CREATE TABLE arc_members (
        arc_id INTEGER NOT NULL REFERENCES arcs(id),
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        player_id INTEGER NOT NULL REFERENCES players(id),
        status TEXT NOT NULL CHECK (status IN ('invited', 'joined', 'left', 'declined')),
        invited_at TEXT NOT NULL,
        joined_at TEXT,
        left_at TEXT,
        rewarded_at TEXT,
        PRIMARY KEY (arc_id, adventurer_id)
      );
      CREATE INDEX arc_members_adv ON arc_members(adventurer_id, status);
      -- One adventurer per player in an arc at a time (no paying one player twice).
      CREATE UNIQUE INDEX arc_members_player ON arc_members(arc_id, player_id) WHERE status IN ('invited', 'joined');
    `,
  },
  {
    // Phase 4b: the world turns. Additive only: no existing table is rebuilt.
    // The nightly tick's runs, their regions, lines and snapshots (before and
    // after images of every row a tick changed); the living world's pause;
    // each region's roads and prices; which tick applied an abandoned arc's
    // outcome; "while you were away" recaps; and an index for active regions
    // (where adventurers walked in the last 7 days).
    version: 7,
    sql: `
      CREATE TABLE world_ticks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'admin')),
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
        started_at TEXT NOT NULL,
        finished_at TEXT,
        -- The story half's state when it ran: on, paused_cap, paused_band or no_ai.
        story TEXT NOT NULL DEFAULT 'on',
        cost_usd REAL NOT NULL DEFAULT 0,
        error TEXT,
        -- 1 once its snapshots are pruned (rollback is no longer possible).
        pruned INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX world_ticks_started ON world_ticks(started_at);
      CREATE TABLE tick_regions (
        tick_id INTEGER NOT NULL REFERENCES world_ticks(id),
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        rules_changes INTEGER NOT NULL DEFAULT 0,
        story_moves INTEGER NOT NULL DEFAULT 0,
        rolled_back_at TEXT,
        PRIMARY KEY (tick_id, rx, ry)
      );
      CREATE TABLE tick_changes (
        id INTEGER PRIMARY KEY,
        tick_id INTEGER NOT NULL REFERENCES world_ticks(id),
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        kind TEXT NOT NULL,
        line TEXT NOT NULL,
        story INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX tick_changes_tick ON tick_changes(tick_id, id);
      CREATE TABLE tick_rows (
        id INTEGER PRIMARY KEY,
        tick_id INTEGER NOT NULL REFERENCES world_ticks(id),
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        tbl TEXT NOT NULL,
        row_key TEXT NOT NULL,
        before TEXT,
        after TEXT,
        -- Set when the change cannot be undone (rollback refuses and says why).
        note TEXT,
        -- Set when play changed the row between two steps of the same tick (rollback refuses it as play).
        played_at TEXT,
        UNIQUE (tick_id, tbl, row_key)
      );
      CREATE INDEX tick_rows_region ON tick_rows(tick_id, rx, ry);
      CREATE INDEX tick_rows_key ON tick_rows(tbl, row_key, tick_id);
      CREATE TABLE living_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        paused_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE region_world (
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        roads INTEGER NOT NULL DEFAULT 0 CHECK (roads BETWEEN -1 AND 2),
        prices INTEGER NOT NULL DEFAULT 0 CHECK (prices BETWEEN -10 AND 10),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (rx, ry)
      );
      ALTER TABLE arcs ADD COLUMN world_tick INTEGER;
      CREATE TABLE recaps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        since TEXT NOT NULL,
        created_at TEXT NOT NULL,
        lines TEXT NOT NULL,
        narration TEXT,
        source TEXT NOT NULL CHECK (source IN ('template', 'pending', 'dm')),
        dismissed_at TEXT
      );
      CREATE INDEX recaps_adv ON recaps(adventurer_id, dismissed_at);
      CREATE INDEX adventurer_trail_at ON adventurer_trail(at);
    `,
  },
  {
    // Play tickets: NEURO opens Quest in a frame with the player already
    // signed in. Additive only: one new table. A ticket is single use and
    // lives 60 seconds; only its SHA-256 hash is stored, and a used or
    // expired ticket is deleted (see play-tickets.ts).
    version: 8,
    sql: `
      CREATE TABLE play_tickets (
        id INTEGER PRIMARY KEY,
        token_hash TEXT UNIQUE NOT NULL,
        player_id INTEGER NOT NULL REFERENCES players(id),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX play_tickets_expires ON play_tickets(expires_at);
    `,
  },
  {
    // Phase 5a: "what now". Additive only: new nullable or defaulted columns,
    // no table rebuilt, so it is safe on the live DB. An offer the player put
    // off with Not now is PARKED (still offered, not declined); it is
    // reminded about once when under a day is left; the DM may bring a
    // waiting offer up a bounded number of times (dm_left). A story line can
    // be a card (an offer, an offer asked again at its target, a reminder, a
    // stopped walk) tied to an arc.
    version: 9,
    sql: `
      ALTER TABLE arcs ADD COLUMN parked_at TEXT;
      ALTER TABLE arcs ADD COLUMN reminded_at TEXT;
      ALTER TABLE arcs ADD COLUMN dm_left INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE story_lines ADD COLUMN card TEXT;
      ALTER TABLE story_lines ADD COLUMN arc_id INTEGER;
    `,
  },
  {
    // Phase 5b: world truth and per-adventurer belief. Additive only: new
    // tables, one nullable column, no table rebuilt; leads_heard and
    // npc_relations.notes stay where they are, unused from now on.
    //
    // facts: WORLD TRUTH, append-only (the triggers refuse any edit of what a
    // fact says or what it is about, and any delete). A fact is current when
    // no other fact supersedes it; superseding is a world change with a
    // reason. subject_kind already allows 'thread' and 'item' for 5c; the
    // engine accepts only npc, place, faction and arc in 5b. stage and
    // mystery_id are reserved for 5c's gating.
    //
    // knowledge: what ONE adventurer believes, with how sure they are and
    // where it came from. It holds a world fact as worded (fact_id), a heard
    // lead (lead_id, its text read from leads) or their own wording (text).
    // There is no truth column on it, ever: a belief's relation to the world
    // is only an explicit link (rel_fact_id or rel_field).
    //
    // The data: every heard lead becomes a rumour; every NPC note becomes a
    // memory fact, in its list order, timed at the relation's last_met
    // (approximate). source_npc_id has no foreign key, like from_npc before
    // it: an old one may name a road-folk row that was pruned.
    version: 10,
    sql: `
      CREATE TABLE facts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('canon', 'memory')),
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('npc', 'place', 'faction', 'arc', 'thread', 'item')),
        subject_ref TEXT NOT NULL,
        about_adv INTEGER REFERENCES adventurers(id),
        text TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('dm', 'engine', 'migration')),
        created_at TEXT NOT NULL,
        approx_time INTEGER NOT NULL DEFAULT 0 CHECK (approx_time IN (0, 1)),
        adv_id INTEGER REFERENCES adventurers(id),
        supersedes INTEGER REFERENCES facts(id),
        reason TEXT,
        hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
        stage INTEGER,
        mystery_id INTEGER,
        CHECK (supersedes IS NULL OR (reason IS NOT NULL AND length(trim(reason)) > 0))
      );
      CREATE INDEX facts_subject ON facts(subject_kind, subject_ref, id);
      CREATE INDEX facts_about ON facts(about_adv, subject_ref) WHERE about_adv IS NOT NULL;
      -- One fact supersedes another at most once: the history is a line, never a fork.
      CREATE UNIQUE INDEX facts_supersedes ON facts(supersedes) WHERE supersedes IS NOT NULL;
      CREATE TRIGGER facts_no_edit BEFORE UPDATE OF kind, subject_kind, subject_ref, about_adv, text, supersedes, reason, created_at ON facts
        BEGIN SELECT RAISE(ABORT, 'facts are append-only'); END;
      CREATE TRIGGER facts_no_delete BEFORE DELETE ON facts
        BEGIN SELECT RAISE(ABORT, 'facts are append-only'); END;

      CREATE TABLE knowledge (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        status TEXT NOT NULL CHECK (status IN ('known', 'suspected', 'rumour', 'claim', 'contradicted')),
        fact_id INTEGER REFERENCES facts(id),
        lead_id INTEGER REFERENCES leads(id),
        text TEXT,
        relation TEXT CHECK (relation IN ('affirms', 'contradicts')),
        rel_fact_id INTEGER REFERENCES facts(id),
        rel_field TEXT,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('seen', 'npc', 'adventurer', 'heard', 'hunch', 'migration')),
        source_npc_id INTEGER,
        source_adv_id INTEGER REFERENCES adventurers(id),
        place_id TEXT REFERENCES places(id),
        learned_at TEXT NOT NULL,
        changed_at TEXT,
        approx_time INTEGER NOT NULL DEFAULT 0 CHECK (approx_time IN (0, 1)),
        prior_status TEXT CHECK (prior_status IN ('known', 'suspected', 'rumour', 'claim')),
        contradicted_by_text TEXT,
        contradicted_at TEXT,
        CHECK ((fact_id IS NOT NULL) + (lead_id IS NOT NULL) + (text IS NOT NULL) = 1),
        CHECK ((relation IS NULL AND rel_fact_id IS NULL AND rel_field IS NULL) OR (relation IS NOT NULL AND (rel_fact_id IS NOT NULL) + (rel_field IS NOT NULL) = 1))
      );
      CREATE INDEX knowledge_adv ON knowledge(adventurer_id, id);
      CREATE UNIQUE INDEX knowledge_lead ON knowledge(adventurer_id, lead_id) WHERE lead_id IS NOT NULL;
      CREATE INDEX knowledge_lead_heard ON knowledge(lead_id) WHERE lead_id IS NOT NULL;

      ALTER TABLE adventurers ADD COLUMN knowledge_seen_at TEXT;

      -- Refs and counts only: no prose (the admin never reads the story).
      CREATE TABLE canon_refusals (
        id INTEGER PRIMARY KEY,
        ts TEXT NOT NULL,
        adventurer_id INTEGER REFERENCES adventurers(id),
        tool TEXT NOT NULL,
        subject_kind TEXT,
        subject_ref TEXT,
        field TEXT,
        conflict_fact_id INTEGER REFERENCES facts(id)
      );
      CREATE INDEX canon_refusals_ts ON canon_refusals(ts);

      INSERT INTO knowledge (adventurer_id, status, lead_id, source_kind, source_npc_id, learned_at, approx_time)
        SELECT adventurer_id, 'rumour', lead_id, CASE WHEN from_npc IS NOT NULL THEN 'npc' ELSE 'heard' END, from_npc, heard_at, 0
        FROM leads_heard ORDER BY heard_at, adventurer_id, lead_id;

      INSERT INTO facts (kind, subject_kind, subject_ref, about_adv, text, source, created_at, approx_time, adv_id, hidden)
        SELECT 'memory', 'npc', CAST(r.npc_id AS TEXT), r.adventurer_id, j.value, 'migration',
          COALESCE(r.last_met, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), 1, NULL, 0
        FROM npc_relations r, json_each(CASE WHEN json_valid(r.notes) THEN r.notes ELSE '[]' END) j
        WHERE j.type = 'text' AND length(trim(j.value)) > 0
        ORDER BY r.npc_id, r.adventurer_id, j.key;
    `,
  },
  {
    // Phase 5c: mysteries, the minimal world clock and Open questions. Additive
    // only: new tables and nullable columns, nothing rebuilt or dropped. A
    // mystery's prose lives in facts (hidden, with mystery_id and stage); the
    // seed column holds its engine-normalised shape (ids, stages, routes,
    // escalation, the resolving condition).
    version: 11,
    sql: `
      -- The world clock's two epochs: the real moment (ISO) the game clock read clock_game_ms (ms from day 1, 00:00).
      ALTER TABLE world ADD COLUMN clock_epoch_at TEXT;
      ALTER TABLE world ADD COLUMN clock_game_ms INTEGER;
      UPDATE world SET clock_epoch_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), clock_game_ms = 28800000 WHERE clock_epoch_at IS NULL;

      CREATE TABLE mysteries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        place_id TEXT NOT NULL REFERENCES places(id),
        -- NULL: regional. Reserved for 5e personal mysteries.
        owner_adv INTEGER REFERENCES adventurers(id),
        status TEXT NOT NULL CHECK (status IN ('active', 'resolved')),
        seeded_at TEXT NOT NULL,
        model TEXT,
        first_contact_at TEXT,
        resolved_at TEXT,
        resolved_by INTEGER REFERENCES adventurers(id),
        seed TEXT NOT NULL CHECK (json_valid(seed)),
        CHECK (status = 'active' OR resolved_at IS NOT NULL)
      );
      -- One primary (regional) mystery active per region at a time.
      CREATE UNIQUE INDEX mysteries_primary ON mysteries(rx, ry) WHERE status = 'active' AND owner_adv IS NULL;

      -- Reason codes only, never seed prose.
      CREATE TABLE mystery_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rx INTEGER NOT NULL,
        ry INTEGER NOT NULL,
        at TEXT NOT NULL,
        attempt INTEGER NOT NULL CHECK (attempt IN (1, 2)),
        ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
        why TEXT,
        cost_usd REAL NOT NULL DEFAULT 0
      );
      CREATE INDEX mystery_attempts_region ON mystery_attempts(rx, ry, at);

      CREATE TABLE mystery_threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mystery_id INTEGER NOT NULL REFERENCES mysteries(id),
        idx INTEGER NOT NULL,
        question TEXT NOT NULL CHECK (length(trim(question)) > 0),
        -- The stage whose reaching opens it.
        opens_at INTEGER NOT NULL,
        answer_fact_id INTEGER REFERENCES facts(id),
        npc_ids TEXT NOT NULL DEFAULT '[]',
        place_ids TEXT NOT NULL DEFAULT '[]',
        UNIQUE (mystery_id, idx)
      );

      CREATE TABLE mystery_progress (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        mystery_id INTEGER NOT NULL REFERENCES mysteries(id),
        stage INTEGER NOT NULL DEFAULT 0,
        stage_at TEXT,
        first_contact_at TEXT,
        -- Check conditions this adventurer has met (route keys), for routes that need a check passed.
        met TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (adventurer_id, mystery_id)
      );

      CREATE TABLE adventurer_threads (
        adventurer_id INTEGER NOT NULL REFERENCES adventurers(id),
        thread_id INTEGER NOT NULL REFERENCES mystery_threads(id),
        opened_at TEXT NOT NULL,
        origin_place_id TEXT REFERENCES places(id),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered')),
        answered_at TEXT,
        PRIMARY KEY (adventurer_id, thread_id),
        CHECK (status = 'open' OR answered_at IS NOT NULL)
      );

      -- Escalation steps, applied or skipped for good (skipped: 'unless' or 'protected').
      CREATE TABLE mystery_harms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mystery_id INTEGER NOT NULL REFERENCES mysteries(id),
        step_idx INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('npc_missing', 'ward_fails', 'place_shuts', 'danger_near')),
        target_ref TEXT,
        applied_at TEXT,
        skipped TEXT CHECK (skipped IN ('unless', 'protected')),
        undone_at TEXT,
        UNIQUE (mystery_id, step_idx),
        CHECK ((applied_at IS NOT NULL) + (skipped IS NOT NULL) = 1)
      );

      ALTER TABLE knowledge ADD COLUMN thread_id INTEGER REFERENCES mystery_threads(id);
      ALTER TABLE knowledge ADD COLUMN via TEXT CHECK (via IS NULL OR via = 'glimpse');
      CREATE INDEX knowledge_thread ON knowledge(adventurer_id, thread_id) WHERE thread_id IS NOT NULL;

      ALTER TABLE npcs ADD COLUMN missing_since TEXT;
      ALTER TABLE npcs ADD COLUMN missing_mystery INTEGER REFERENCES mysteries(id);
      -- People a mystery's seed added (named_by stays 'dm': its CHECK cannot gain a value without a rebuild).
      ALTER TABLE npcs ADD COLUMN mystery_id INTEGER REFERENCES mysteries(id);
    `,
  },
];

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

/** Runs fn inside BEGIN IMMEDIATE ... COMMIT, rolling back on any throw. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null } | undefined;
  return row?.v ?? 0;
}

/** Applies every migration above the current schema_version, each in its own transaction. */
export function migrate(db: DatabaseSync, clock: Clock, migrations: Migration[] = MIGRATIONS): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const current = schemaVersion(db);
  const pending = [...migrations].filter((m) => m.version > current).sort((a, b) => a.version - b.version);
  for (const m of pending) {
    // PRAGMA foreign_keys is a no-op inside a transaction: switch it off first.
    if (m.rebuild) db.exec('PRAGMA foreign_keys = OFF');
    try {
      tx(db, () => {
        db.exec(m.sql);
        for (const t of m.rebuild?.checkTables ?? []) {
          const bad = db.prepare(`PRAGMA foreign_key_check(${t})`).all();
          if (bad.length) throw new Error(`migration ${m.version}: ${bad.length} rows of ${t} lost their parent`);
        }
        db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(m.version, clock().toISOString());
      });
    } finally {
      if (m.rebuild) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return schemaVersion(db);
}
