// Every tunable number in the rules, in one place. Change balance here, then
// run the balance simulation (src/rules/balance.test.ts) and record what it
// measured next to the constant you changed.

// ---------------------------------------------------------------------------
// Characters.

export const POINT_BUY_TOTAL = 6;
export const START_STAT_MAX = 3;
export const STAT_MAX = 6;
export const SKILL_PICKS = 2;
export const TRAINED_BONUS = 2;
export const PROFICIENT_BONUS = 2;
export const BASE_SPEED = 6;
export const BASE_GUARD = 10;
/** HP = HP_BASE + HP_PER_MIGHT x Might at level 1, then HP_PER_LEVEL + Might per level. */
export const HP_BASE = 10;
export const HP_PER_MIGHT = 2;
export const HP_PER_LEVEL = 5;
export const MAX_LEVEL = 10;
/** Levels that also give a stat point. */
export const STAT_POINT_LEVELS: readonly number[] = [3, 6, 9];

export const DIFFICULTY = { easy: 8, normal: 12, hard: 16, heroic: 20 } as const;

/**
 * Total XP needed to reach each level (index = level). The spec's target is
 * roughly one level per 3 to 5 sessions of 10 to 60 minutes early on, slower
 * later. A session meets about 4 to 6 fights (ENCOUNTER_* below) worth about
 * 25 to 40 XP each in the starting band, so level 2 lands in session 2 to 4.
 * That is an estimate from the constants, not yet measured in real play.
 */
export const XP_FOR_LEVEL: readonly number[] = [0, 0, 400, 1000, 1900, 3200, 5000, 7500, 11000, 16000, 23000];

/** First to discover a place earns this, plus DISCOVERY_XP_PER_DANGER x region danger. */
export const DISCOVERY_XP: Record<string, number> = { settlement: 25, dungeon: 40, ruin: 30, landmark: 20 };
export const DISCOVERY_XP_PER_DANGER = 5;
/** Trained in Lore: discoveries are worth this much more. */
export const LORE_DISCOVERY_MULT = 1.5;

// ---------------------------------------------------------------------------
// Fights.

/** Tiles from the fight's centre that make up its battle map. */
export const FIGHT_RADIUS = 14;
/** A created adventurer this close (Chebyshev) to the start of a fight is in it, and can join it later. */
export const JOIN_RANGE = 10;
/** Cover from trees and walls. */
export const COVER_GUARD = 2;
export const BRACE_GUARD = 2;
export const WARD_GUARD = 2;
/** Movement cost per terrain class. Diagonal steps cost the same as straight ones. */
export const MOVE_COST_DIFFICULT = 2;
export const MOVE_COST_WATER = 3;
/** Healing potions by rarity: dice + flat. Usable in a fight (takes your action) or out of one. */
export const POTION_TIERS = {
  common: { name: 'Healing potion', n: 2, d: 4, flat: 2 },
  uncommon: { name: 'Greater healing potion', n: 4, d: 4, flat: 4 },
  rare: { name: 'Superior healing potion', n: 6, d: 4, flat: 6 },
  legendary: { name: 'Supreme healing potion', n: 10, d: 4, flat: 10 },
} as const;
/** After the last foe falls, standing allies get this many rounds to stabilise anyone still down. */
export const AFTERMATH_ROUNDS = 2;
/** A fleeing monster that ends its turn this far from every standing adventurer is gone. */
export const MONSTER_ESCAPE_DISTANCE = 10;
/** Pause between automated steps (monster turns, defend turns), so players can watch them. */
export const AUTO_STEP_MS = 700;
/** A player with no live connection for this long has left: their adventurer defends. */
export const LEFT_AFTER_MS = 30_000;
/** Round log kept in the fight state. */
export const LOG_KEEP = 80;
/**
 * Monster HP grows by this fraction for each danger point above the bottom of its band.
 * Measured by the balance simulation (balance.test.ts, 6 Dec 2026, 2,000 seeded
 * solo level 1 fights per calling, monsters as in monsters.ts, starting gear
 * as in talents.ts; the Warrior's starting buckler was dropped because it
 * measured 94.5%), win rate at danger 1 / danger 3:
 * Warrior 92.3 / 31.3, Ranger 90.8 / 37.2, Rogue 83.4 / 26.7,
 * Mystic 82.8 / 19.3, Arcanist 80.5 / 22.7, Paladin 82.3 / 18.6 per cent.
 */
