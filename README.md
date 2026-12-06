# Quest v2

Quest is a small multiplayer fantasy game for Nick, family and friends: one shared world that is generated only as players walk towards its edge, an AI Dungeon Master for story scenes, and tactical fights decided by a pure rules engine. This is a fresh rewrite; v1 is kept at the git tag `v1-final`. The design and build plan are in [docs/quest-v2-spec.md](docs/quest-v2-spec.md).

**Current state: phase 0 (skeleton).** Invite-only accounts, an admin API for NEURO, and a minimal client (sign in, accept an invite or reset link, a signed-in placeholder). There is no game yet.

## Running it

Needs Node 22.18 or later (production runs 22.22). The server is TypeScript run directly by Node's type stripping: there is no server build step, and the database is Node's built-in `node:sqlite`, so there are no native modules.

```bash
npm install
npm run dev        # API on :3002 (node --watch) + Vite on http://localhost:5173/quest/
npm test           # node --test over src/**/*.test.ts (temp DB per file, no network)
npm run typecheck  # tsc --noEmit
npm run build      # builds the client to dist/client
npm start          # node --env-file=.env src/server/index.ts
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

## Two ports, and why

- **Public (`PORT`)**: Tailscale Funnel proxies `https://pi-apps.tailecb90f.ts.net/quest/*` here. The server accepts paths with or without the `/quest` prefix, because it is not certain whether Funnel strips it.
- **Admin (`QUEST_ADMIN_PORT`)**: a separate Express app that NEURO (pi5) calls over the tailnet. It is never mounted on the public port, so no Funnel route can reach it. As a second guard it answers 404 to any request carrying a `Tailscale-Funnel-Request` header, and every request needs `X-Quest-Admin-Token`.

### Admin API (players only, phase 0)

| Route | Does |
|---|---|
| `GET /admin/health` | `{ok, version, players}` (active player count) |
| `GET /admin/players` | Players, newest first |
| `GET /admin/invites` | Invites and resets, newest first, with `status` |
| `POST /admin/invites` `{note?}` | 201 `{invite, link}`. The link (and its token) is shown only here |
| `DELETE /admin/invites/:id` | Revokes an open invite or reset (409 if not open) |
| `POST /admin/players/:id/reset` | 201 `{invite, link}` for a password reset; earlier open resets are revoked |
| `DELETE /admin/players/:id` | Removes a player: sessions end, username stays reserved |

Example: `curl -s -X POST -H "X-Quest-Admin-Token: $QUEST_ADMIN_TOKEN" -H "content-type: application/json" -d '{"note":"for Wren"}' http://100.83.97.46:3012/admin/invites`
