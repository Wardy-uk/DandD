# Quest v2

Quest is a small multiplayer fantasy game for Nick, family and friends: one shared world that is generated only as players walk towards its edge, an AI Dungeon Master for story scenes, and tactical fights decided by a pure rules engine. This is a fresh rewrite; v1 is kept at the git tag `v1-final`. The design and build plan are in [docs/quest-v2-spec.md](docs/quest-v2-spec.md).

**Phase 3b ("A living world") is built on the `phase-3b` branch (schema 5) and not yet deployed: see "How the living world works" below.** Before it:

**Phase 2 (fight and grow), live on pi-apps since 6 Dec 2026.** Invite-only accounts and the NEURO admin API (phase 0); a shared, endlessly generated world with live presence and an inked Chart (phase 1); and now characters, fights on the tile map, monsters, loot, levels, death and graves, dungeon interiors, rest, settlements (shop, healer, forge and quest board), trading between players and crafting. Phase 3 (the DM) is built on the `phase-3` branch and not yet deployed: see "How the DM works" below.

## Running it

Needs Node 22.18 or later (production runs 22.22). The server is TypeScript run directly by Node's type stripping: there is no server build step, and the database is Node's built-in `node:sqlite`, so there are no native modules.

```bash
npm install
npm run dev        # API on :3002 (node --watch) + Vite on http://localhost:5173/quest/
npm test           # node --test over src/**/*.test.ts (temp DB per file, no network)
npm run typecheck  # tsc --noEmit
npm run build      # builds the client to dist/client
npm start          # node --env-file=.env src/server/index.ts
npm run bench:world  # chunk generation timing (run it on the Pi too)
node scripts/bench-tick.ts 1 4 10    # server tick cost with N adventurers and the 3b roamers (run it on the Pi too)
node scripts/measure-world.ts [seed] # places, encounters, roamers and happenings per 1,000 tiles walked
```

In production pm2 runs it from `ecosystem.config.cjs` (`pm2 start ecosystem.config.cjs`), which sets `NODE_ENV=production`. Build the client first: the server serves `dist/client`.