export const MONSTER_HP_PER_DANGER = 0.12;

// ---------------------------------------------------------------------------
// Encounters while travelling (overworld).

/**
 * Phase 3b: this roll is no longer made while walking (roamers you can see replace it, life.ts);
 * encounterChance stays for scripts/measure-world.ts, which measures it as the "before".
 * Chance of an encounter per tile walked: ENCOUNTER_BASE + ENCOUNTER_PER_DANGER x danger,
 * times the terrain multiplier. At danger 1 on grass that is one fight per
 * roughly 330 tiles after the grace (about 90 seconds of walking).
 */
export const ENCOUNTER_BASE = 0.0022;
export const ENCOUNTER_PER_DANGER = 0.0008;
/** No encounter in the first this-many tiles after a fight, a rest or a settlement (3b: hostile roamers leave you alone that long). */
export const ENCOUNTER_GRACE_STEPS = 30;
/** Trained in Survival: fewer encounters (the old roll; 3b: Survival takes a tile off roamers' sight instead, life.ts sneakBonus). */
export const SURVIVAL_ENCOUNTER_MULT = 0.75;
/** Monsters appear between these distances (tiles) from the adventurer. */
export const SPAWN_MIN = 5;
export const SPAWN_MAX = 7;
/** Dungeon monster groups notice an adventurer this close, with line of sight. */
export const GROUP_SIGHT = 5;
/** Cleared dungeon groups come back after this long (bosses after DUNGEON_BOSS_RESTOCK_MS). */
export const DUNGEON_RESTOCK_MS = 24 * 3600_000;
export const DUNGEON_BOSS_RESTOCK_MS = 72 * 3600_000;
/** Dungeons are this much more dangerous than the region around them. */
export const DUNGEON_DANGER_BONUS = 1;

// ---------------------------------------------------------------------------
// Rest and settlements.

/**
 * Rest heals over real time in proportion to missing HP: REST_MS_PER_HP per
 * missing hit point, never longer than REST_MAX_MS (so a level 10 adventurer
 * at 5 HP is not stuck for minutes; the rate rises instead).
 */
export const REST_MS_PER_HP = 2500;
export const REST_MAX_MS = 90_000;
/** Meditating (anyone) or praying (Mystics) on a passed Spirit check speeds a rest up by these factors. */
export const MEDITATE_MULT = 1.5;
export const PRAY_MULT = 2;
/** A Paladin's prayer: stronger than meditating, weaker than a Mystic's. */
export const PALADIN_PRAY_MULT = 1.75;
/** Lay on Hands pool: this many HP per level, refilled by a full rest or the healer. */
export const LAY_ON_HANDS_PER_LEVEL = 5;
/** The Spirit check for meditating or praying. */
export const REST_CHECK_DC = 12;
/**
 * Chance a rest outside a settlement is interrupted, per full minute of rest
 * (scaled by the rest's length): (REST_INTERRUPT_BASE + REST_INTERRUPT_PER_DANGER x danger) per minute.
 */
export const REST_INTERRUPT_BASE = 0.12;
export const REST_INTERRUPT_PER_DANGER = 0.04;
/** The healer heals you fully and safely, at once, for this fee. */
export const HEALER_HEAL_PRICE = 5;
/** Removing one scar. Steep on purpose: several sessions of gold. */
export const SCAR_REMOVAL_PRICE = 250;
/** Shops buy loot at this fraction of its value. */
export const SELL_FRACTION = 0.4;
/** Trained in Persuade: buy this much cheaper and sell this much dearer. */
export const PERSUADE_DISCOUNT = 0.1;
export const START_GOLD = 15;
export const POTION_PRICE = 20;
export const KIT_PRICE = 15;
/** The courier's fee: COURIER_FEE_RATE of the value sent (items' value plus gold), never less than COURIER_FEE_MIN. */
export const COURIER_FEE_MIN = 2;
export const COURIER_FEE_RATE = 0.05;
/** Most items in one trade offer or one parcel. */
export const TRADE_MAX_ITEMS = 20;
// ---------------------------------------------------------------------------
// Crafting (salvage and the forge).

