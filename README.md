# Quest v2

Quest is a small multiplayer fantasy game for Nick, family and friends: one shared world that is generated only as players walk towards its edge, an AI Dungeon Master for story scenes, and tactical fights decided by a pure rules engine. This is a fresh rewrite; v1 is kept at the git tag `v1-final`. The design and build plan are in [docs/quest-v2-spec.md](docs/quest-v2-spec.md).

**Current state: phase 1 (walk the world).** Invite-only accounts and the NEURO admin API (phase 0), plus a shared, endlessly generated world: up to three adventurers per player, server-paced walking, "Travel to" any discovered place, live presence of everyone else, shared exploration, a drawn tile map and an inked Chart view. No fights, stats, loot or AI yet (phases 2 and 3).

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
| `GET /admin/world` | `{seed, createdAt, ageDays, chunksGenerated, regions, adventurers}` (phase 1; NEURO uses it from phase 4) |

Example: `curl -s -X POST -H "X-Quest-Admin-Token: $QUEST_ADMIN_TOKEN" -H "content-type: application/json" -d '{"note":"for Wren"}' http://100.83.97.46:3012/admin/invites`
