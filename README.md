# Quest v2

Quest is a small multiplayer fantasy game for Nick, family and friends: one shared world that is generated only as players walk towards its edge, an AI Dungeon Master for story scenes, and tactical fights decided by a pure rules engine. This is a fresh rewrite; v1 is kept at the git tag `v1-final`. The design and build plan are in [docs/quest-v2-spec.md](docs/quest-v2-spec.md).

**Current state: phase 2 (fight and grow), live on pi-apps since 6 Dec 2026.** Invite-only accounts and the NEURO admin API (phase 0); a shared, endlessly generated world with live presence and an inked Chart (phase 1); and now characters, fights on the tile map, monsters, loot, levels, death and graves, dungeon interiors, rest, settlements (shop, healer, forge and quest board), trading between players and crafting. No AI yet (phase 3): every name and line of colour comes from templates.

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
- **Encounters** come from walking: a chance per tile from region danger and terrain (more in forest and marsh, far fewer on roads), never in a settlement and never in the first 30 tiles after a fight. Monsters appear 5 to 7 tiles away, in sight. Dungeon rooms hold groups that notice you within 5 tiles in line of sight.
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

## Two ports, and why

- **Public (`PORT`)**: Tailscale Funnel proxies `https://pi-apps.tailecb90f.ts.net/quest/*` here. The server accepts paths with or without the `/quest` prefix, because it is not certain whether Funnel strips it.
- **Admin (`QUEST_ADMIN_PORT`)**: a separate Express app that NEURO (pi5) calls over the tailnet. It is never mounted on the public port, so no Funnel route can reach it. As a second guard it answers 404 to any request carrying a `Tailscale-Funnel-Request` header, and every request needs `X-Quest-Admin-Token`.

### Admin API

| Route | Does |
|---|---|
| `GET /admin/health` | `{ok, version, players}` (active player count) |
| `GET /admin/players` | Players, newest first |
| `GET /admin/invites` | Invites and resets, newest first, with `status` |
| `POST /admin/invites` `{note?}` | 201 `{invite, link}`. The link (and its token) is shown only here |
| `DELETE /admin/invites/:id` | Revokes an open invite or reset (409 if not open) |
| `POST /admin/players/:id/reset` | 201 `{invite, link}` for a password reset; earlier open resets are revoked |
| `DELETE /admin/players/:id` | Removes a player: sessions end, their sockets close, username stays reserved |
| `GET /admin/world` | `{seed, createdAt, ageDays, chunksGenerated, regions, adventurers}`. Each adventurer (alive or fallen) has `id, name, player, x, y, plane, online, lastSeenAt, created, calling, level, alive, deathMode`; for one that has a name only, `calling`, `level` and `deathMode` are null, never zero |

Example: `curl -s -X POST -H "X-Quest-Admin-Token: $QUEST_ADMIN_TOKEN" -H "content-type: application/json" -d '{"note":"for Wren"}' http://100.83.97.46:3012/admin/invites`