/** Base materials from salvaging, by the item's rarity (per material the base breaks into). */
export const SALVAGE_MATERIAL = { common: 1, uncommon: 2, rare: 3, legendary: 5 } as const;
/** Essence of the item's own rarity from salvaging. */
export const SALVAGE_ESSENCE = { common: 1, uncommon: 1, rare: 2, legendary: 2 } as const;
/** The Craft check: Normal for uncommon, Hard for rare, Heroic for legendary. */
export const CRAFT_DC = { common: 8, uncommon: 12, rare: 16, legendary: 20 } as const;
/** Gold per operation, times the target rarity tier (common 1 .. legendary 4). */
export const CRAFT_GOLD = { combine: 10, upgrade: 20, reforge: 8 } as const;

// ---------------------------------------------------------------------------
// The quest board.

/**
 * Job rewards before scaling. Rewards grow by JOB_DANGER_STEP per danger point
 * above 1, and deliveries by distance. Against the levelling curve: a level 1
 * session meets 4 to 6 fights at 25 to 40 XP each (about 150 to 200 XP); a
 * bounty for 4 goblins adds about 40 XP and the fights for it about 70, so
 * jobs help (roughly a quarter of a level per session) without making the
 * fights themselves pointless. An estimate from the constants, not measured.
 */
export const JOB_XP = { bounty: 40, clear: 150, delivery: 25, gather: 25 } as const;
export const JOB_GOLD = { bounty: 15, clear: 80, delivery: 10, gather: 15 } as const;
export const JOB_PER_TILE = { xp: 0.12, gold: 0.08 } as const;
export const JOB_DANGER_STEP = 0.25;
export const JOB_ITEM_CHANCE = { bounty: 0.25 } as const;
/** Most jobs an adventurer can carry. */
export const MAX_JOBS = 3;
/** A shared Clear finished by someone else pays holders who were not in the fight this fraction. */
export const JOB_FIRST_SHARE = 0.25;

// ---------------------------------------------------------------------------
// Gathering (src/rules/gather.ts): searching the ground outside settlements
// for wood, hides, ore and stones (11 Dec 2026: the DM narrated "five lengths
// of wood" and nothing happened, so gather jobs could only be met by salvage).

/**
 * Materials a passed search brings in, by material, plus GATHER_GREAT_BONUS
 * when the check beats its difficulty by GATHER_GREAT_MARGIN or more. A gather
 * job wants 3 to 6 of one material: with the caps below that is a day's
 * searching in one region for wood, more for hides and ore, and gems stay
 * scarce. Salvage still works as before. An estimate, not measured in play.
 */
export const GATHER_YIELD = { wood: 2, hide: 2, metal: 2, gem: 1 } as const;
export const GATHER_GREAT_MARGIN = 5;
export const GATHER_GREAT_BONUS = 1;
/** Searches (passed or failed) one adventurer may make in one region a day, and in all regions a day: it cannot be farmed. */
export const GATHER_PER_REGION_DAY = 3;
export const GATHER_PER_DAY = 6;
/** A search takes this long: the adventurer stops walking and cannot search again until it has passed. */
export const GATHER_MS = 5000;

/** A shrine counts as visited from this close (tiles). */
export const SHRINE_RANGE = 2;

// ---------------------------------------------------------------------------
// Talk with real effects (phase 3). The DM proposes, these numbers bound it.

/** Most a talked-down price can drop at one NPC's service (percent). */
export const TALK_DISCOUNT_MAX = 20;
/** How long a talked-down price lasts (one in-game day = 24 h real). */
export const TALK_DISCOUNT_MS = 24 * 3_600_000;
/** A small reward from an NPC: gold = TALK_REWARD_BASE + TALK_REWARD_PER_LEVEL x level, at most TALK_REWARD_MAX. */
export const TALK_REWARD_BASE = 5;
export const TALK_REWARD_PER_LEVEL = 3;
export const TALK_REWARD_MAX = 40;
/** One reward per NPC per adventurer in this long. */
export const TALK_REWARD_COOLDOWN_MS = 24 * 3_600_000;
/** Scaring off trouble on the road: no encounters for this many tiles. */
export const TALK_SCARE_TILES = 60;
/** Scaring off a dungeon group: it ignores you this long. */
export const TALK_SCARE_MS = 120_000;
/** A dungeon group this close (tiles) can be scared off or engaged by talk. */
export const TALK_NEAR = 8;