## Environment

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3002` | Public port: the client and `/api/*`. |
| `QUEST_ADMIN_PORT` | `3012` | Admin API port (see below). |
| `QUEST_ADMIN_HOST` | all interfaces | Optional. Set it to the tailnet IP to bind the admin API to the tailnet only. |
| `QUEST_DB_PATH` | `./data/quest.db` | The folder is created if missing. |
| `QUEST_PUBLIC_URL` | `http://localhost:5173/quest` in development | Required in production. No trailing slash. Invite links are `QUEST_PUBLIC_URL/invite/<token>`. |
| `QUEST_ADMIN_TOKEN` | none (admin API refuses everything) | Required in production, at least 32 characters. |
| `NODE_ENV` | | `production` turns on the checks above and the `Secure` cookie flag. |
| `ANTHROPIC_API_KEY` | none | Phase 3. With no key the AI is off and every DM line comes from templates (play is unchanged). Read by the SDK only; never logged or echoed. |
| `QUEST_AI_DM_MODEL` | `claude-sonnet-5-5` | Default DM model (conversation, scenes, fight endings). One of `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-opus-5-5`. |
| `QUEST_AI_FAST_MODEL` | `claude-haiku-5-5` | Default fast model (naming, reworded jobs, repeat-arrival and new-region lines). Same choices. |
| `QUEST_AI_DM_EFFORT` / `QUEST_AI_FAST_EFFORT` | `low` | `low`, `medium` or `high`. |
| `QUEST_AI_CAP_GBP` | `30` | Monthly AI cap in pounds (0 < x <= 1000). |
| `QUEST_AI_USD_TO_GBP` | `0.79` (an assumption) | Dollars to pounds for the cap (0 < x <= 5). |

The AI variables are **defaults only**: a value set from the admin API (`PUT /admin/ai/settings`) is stored in the database and wins from then on. An invalid value stops start-up, naming the variable. v1's `QUEST_AI_MODEL` (Opus) and `QUEST_AI_EFFORT`, still in the live `.env`, are deliberately **not read**, so the DM defaults to Sonnet 5.5. `QUEST_AI_FAST_MODEL` keeps its v1 name and value.

Production refuses to start if a required value is missing or weak, and names the variable (never its value). Other keys in the server's `.env` (left over from v1) are ignored.

## How the world works

- **Tiles, chunks, regions.** The world is an unbounded grid of tiles (about 3 m each), stored in chunks of 32 x 32 tiles, grouped into regions of 8 x 8 chunks. Region (0, 0) is centred on tile (0, 0), where the starting settlement's square is.
- **Built only as needed.** A chunk is generated the first time an adventurer comes within 2 chunks of it (a 5 x 5 ring), never before. Reads never generate: asking for a chunk nobody has come near gets 404 `not_generated`.
- **Deterministic.** A chunk is a pure function of (world seed, cx, cy): the same inputs give byte-identical tiles. The seed is chosen at first boot (`world` table) and never regenerated. Terrain comes from noise sampled in world coordinates, so chunks meet without seams.
- **Regions** get a theme (meadow, old forest, marsh, highlands, lakeland), a danger level that rises with distance from the origin, 1 to 2 settlements (a square, lanes and a few buildings), 2 to 4 dungeon or ruin entrances and 2 to 3 landmarks. Names come from word lists (`named_by: 'template'`); phase 3 hands naming to the DM. Roads join the settlements in a region and every region to its four neighbours, with bridges where they meet water.
- **Rivers** follow a separate noise field (an even 2 to 4 tiles wide) and are crossed by a ford wherever they meet the line x or y = 16 inside any chunk, so a river never runs more than one 31 x 31 box (at most two chunks) without a crossing.
- **The connectivity proof** (the reason v2 exists: a v1 player got trapped). Every seam between two chunks has a gate, chosen from the seam's hash and the tiles on both sides, so both chunks agree without talking. After generating a chunk, a flood fill must show that every walkable tile, every gate and every place entrance form one connected area; if not, the generator carves a ford, a pass or a gap in a wall and checks again, and a chunk that still fails is never saved. Each chunk is connected inside and to all four neighbours, so the whole world is one connected walkable area at any size.
- **Movement** is server-authoritative: the client sends a target tile, the server plans an A* path over generated, walkable tiles only (no corner cutting) and walks it at 4 tiles a second in 100 ms ticks; "Travel to" a discovered place follows roads where it can at 16 tiles a second. A new target replaces the path but keeps the step timer, so re-targeting never speeds you up.
- **Exploration** is shared: everything within 8 tiles of an adventurer becomes explored for everyone (a bitmask per chunk) and seen by that adventurer. Each adventurer keeps a downsampled trail for the Chart's routes.
- **Presence** goes over a WebSocket at `/ws` (or `/quest/ws`), authenticated by the session cookie. Online adventurers move live for everyone; offline ones stay where they stopped, drawn grey with "last here".
- **Two views of the same data.** The Map draws code-drawn tile sprites (cached per zoom level, only visible tiles, animation frames only while something moves). The Chart is an SVG drawn from the same chunks: smoothed coast and river lines, forest and hill symbols, roads, routes, labels, ink where explored and faint pencil beyond, and the amber dashed edge where the world is still being made.

**Generation speed** (`npm run bench:world`, 1,681 chunks walked outwards from the origin, cold region plans included): mean 2.3 ms, p95 2.9 ms, worst 15 ms per chunk on the laptop (Node 24, ARM64); mean 3.0 ms on Node 22.15. The target was under 30 ms. A Pi 4 is perhaps 3 to 5 times slower (an estimate, not yet measured there).

### The long property tests

`npm test` runs moderate sizes. For the long run:

```bash
QUEST_PROPERTY_RUNS=20000 node --test src/world/connectivity.test.ts   # 20,000 random chunks, |c| up to 10,000
QUEST_WALK_TILES=5000 QUEST_WALK_SEEDS=1,2,3 node --test src/world/walk.test.ts
```

Last long run (6 Dec 2026): 20,000 random chunks (5,020 of them more than 5,000 chunks from the origin) all passed the proof, with 2,184 place entrances checked and 17,510 tiles carved; 500 blocks of 5 x 5 chunks at random places each formed one connected area.

## How fights, death and loot work (phase 2)

All mechanics live in the pure rules engine in `src/rules` (no database, no AI, no clock; dice from a seedable generator). Every tunable number is in `src/rules/tuning.ts`.

- **Characters.** Six callings: Warrior, Ranger, Rogue, Mystic, Arcanist, Paladin. Four stats (Might, Agility, Wits, Spirit) by point buy (total 6, each 0 to 3, never above 6), two skills, a level 1 talent, starting gear, and a death mode (normal or hardcore) chosen once. Adventurers made in phase 1 have a name only: they must finish creation before they can fight or be attacked (nothing is invented for them). HP = 10 + 2 x Might, then 5 + Might per level. **Guard = 10 + Agility (capped by armour) + armour + shield + talents + item properties**, plus +2 for cover, Brace or Ward in a fight. Levels 1 to 10 (XP curve in `tuning.ts`), a choice of two talents per level (120 talents, all with a real effect), a stat point at 3, 6 and 9. A level-up choice waits on the sheet and cannot be made mid-fight.
- **Fights.** The overworld (or dungeon) tiles are the battle map, within 14 tiles of where it started. Initiative d20 + Agility once. A turn: move up to 6 (forest, marsh, stony ground cost 2; wading water 3; no corner cutting) and one action: attack, an ability, an item, dash, hide, brace, help, stabilise or flee. Attacks: d20 + stat (+2 proficient) against Guard; damage = weapon die + stat; a natural 20 doubles the dice. Ranged attacks need range and line of sight (walls and rock block); trees give cover; high ground gives advantage; shooting with a foe next to you is at disadvantage. Fleeing is free with no foe within 2 tiles, otherwise an Agility (Athletics) check against 12. Anyone created within 10 tiles when a fight starts is in it; someone arriving later can join from the next round. A player with no connection for 30 seconds has their adventurer defend (hold, hit what is adjacent, else brace) until they come back. A connected player is waited for. Monsters are run by the engine (charge, flank, keep range, flee when hurt) with a 0.7 s pause between steps, and one line of colour per round comes from templates. The whole fight is stored after every change, so a restart carries on.
- **Encounters** (phase 2) came from walking: a chance per tile from region danger and terrain. **Phase 3b replaced this with roamers you can see** (see "Life on the map"); the 30-tile grace after a fight or town remains. Dungeon rooms hold groups that notice you within 5 tiles in line of sight.
- **Dungeons.** Generated on first entry from (world seed, place), stored, on their own plane (`d:<place id>`), so they never touch overworld tiles. Rooms and corridors pass the same kind of connectivity proof as the overworld (exit, every room, the boss, every group and chest), property-tested over many seeds; one that fails is never saved. Cleared groups come back after a day (bosses after three).
- **Death.** 0 HP is down; an ally can bring you back (a Mystic's Mend, a Paladin's Lay on Hands, a potion, or a Normal (12) Wits check with a healer's kit). After the last foe falls, standing allies get 2 rounds to stabilise anyone still down. When the fight ends, a **normal** adventurer still down wakes at the last settlement or shrine they visited with half HP and one scar (-1 to a random stat until a healer removes it); everything **unbanked** is dropped where they fell, in a pile only they can pick up. A **hardcore** adventurer is dead: a grave appears for everyone with their deeds, and all their gear stays on the body for anyone to take. The dead stay readable and free their slot.
- **Banking.** Everything picked up and all gold earned since you last entered a settlement is unbanked; entering any settlement banks it.
- **Loot.** Common, uncommon, rare, legendary: a base plus 0 to 3 properties scaled by danger, with real effects. Rare and legendary items get template names (`named_by: 'template'`). Bosses always drop a rare-or-better item and a boss heart. XP from fights and from being first to find a place.
- **Rest and healing.** Rest heals over real time in proportion to missing HP (2.5 s per HP, at most 90 s), interruptible, keeping what was healed; outside settlements a danger-based chance of an encounter is rolled across its length. Meditating (anyone, x1.5) or praying (Paladins x1.75, Mystics x2, more with the Serene talent) speeds it up on a passed Spirit check. Potions heal at once, in a fight (your action) or out of one, scaled by rarity. The settlement healer heals fully and safely for 5 gold and removes a scar for 250.
- **Trading.** A live trade window between two adventurers side by side (or in the same settlement): both accept, any change clears both, and the swap is one transaction. The courier sends items and gold from a settlement to anyone (your own adventurers too) for a small fee; parcels arrive when the recipient next enters a settlement and come back if they cannot be delivered. Anything can be dropped on the ground for anyone to pick up. Equipped items and job parcels cannot be traded.
- **Crafting.** Salvage unequipped gear into materials (metal, leather, cloth, wood, gems, essence by rarity) anywhere. At a settlement forge: combine two of the same base (one property moves over, at most 3), upgrade a tier (rare to legendary needs a boss heart) or reforge one property. A Craft check (d20 + Wits + Craft) against the target rarity decides; a failure never destroys the item, it costs half the materials and the gold.
- **Quest board.** Each settlement posts 3 to 5 jobs a day from (seed, settlement, day): bounties, a shared Clear of a nearby dungeon's boss, deliveries to a discovered settlement, gathering materials. Up to 3 at a time; progress counts only after you accept; a Clear resolves for every holder when anyone kills the boss (full pay for those in the fight, a quarter for the rest).

The balance simulation (`src/rules/balance.test.ts`) plays 2,000 seeded solo level 1 fights per calling. Last run (6 Dec 2026), win rate at danger 1 then danger 3: Warrior 92.3% / 31.3%, Ranger 90.8% / 37.2%, Rogue 83.4% / 26.7%, Mystic 82.8% / 19.3%, Arcanist 80.5% / 22.7%, Paladin 82.3% / 18.6%.

### Phase 2 player API

HTTP (signed in, your own adventurers only; unknown fields are refused): `GET /api/rules`, `GET /api/adventurers/:id/sheet`, `POST /api/adventurers/:id/create`, `/level`, `/equip`, `/unequip`, `/drink`, `/salvage`, `/forge`, `/buy`, `/sell`, `/heal`, `/scar`, `/courier`, `GET /api/adventurers/:id/shop`, `/board`, `POST /api/adventurers/:id/jobs`, `/jobs/:jid/turnin`, `/jobs/:jid/abandon`, `GET /api/recipients`, `GET /api/dungeon/:placeId`. WebSocket messages (each carries only its own fields): `fight` (`a` = move, attack, ability, item, dash, hide, brace, help, stabilise, flee, end), `join`, `rest`, `stopRest`, `enter`, `leave`, `loot`, `chest`, `drop`, `pickup`, `trade` (open, offer, accept, cancel). Illegal input gets `{t: 'error', error, for}` and changes nothing.

## How the DM works (phase 3)

The AI proposes; the engine validates and applies. The model never rolls, never sets HP, gold, items or XP, and anything it proposes that the engine refuses is dropped and logged (`[quest] dm dropped ...`).

- **One entry point.** Every AI call goes through `ai.call({feature, playerId, adventurerId, tier: 'dm' | 'fast', ...})` (`src/ai/ai.ts`). It picks the model and effort from the settings in force, applies the budget band, asks for server-side fallback on Sonnet and Opus (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`; Haiku has none), and writes one ledger row per call. It never throws: a refusal, an error or a skipped call returns `{ ok: false }` and the caller uses a template. The SDK client is injected (`src/ai/client.ts`), so tests use a fake (`src/ai/fake.ts`) and never touch the network. Adaptive thinking is left at each model's default (on); effort comes from the settings (`low` to start).
- **The story panel** is always on screen (desktop: under the side panel; phone: in the bottom sheet, under the readout, with the text box always reachable). Type anything: questions, plans, words for someone. `POST /api/adventurers/:id/say {text, npc?}` (1 to 500 characters on one line: no newlines, tabs or control characters; junk is 400, never trimmed; 6 a minute per player, 1.5 s apart; 429 when too fast or a reply is still pending; 202 otherwise). Replies arrive over the WebSocket as `story` lines; `GET /api/adventurers/:id/story?before=&limit=` pages the history (oldest first). Line kinds: `player`, `dm`, `npc`, `roll`, `system`. Tapping an NPC on the map, or Talk in the town panel, addresses the next line to them (`npc`).
- **Story retention:** the newest 2,000 lines per adventurer are kept (older ones pruned in batches of 100).
- **Shared table.** Online adventurers within 8 tiles on the same plane share a table: everyone there sees each other's lines, the DM's replies and NPC lines, and the DM's context lists them. Each adventurer's log keeps what they saw. DM turns are queued per table (one at a time, first in first out; different tables run side by side; one waiting turn per adventurer).
- **A turn** is a Messages API tool loop: at most 3 tool rounds, strict tools, `tool_choice: auto` (a final round with `none` forces narration). A turn cut off by `max_tokens` never runs its tool calls. Context holds only what that adventurer can know: the sheet, position, region name, flavour band and history, discovered places nearby, the NPCs present with each one's memory of this adventurer and disposition, the dead remembered there, the quest board, leads, the table, and the last 20 story lines. Player text sits inside `<player_input>` (angle brackets neutralised) and the system prompt says it is untrusted. History lines are flattened to one line each with angle brackets neutralised, and other players' lines are marked "player, untrusted", so nothing typed can close a tag or start a section of the prompt.
- **The tools:**
  - `say {npc_id, text}`: an NPC who is present speaks one line.
  - `move_to {place, direction, distance}`: a discovered place by id or name, or one of eight directions and 1 to 60 tiles; the engine pathfinds and walks at its own pace (server-paced, like a tap); it never reveals unexplored map. A direction is resolved by one bounded search (20,000 tiles in all), then one path.
  - `request_check {stat, skill, difficulty, reason, npc_id}`: difficulty easy 8 / normal 12 / hard 16 / heroic 20; the engine rolls d20 + stat (+ skill: trained, talents, items) and returns the result, shown to the table as a `roll` line; at most 2 per turn.
  - `talk_effect {kind, npc_id, lead_id, job_id, service}`: `discount` at that NPC's own counter (10/15/20% by the check's difficulty, capped at 20%, for 24 hours); `scare_off` (no road encounters for the next 60 tiles, or a dungeon group within 8 tiles ignores you for 2 minutes); `reveal_lead` (a lead listed in the scene); `give_job` (a job on that settlement's board today, taken for real); `reward` (5 + 3 x level gold, at most 40, once per NPC per adventurer per day). `discount`, `scare_off` and `reward` need a **successful check (Normal or harder) earlier in the same turn**, and each passed check pays for one outcome only: the engine enforces this (`TALK_RULES` in `src/rules/talk.ts`), not the prompt.
  - `start_fight {npc_id, monsters}`: attack an NPC who is present (a normal map fight; the guards join), or go for the monsters nearby (a dungeon group in sight, or trouble on the road outside a settlement).
  - `remember {npc_id, note, mood}`: a note of up to 160 characters (8 kept per NPC per adventurer) and a one-step change of feeling (disposition -3 to +3).
  - `open_service {service}`: opens the shop, healer, forge, board or courier on the player's screen (if the engine allows it there).
- **NPC speech is attributed by the `say` tool**: each call is one line, stored and shown with the NPC's name as speaker (`npc` lines). The DM's final text is narration (`dm` lines, speaker "DM"); the prompt forbids NPC words in quotes inside narration. Effects the engine applied are shown as `system` lines (a discount, a reward, a lead noted, a job taken).
- **Fights stay buttons.** When one ends, the DM narrates a short ending from the engine's own summary (one call).
- **Narration to a table or a fight is built from public context only** (place, region, the people about, and each adventurer's name, calling, level and how hurt they look), never one adventurer's pack, leads, NPC notes or wanted status. Each player may have at most 3 narration jobs waiting; extra narration for them is a template line at once, and the shared queue stays capped at 40.
- **Automatic narration:** first arrival at a place (`scene_first_arrival`, DM tier), repeat arrival (`scene_repeat_arrival`, fast tier, a template when lean, nothing within 10 minutes of the last visit), a first entry into a region (`region_enter`, fast tier; later entries are a template line, and the region's name shows as a toast) and the end of a fight (`fight_end`, DM tier, short). Scenes go through `DungeonMaster.scene(adventurer, source)` with a generic scene source (only places exist so far).
- **No AI (no key, the cap, a refusal, a failure):** a deterministic intent parser (`src/ai/intent.ts`) still travels to known places by name, walks in a direction, opens the shop, healer, forge, board or courier, rests, looks (from the tiles and place names around) and talks (opens that NPC's counter). Anything else gets a plain reply pointing at the buttons. A refused or failed generation is never an error on screen. Players are never told about money or caps.
- **Setting by distance** (`src/ai/bands.ts`, pure, from the region's straight-line distance from the origin): band 0 "The Mud" (under 2 regions: grim, muddy, low magic, sellswords, plague villages, petty lords), band 1 "The Old Marches" (2 to 4), band 2 "The Uncanny Reach" (4 to 7: older uncanny ruins, present gods, odd peoples), band 3 "The Far Strange" (7 and beyond). Each band's brief is in the DM and naming prompts. Tone is fully adult (dark themes, graphic violence, swearing, real death); the hard limit is Anthropic's usage policy (no sexually explicit content). DM prose has em dashes replaced and markup stripped before it is stored.
- **Prompt caching:** the tools and the system prompt (rules, tone, tool contract, band briefs; nothing per player, place or time) are the first cached prefix; the adventurer sheet is the second breakpoint; the scene and the player's words come after both. Narration calls send the same tools (with `tool_choice: none`) so they share the cached prefix.

### NPCs, wanted and bounties

Each settlement gets a smith, healer, shopkeeper, board-keeper and innkeeper, 2 to 4 locals and 1 or 2 guards, made deterministically the first time anyone enters it (template names; the region naming pass renames them). They stand at their doors and lanes on the map (round tokens, coloured by role, named when zoomed in), and the town panel names who runs each counter, with a Talk button. Attacking one through the DM starts a normal map fight with townsfolk or guard stat blocks (`src/rules/monsters.ts`, band 0, never in encounters or bounties), and up to two guards join. Everyone who fought them is **wanted** there: services refuse them, they cannot bank or set their waking place there, the guards engage them on entry, and a bounty is set (25 + 75 per kill + 10 x level gold, added up for repeat offences). Wanted clears after 7 days or by paying the bounty at **another** settlement's board (`POST /api/adventurers/:id/bounty {wanted}`, also a button on the board). The dead stay dead for everyone and are remembered (the DM sees who died and when); a dead smith, healer, shopkeeper or board-keeper is replaced by someone with a new name after 3 days, so other players are never locked out of a counter for long. All of this is evaluated lazily from the injected clock (on entry, on read): no cron. NPCs carry an x, y and a nullable settlement, so NPCs away from settlements can be added later without a migration.

### Region naming, leads, items and jobs

When an adventurer first enters a region (or arrives at a place in it), the region gets template history and two template leads, and a naming pass is queued (fast tier, structured JSON output): region name, every place and NPC in it, 3 to 5 lines of history, 2 or 3 leads that must each point at a real place in the region or a neighbour. Every entry is validated (names: 2 to 40 letters, spaces, apostrophes and hyphens; unique in the region, case-blind); bad entries keep their template names and are logged. Template leads nobody has heard make way for the AI's. Names written by the AI use `named_by = 'dm'` (the value phases 1 and 2 reserved for it). A backfill every minute queues regions with a discovered place and rare or legendary items still carrying template names (20 at a time). Rare and legendary items get an AI name and a one-line history (`items.lore`); quest board jobs players have seen get reworded, cached per job (`job_text`), and the rewording is dropped unless the names and numbers survive. The queue (`ai_queue`) is bounded at 200 pending rows, one row per target, runs at most one job at a time (every 3 s), only while the band is `full`, and retries failures with backoff (5 attempts, then `failed`). Leads an NPC shares go into the adventurer's Leads list. A lead to a place someone has found marks it exactly; a lead to a place nobody has found is a faint circle (radius 12 tiles, its centre shifted deterministically so it never gives the tile away) and its text in the list is a direction and rough distance. Arcs are phase 4.

### The ledger and budget pacing

Every call writes a row to `ai_ledger`: time, local day, feature, player, adventurer, model, input / cache write / cache read / output tokens, cost in USD, outcome (`ok`, `refusal`, `error`, `skipped_budget`) and whether a fallback model served. Cost is priced from the API's own usage figures by the model that served (`response.model`; `src/ai/pricing.ts`: Haiku 5.5 $0.10 / $0.50 per million tokens for prompts up to 100K tokens, $0.50 / $2.50 beyond, cache reads 0.1x input; Sonnet 5.5 $2 / $10, cache reads $0.10; Opus 5.5 $4 / $20, cache reads $0.20; cache writes 1.25x input; an unknown model is priced as Opus so the cap errs early). The cap is in pounds at the `usdToGbp` rate (0.79 by default, labelled an assumption). Pacing (`src/ai/budget.ts`, pure, `now` passed in): today's allowance = (cap - spent before today) / days left in the month including today, from local dates. `full` while today's spend is under the allowance; `lean` once it reaches it (shorter narration via a lower `max_tokens` and a brevity line, routine lines become templates, the naming queue pauses); `capped` at the monthly cap (no AI calls at all, templates for everything, `skipped_budget` rows; play never stops). Raising the cap resumes everything at once.

**Per-player share.** One player cannot spend the month in an evening: each player's share of today is today's allowance divided by the players who played in the last 7 days (at least 1). Over their share, that player's DM turns run lean (one tool round, short replies) and their repeat-arrival and region lines are templates; over twice their share they get at most one AI-run DM turn a minute and template replies in between. In the global `lean` band DM turns get at most two tool rounds and repeat arrivals are templates. All pure functions in `src/ai/budget.ts` (`playerShare`, `playerPace`, `dmTurnPlan`, `routineByAi`) with `now` passed in.

**Fallback pricing.** When the API lists usage per iteration (a server-side fallback), each iteration is priced by its own model and the parts are summed. The price table also covers the fallback targets (Sonnet 5 $2 / $10; Opus 5 and Opus 4.8 $5 / $25; their cache-read prices are assumed at 0.1x input). An unknown model is charged at the dearest known rate and logged.

Feature names in the ledger: `dm_turn`, `scene_first_arrival`, `scene_repeat_arrival`, `region_enter`, `fight_end`, `name_region`, `name_item`, `reword_job`; phase 3b adds `scene_opening`, `scene_site_arrival`, `scene_happening`, `reword_news`.

### Phase 3 player API and messages

HTTP (signed in, your own adventurers only): `POST /api/adventurers/:id/say`, `GET /api/adventurers/:id/story`, `GET /api/adventurers/:id/leads`, `POST /api/adventurers/:id/bounty`. `GET /api/world` gains `npcs` (living NPCs: `id, placeId, name, role, x, y`); the sheet gains `wanted`; the shop gains `counters` (who runs each counter, open or shut) and `discounts`; the board gains `wanted` and refuses wanted adventurers. WebSocket messages from the server: `story` (`line`), `dmThinking` (`advId`, `on`), `npcs` (`placeId`, `npcs`), `leads` (`advId`, `leads`), `openService` (`advId`, `service`), `region` (`advId`, `name`), `renamed` (reload the world).

### Running it locally without an API key

`npm run dev` loads `.env` only if one exists; without `ANTHROPIC_API_KEY` the server logs `AI off (no ANTHROPIC_API_KEY): templates only` and every DM line is a template. To get a player: start with `QUEST_ADMIN_TOKEN` set (at least 32 characters in production), `POST /admin/invites` on the admin port and open the link (adjust the host to the Vite address), or run `scripts/deploy/live-check.mjs <token>` with `QUEST_URL=http://localhost:3002/quest`. To see the templates with a key set, lower the cap below what has been spent: `PUT /admin/ai/settings {"capGbp": 0.01}`.

## How the living world works (phase 3b)

Nick (6 Dec 2026, after exploring live): "it's dead, nothing there". A region held 5 to 9 places and nothing moved. Phase 3b adds many more places, visible life on the map, happenings on the road, and a slice of the living world (news, and monster bands that raid hamlets). All of it is rules, evaluated lazily from the injected clock; the AI only words things, through the existing budget bands.

### Places: about three times as many

- **Sites** (`src/world/sites.ts`): hamlets, farmsteads, mills, camps, shrines, watchtowers, caves, wrecks, gallows and standing stones, planned per region from `(seed, rx, ry)` with their own random stream and their own ids (`rx_ry_sN`), after the major places, so no existing place, id or road moves. Hamlets, farmsteads, mills, watchtowers, gallows and shrines stand near roads. Measured over 169 regions: 7.0 major places and 15.5 sites a region on average, **3.2 times as many places**.
- **Density along walks** (`scripts/measure-world.ts`, the walk bot's 8 routes of 2,000 tiles, seeds 20261206, 7 and 42): places whose entrance came within sight went from **2.3 to 2.9 per 1,000 tiles walked before 3b to 7.3 to 7.5 after**.
- **The connectivity proof still holds.** Each site's footprint lies inside one chunk, at least 2 tiles from its edges, so it never touches a seam: the gates both neighbours choose are identical with or without sites (property-tested), and every site entrance is in the chunk's one connected area. A world made before 3b gets its sites at boot: each stored chunk holding a site is patched in place and proved again (`patchSites`), the sites of every existing region are listed, and a site whose patch failed (never seen in tests) would be left out and logged. A site whose walls or rocks would cover a grave, a dropped pile or item, or a tile where an adventurer was left standing is left out too. New chunks are born with theirs (`chunks.sites`, `regions.sites` mark what is done).
- **Hamlets are small settlements**: their grounds (8 tiles) bank what you carry, set your waking place, keep roamers out and have people (a trader, a headman, villagers), but only two services: the trader's **shop** and the headman's **notices** (a board of 2 jobs, bounties and gathering only). No healer, forge or courier: the Town panel shows only the tabs a place offers, and the server refuses the rest (`no_service`). Parcels arrive only in settlements.
- **Someone there, or something there.** Farmsteads, mills, camps, shrines and watchtowers have one or two people (farmer, miller, hunter, shrine keeper, wardens), made like settlement folk when first seen, who can be talked to and can share leads. Caves and wrecks hold a cache (gold and maybe an item or potion from the loot tables); gallows and standing stones a piece of lore, a little XP and a lead to a real place. **Every find is once per player** (a second adventurer of the same player gets nothing). Caves, stones, gallows and wrecks may also have a **guardian** on the day (50%): a bear, cultists or the restless dead; a guarded cache pays only once that day's guardian is beaten (the winners standing by it get it at once). A shrine site is a waking place. First to find a site earns a little XP (`SITE_DISCOVERY_XP`). Names are templates until the region naming pass (which now renames sites too).

### Life on the map

- **Roamers** (`src/rules/life.ts`, run by `src/server/life.ts`) are things you can see: road folk (travellers, merchants, patrols, pilgrims) on the roads, and in the wilds deer, boars, bears and the monster groups of the danger band (sorted into wolves, rats, goblins, bandits, orc raiders, the restless dead, fen hags and "something huge" from the same encounter tables). They **replace the invisible encounter roll** in the open world; dungeons keep their room groups; a rest can still be interrupted as before.
- **Temperaments by kind (Nick):** wolves, rats, goblins, bandits and raiders stalk and chase if they spot you; deer flee; the dead, cultists and hags guard a spot (6 tiles); boars, bears and the huge ignore you unless you come within 3 tiles. Most hunters are a little slower than you (3.5 tiles a second against your 4), so if you see them coming you can choose; wolves are faster but see less far. Hostile roamers never enter a settlement or hamlet and leave alone anyone just out of a fight or a town (the old 30-tile grace) or talked down (scare_off).
- **Spotting:** sneaking takes tiles off a roamer's sight (half your Agility, +1 Stealth, +1 Rogue, +1 Survival, at most 4), and the first time something could see you, an Agility (Stealth) check against its awareness halves its sight of you for good. Rangers see roamers 6 tiles further (and the tracks of hostile ones 10 beyond that), Notice 4 further (base view 14 tiles).
- **Contact with a hostile roamer is a normal fight** started by `FightManager.startRoamFight` (source `roam`), shared with everyone free within 10 tiles **whose player is playing them right now and who is not inside a settlement's or hamlet's grounds**. An offline adventurer is never pulled into any fight (nor is their rest interrupted); others can Join. You can also tell the DM to go for something you can see (start_fight).
- **Lazy and bounded:** roamers exist only near online adventurers (one new one every 2.5 s each while fewer than 4 are within 24 tiles, appearing 15 to 22 tiles off), are parked (removed) when nobody is within 40, and never number more than 80 in the world. Nothing is stored except a band (bands table) or road folk someone talked to.
- **Measured** (`scripts/measure-world.ts`, three seeds, 8 x 2,000 tiles each): an ordinary walker who never dodges meets **2.5 to 3.2 hostile contacts per 1,000 tiles** (the old invisible roll was 5.4 to 5.7 expected, although a live walk of 2,000 tiles met none; the cause of that was never found), a sneaky Rogue 1.5 to 2.2. A roamer is in view in 62 to 69% of samples, a hostile one in 31 to 34%.
- **Tick cost** (`scripts/bench-tick.ts`, laptop, Node 24 ARM64): 1 adventurer 0.20 ms a tick, 4 adventurers 0.74 ms, 10 adventurers with 60 roamers 1.05 ms (p95 2.2 ms; the spikes are chunk generation). The roamers' own share is 0.01 to 0.06 ms. A Pi 4 is perhaps 3 to 5 times slower (not measured there yet): still far inside the 100 ms tick.
- **On the wire:** every 400 ms, each player gets `life` (`advId, entities, tracks`) for each adventurer they play, only when it changed. Tapping a roamer names it; tapping road folk within 3 tiles hails them (`hail {entity}`, answered by `hailed {advId, npc}`): they get an NPC row (no place; only a hail makes one, never the DM's scene) and the next line typed goes to them, through the same DM path as anyone (say, remember, reveal_lead, reward). Road folk give an adventurer at most one reward a day between all of them. A row nobody has a history with (no note, no reward) is removed when its roamer walks off, and at boot. Hailing checks range first: out of range (or no such thing) is a plain "too far". Attacking road folk is not offered.

### Happenings on the road

- Now and then (`src/rules/happenings.ts`) a small event is placed 12 tiles ahead on your route (or nearby when standing): an overturned cart, a body in a ditch, travellers set upon, someone running from something, a stranded merchant. It is a marker on your map only. Reaching it opens a scene through `DungeonMaster.scene(adv, {kind: 'happening', happening, facts})`; the facts (who is there, what may come, the options) are the engine's.
- **Options are engine paths only:** a check with the house difficulties, a fight through `startRoamFight` (source `happening`; its reward is paid to the winners when it is won), or a capped reward from the tables (gold `4 + 3 x danger + d6-1`, at most 45; XP `15 + 5 x danger`; sometimes an item). Each is a button; the fallback parser knows their words ("help", "search", "walk on"...); the DM has a `happening` tool.
- **Budget-paced:** the scene is a fast-tier call (`scene_happening`) only when the band is full and the player is under their share; otherwise a template that names the options. Measured rate: 0.3 to 1.0 per 1,000 tiles on the walk bot's routes, about 2.5 per 1,000 tiles of road. Happenings live in memory (a restart drops open ones) and go after 10 minutes or 60 tiles.

### Bands, raids and news

- **Bands with a target** (`src/rules/living.ts`, `src/server/living.ts`): for regions near an online adventurer, a band forms on about one day in four (deterministic per region and day), gathering at a dungeon, ruin or cave and marching on the nearest hamlet over 1 to 3 real days, in a straight line from where it formed. It is on the map (a banner, once its target or the ground under it is known), in the news, and its bounty is on boards within 220 tiles (a Clear job that resolves for every holder when it is broken). Near an adventurer it is a roamer that hunts.
- **Unstopped, it raids (Nick: scarred, then it recovers):** 40% of the hamlet's living people really die (at least one, never all; remembered; key roles are replaced after 3 days as usual), the hamlet shows burnt on the map, its services are shut for 10 days, the survivors post revenge bounties (7 days) and tell where the band came from (a lead). Raided again while rebuilding, the clock starts again.
- **Broken in a fight** (shared, resolves for all), it stops, and that is news. While its fight runs it is never put on the map again for anyone else and does not raid; broken, or done raiding, it leaves the map for good. A "Break" job resolves only for a band actually broken (never one that already raided).
- **One job per target per player:** the same band (or a raid's revenge) is posted on many boards every day; a player may hold one job on it, and a second is refused (`409 duplicate_target`).
- **Undiscovered places are never named or located to a client:** bands, burnt hamlets, news, board jobs and event text use words ("a hamlet to the south-east") until someone finds the place, and a burnt hamlet nobody has found has no marker.
- **Lazy from the clock, bounded:** no nightly tick (phase 4). A region looked at after days away works out the bands it would have had (at most 14 days back), each resolved in turn, so you come back to what happened. At most one active band a region and 8 in the world.
- **News and rumours** (`GET /api/adventurers/:id/news`, the News tab in the town panel, and the DM's scene): built daily for each settlement and hamlet from real events nearby (bands on the way, raids, places found, bosses and bands killed, murders, hardcore deaths; `world_events`), then rules-made colour (weather by theme, gossip about the people there, a rumour pointing roughly at an unfound place). Reworded by the fast model through the naming queue (`reword_news`, only when the band is full, every name and number kept, cached per place, day and lines); templates otherwise. Only the stable text is reworded; relative times ("2 days ago", "due within 24 hours") are added when the news is read, so they never queue another rewording. At most 30 news rewordings are queued a day (`NEWS_REWORD_PER_DAY`), and finished queue rows older than 7 days are pruned.

### The 3a gaps, fixed

- A brand-new adventurer starts with an **opening scene** (`scene_opening`, DM tier; a template naming the town, its people and how to play when the AI is off, lean or capped).
- The **Town button** shows only in the grounds of a settlement or hamlet that offers something (the sheet now carries the place's centre, radius and services, and a fresh sheet goes out when you leave).
- **Arrival templates** are per kind of place and band: a dungeon never gets "Mud, smoke and wary faces".
- The **fallback parser** answers natural who / what / where questions ("Who is worth talking to here?", "Any news?", "What can I do here?", "Where can I go?"), tested over a set of phrasings.

### Phase 3b API, messages and schema

- **Schema 5:** `places.kind` gains the ten site kinds (SQLite cannot change a CHECK, so the table is rebuilt with foreign keys off, then `PRAGMA foreign_key_check` on its children before commit); `ai_queue.kind` gains `news` (rebuilt likewise); `chunks.sites`, `regions.sites`; new tables `site_finds`, `world_events`, `bands`, `raids`, `region_life`, `news_text`.
- **HTTP:** `GET /api/adventurers/:id/news`; `GET /api/world` gains `living {bands, raided}`; the sheet route gains `happening` and `life`; the sheet's `settlement` gains `kind, x, y, r, services`; the shop gains `kind` and `services`; NPCs gain `title`.
- **WebSocket:** from the client `hail {entity}` and `happening {id, choice}`; from the server `life`, `happening {advId, happening}`, `living {bands, raided}`, `hailed {advId, npc}`.
- **Ledger features:** `scene_opening`, `scene_site_arrival`, `scene_happening`, `reword_news`.
- **Admin:** `GET /admin/world/life` (below).
- **Live check:** `scripts/deploy/live-check.mjs` now counts the roamers seen while walking (by kind) and walks at the first hostile one in view, reporting that the fight came from contact (source `roam`). Run locally against a templates-only server on 6 Dec 2026: 5 roamers seen in 30 tiles (wolves, a traveller, deer, rats), a wolf reached the walker and the fight was `roam`, and "who here is worth talking to?" listed the town's people.

## Two ports, and why

- **Public (`PORT`)**: Tailscale Funnel proxies `https://pi-apps.tailecb90f.ts.net/quest/*` here. The server accepts paths with or without the `/quest` prefix, because it is not certain whether Funnel strips it.
- **Admin (`QUEST_ADMIN_PORT`)**: a separate Express app that NEURO (pi5) calls over the tailnet. It is never mounted on the public port, so no Funnel route can reach it. As a second guard it answers 404 to any request carrying a `Tailscale-Funnel-Request` header, and every request needs `X-Quest-Admin-Token`.

### Admin API

| Route | Does |
|---|---|
| `GET /admin/health` | `{ok, version, players, aiCapPct, aiBand}` (active player count; AI spend as a percentage of the cap, and the band: `full`, `lean` or `capped`). NEURO's watchdog alarms at 90% |
| `GET /admin/ai` | The AI spend tab (contract below) |
| `PUT /admin/ai/settings` | Any non-empty subset of `{capGbp, dmModel, fastModel, dmEffort, fastEffort, usdToGbp}`; effective at once, recorded in `ai_settings_log`; 200 with the same body as `GET /admin/ai`. Unknown field, wrong type (null included: omitted is not null), out of range, or an empty body: 400 `{"error": "invalid_body", "fields": [...]}` (a body that is not JSON at all gets the usual 400 `invalid_json`) |
| `GET /admin/players` | Players, newest first |
| `GET /admin/invites` | Invites and resets, newest first, with `status` |
| `POST /admin/invites` `{note?}` | 201 `{invite, link}`. The link (and its token) is shown only here |
| `DELETE /admin/invites/:id` | Revokes an open invite or reset (409 if not open) |
| `POST /admin/players/:id/reset` | 201 `{invite, link}` for a password reset; earlier open resets are revoked |
| `DELETE /admin/players/:id` | Removes a player: sessions end, their sockets close, username stays reserved |
| `GET /admin/world/life` | Phase 3b: `{at, entities: {total, byKind, hostile, lastTickMs}, happenings: {open, byKind}, bands: [{id, name, species, fighters, danger, rx, ry, x, y, targetId, targetName, formedAt, etaAt}], raided: [{placeId, name, at, recoversAt, dead}], bandTotals: {roaming?, raided?, killed?}, places: {<kind>: count}}`. Roamers and happenings are what the server holds right now (in memory) |
| `GET /admin/world` | `{seed, createdAt, ageDays, chunksGenerated, regions, adventurers}`. Each adventurer (alive or fallen) has `id, name, player, x, y, plane, online, lastSeenAt, created, calling, level, alive, deathMode`; for one that has a name only, `calling`, `level` and `deathMode` are null, never zero |

Example: `curl -s -X POST -H "X-Quest-Admin-Token: $QUEST_ADMIN_TOKEN" -H "content-type: application/json" -d '{"note":"for Wren"}' http://100.83.97.46:3012/admin/invites`

### Admin AI contract

`GET /admin/ai` (and the 200 body of `PUT /admin/ai/settings`). Amounts in GBP at the current rate, rounded to 4 decimal places; every number is a number, never a string.

```json
{
  "month": "2026-12",
  "capGbp": 30, "spentGbp": 1.2345, "spentUsd": 1.5626, "capPct": 4.115,
  "todayAllowanceGbp": 1.1, "spentTodayGbp": 0.2, "band": "full",
  "byPlayer": [{ "playerId": 3, "username": "nick", "spentGbp": 0.5, "calls": 12 }],
  "byFeature": [{ "feature": "dm_turn", "spentGbp": 0.4, "calls": 9 }],
  "daily": [{ "day": "2026-12-06", "spentGbp": 0.2, "calls": 5 }],
  "outcomes": { "ok": 20, "refusal": 0, "error": 1, "skipped_budget": 0 },
  "settings": { "dmModel": "claude-sonnet-5-5", "fastModel": "claude-haiku-5-5", "dmEffort": "low", "fastEffort": "low", "usdToGbp": 0.79, "usdToGbpIsAssumption": true },
  "allowedModels": ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"],
  "allowedEfforts": ["low", "medium", "high"],
  "queue": { "pending": 0 }
}
```

`band` is `full`, `lean` or `capped`. `byPlayer` and `byFeature` cover this month, most spent first; calls with no player (region naming, job rewording) are under `playerId: null, username: null`. `daily` lists every day of the month so far, zeros included, oldest first. `capPct` is spent / cap x 100. Ranges for `PUT`: `0 < capGbp <= 1000`, `0 < usdToGbp <= 5`; models from `allowedModels`, efforts from `allowedEfforts`. Setting `usdToGbp` makes `usdToGbpIsAssumption` false. Days and months are local (UK) dates.