// ---------------------------------------------------------------------------
// NPCs, wanted and bounties (phase 3).

/** Attacking or killing someone in a settlement: wanted there for this long. */
export const WANTED_MS = 7 * 86_400_000;
/** Bounty set by an attack, plus this per kill, plus BOUNTY_PER_LEVEL x level. */
export const BOUNTY_ATTACK = 25;
export const BOUNTY_KILL = 75;
export const BOUNTY_PER_LEVEL = 10;
/** A dead smith, healer, shopkeeper or board-keeper is replaced after this long. */
export const NPC_REPLACE_MS = 3 * 86_400_000;
/** Tiles: adventurers this close (same plane) share a table with the DM. */
export const TABLE_RANGE = 8;

// ---------------------------------------------------------------------------
// Phase 3b: life on the map (src/rules/life.ts). Roamers are simulated only
// within ENTITY_DESPAWN of an adventurer. Measured with scripts/measure-world.ts
// (the same LifeSim the server runs, along the walk bot's routes); the numbers
// are next to each constant and in README "Life on the map".

/** You see roamers this far away (tiles). Rangers see RANGER_VIEW_BONUS further, Notice NOTICE_VIEW_BONUS. */
export const ENTITY_VIEW = 14;
export const RANGER_VIEW_BONUS = 6;
export const NOTICE_VIEW_BONUS = 4;
/** Rangers also see the tracks of hostile roamers this much beyond their view. */
export const RANGER_TRACKS = 10;
/** Most tiles sneaking can take off a roamer's sight. */
export const SNEAK_MAX = 4;
/** Big beasts only come for you this close (before sneaking). */
export const BIG_CLOSE = 3;
/** Guards (undead, cultists, hags) leave their spot for someone at most this far from it. */
export const GUARD_LEASH = 6;
/** Roamers further than this from every adventurer are parked (removed; bands persist). */
export const ENTITY_DESPAWN = 40;
/**
 * Most roamers in the whole world at once (bounded per tick cost). scripts/bench-tick.ts on the laptop
 * (6 Dec 2026, Node 24, ARM64): 10 adventurers walking with 60 roamers about, tick mean 1.05 ms, p95
 * 2.2 ms (chunk generation makes the spikes); the roamers' own share 0.055 ms a tick.
 */
export const ENTITY_MAX = 80;
/** Each active adventurer gets at most one new roamer this often... */
export const ENTITY_SPAWN_EVERY_MS = 2500;
/** ...between these distances (out of plain sight, so they walk in)... */
export const ENTITY_SPAWN_MIN = 15;
export const ENTITY_SPAWN_MAX = 22;
/** ...while fewer than ENTITY_TARGET roamers are within ENTITY_TARGET_RADIUS of them. */
export const ENTITY_TARGET = 4;
export const ENTITY_TARGET_RADIUS = 24;
/** Share of spawns that look for a road to put road folk on. */
export const ROAD_FOLK_SHARE = 0.5;
/**
 * Of wild spawns: this share hostile hunters (by band), WILD_BIG_SHARE big beasts, the rest deer.
 * Measured 6 Dec 2026 (scripts/measure-world.ts, seeds 20261206, 7 and 42, 8 x 2,000 tiles each, the
 * same LifeSim as the server): an ordinary walker who never dodges meets 2.5 to 3.2 hostile contacts
 * per 1,000 tiles (the old invisible roll it replaces: 5.4 to 5.7 expected); a sneaky Rogue 1.5 to 2.2.
 * A roamer is in view in 62 to 69% of samples (every 20 tiles), a hostile one in 31 to 34%, road folk
 * in 9 to 15% (the bot's routes are only 11 to 16% road). At 0.45 hostile it was 4.3 contacts per 1,000.
 */
export const WILD_HOSTILE_SHARE = 0.36;
export const WILD_BIG_SHARE = 0.12;
/** Chance a cave, stone circle, gallows or wreck has a guardian on a given day. */
export const SITE_GUARD_CHANCE = 0.5;
/** First to find a site: this XP plus DISCOVERY_XP_PER_DANGER x danger, like the major places (DISCOVERY_XP). */
export const SITE_DISCOVERY_XP: Record<string, number> = { hamlet: 15, farmstead: 5, mill: 5, camp: 8, shrine: 10, watchtower: 8, cave: 12, wreck: 10, gallows: 8, stones: 12 };

// ---------------------------------------------------------------------------
// Phase 3b: happenings on the road (src/rules/happenings.ts). Each one opens a
// scene (a fast-tier AI call when the budget allows, else a template), so the
// rate is kept low: measured with scripts/measure-world.ts, see README.

/**
 * Chance per tile walked on a road (and off one), after HAPPENING_GRACE tiles since the last happening
 * or town. Measured 6 Dec 2026 (scripts/measure-world.ts, three seeds): 0.3 to 1.0 happenings per 1,000
 * tiles on the walk bot's routes (11 to 16% of them on roads); about 2.5 per 1,000 tiles of road.
 * Each opens a fast-tier scene (Haiku, about 0.1 US cents) or a template.
 */
export const HAPPENING_PER_TILE_ROAD = 0.0025;
export const HAPPENING_PER_TILE_OFFROAD = 0.0008;
export const HAPPENING_GRACE = 80;
/** Rewards: gold = base + per danger x danger + d6-1, at most HAPPENING_GOLD_MAX; XP = base + per danger x danger. */
export const HAPPENING_GOLD_BASE = 4;
export const HAPPENING_GOLD_PER_DANGER = 3;
export const HAPPENING_GOLD_MAX = 45;
export const HAPPENING_XP_BASE = 15;
export const HAPPENING_XP_PER_DANGER = 5;
/** A happening is placed this many tiles ahead on the route (or around you when standing). */
export const HAPPENING_AHEAD = 12;
/** It goes away after this long, or when its adventurer is this far off. */
export const HAPPENING_TTL_MS = 10 * 60_000;
export const HAPPENING_FORGET = 60;

// ---------------------------------------------------------------------------
// Phase 3b: monster bands and raids (src/rules/living.ts), evaluated lazily
// from the clock for regions near an online adventurer. Measured with
// living.test.ts (the band timeline over an anchored clock); rates are
// design choices (Nick: "rebuilds over 1-2 weeks"), noted where they matter.

/** Chance per real day that a band forms in a region (with a hamlet, and none already active there): about one every 4 days. */
export const BAND_FORM_CHANCE = 0.25;
/** A band covers this many tiles a real day towards its target, taking at least MIN and at most MAX days. */
export const BAND_TILES_PER_DAY = 80;
export const BAND_TRAVEL_MIN_DAYS = 1;
export const BAND_TRAVEL_MAX_DAYS = 3;
/** At most this many active bands in one region, and in the whole world. */
export const MAX_BANDS_PER_REGION = 1;
export const MAX_BANDS = 8;
/** On coming back after a while, bands that would have formed while nobody was near are worked out for at most this many past days. */
export const BAND_CATCHUP_DAYS = 14;
/** A raid kills this share of a hamlet's living folk (rounded up, at least one, never all). */
export const RAID_KILL_SHARE = 0.4;
/** A raided hamlet is burnt and its services shut for this long (Nick: 1 to 2 weeks), unless raided again. */
export const RAID_RECOVER_MS = 10 * 86_400_000;
/** Revenge work and the bounty on a band are posted on boards within this many tiles of its target. */
export const BAND_BOARD_RANGE = 220;
/** Revenge bounties stay up this long after a raid. */
export const REVENGE_MS = 7 * 86_400_000;
/** News covers events in the last this-many days. */
export const NEWS_DAYS = 7;

/** Phase 3b site finds (once per adventurer per site): a cave or wreck's cache is base + per danger x danger + up to 4 x danger more gold; gallows and stones give SITE_LORE_XP + 2 x danger XP and a lead. */
export const SITE_CACHE_GOLD_BASE = 4;
export const SITE_CACHE_GOLD_PER_DANGER = 3;
export const SITE_LORE_XP = 10;
/** At most this many news rewordings are queued a day for the whole world (each is one fast-tier call, about 0.1 US cents). */
export const NEWS_REWORD_PER_DAY = 30;
/** Finished AI queue rows are kept this long, then pruned. */
export const QUEUE_KEEP_MS = 7 * 86_400_000;
