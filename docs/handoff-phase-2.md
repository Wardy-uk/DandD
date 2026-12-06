# Handoff: Quest v2 phase 2, "Fight and grow" (written 6 Dec 2026)

For the next Claude session. Nick will say "start Quest phase 2". Read this, then `docs/quest-v2-spec.md` (sections 4, 5.2 step 6, 10), then `scripts/deploy/README.md`.

## Where things are (verified 6 Dec 2026, ~16:00)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD, `main` = `5c7fba4` (phase 1 + deploy recipe). v1 kept at tag `v1-final`. |
| Working copy | Clone `main` FRESH into the session scratchpad. Do NOT use `C:\Users\NickW\Claude\DandD`: it is a stale v1 tree stuck mid-merge (not ours; Nick may delete and re-clone). |
| Live | pi-apps, `https://pi-apps.tailecb90f.ts.net/quest/` (Funnel `/quest` -> :3002). Admin API :3012 bound to the tailnet address only. Schema 2. `dandd.nickward.co.uk` (old Netlify site) only 301-redirects here; nothing builds on Netlify. |
| NEURO side | System -> Quest (players and invites), NEURO commit `503605ba`. Admin token = `QUEST_ADMIN_TOKEN` in pi5 `backend/.env` and in `/home/quest/quest/.env`. Never print it. |
| Backups | pi5 pulls `quest.db` nightly 02:50 (`~/bin/pull-piapps-dbs.sh`), NEURO watchdog alarms if a copy is 30 h (warn) / 54 h (push) old. Run the pull by hand before any deploy. |
| Players | Real ones: whoever Nick has invited. Test players `claude-smoke` and `claude-walk` are removed (usernames reserved). |

## Phase 0 and 1, as built
- **Stack:** Node 22.22 runs the TypeScript directly (type stripping: erasable syntax only, `.ts` import extensions), `node:sqlite`, Express 5, `ws`. No native modules, no build on the Pi. Client: React + Vite, Canvas 2D tiles, SVG chart, built on the laptop and shipped in the tarball.
- **Phase 0:** invite-only accounts (scrypt), sessions (hashed opaque tokens, 30-day sliding), invite/reset links (single use, 7 days), login rate limit, admin API (players, invites, reset, remove), path prefix `/quest` handled either way.
- **Phase 1:** 32x32 chunks generated lazily within 2 chunks of an adventurer; one gate per chunk seam so the whole world is one connected area (20,000-chunk property run and walk-forever over 4 seeds passed); rivers forded every 2 chunks; roads between settlements and regions; server-paced A* movement (4 tiles/s, Travel to 16); shared explored bitmask + per-adventurer seen + trails; ws presence at `/ws` and `/quest/ws`; Chart view; `GET /admin/world`. Up to 3 adventurers per player (name only so far). 116 tests.
- **Known weak spots (not phase 2 blockers unless they get in the way):** roads stair-stepped on the tile map; rectangular "not seen by you" patches; places sparse (~2 per 250 tiles walked); chunk API returns unexplored terrain (map peeking); chunk cache never evicted (~3 KB/chunk); taps give up after 40k tiles searched; Pi 4 generation speed and phone smoothness unmeasured (laptop 2.3 ms/chunk; `npm run bench:world` exists, run it on pi-apps).

## Phase 2 scope (spec 4 and the phase 2 row of section 10)
Done when: a full fight works on a phone and on a desktop; a normal death returns you at a price; a hardcore death leaves a grave.

1. **Character creation** on top of the phase 1 adventurer: calling (Warrior, Ranger, Rogue, Mystic, Arcanist), four stats by point buy (total 6, each 0 to 3, max 6), two skills, and the death mode (hardcore or normal), chosen once and shown on the sheet. Existing name-only adventurers need a path: finish creation before they can fight (do not silently invent stats).
2. **The rules engine**: a pure module (no DB, no AI, no clock without injection), fully unit-tested: checks (d20 + stat + skill vs 8/12/16/20, advantage/disadvantage), HP and Guard, attacks and damage, criticals, talents (levels 1 to 10, a choice of two per level, a stat point at 3/6/9), XP. Dice from a seedable RNG so tests and replays are deterministic.
3. **Fights on the tile map** (spec 4.2): initiative, move up to 6 tiles (difficult ground 2) plus one action, cover from trees/walls (+2 Guard), water slows, high ground gives advantage at range. Shared fights: anyone in range joins at the start, latecomers join next round, a player who leaves has their adventurer defend. Server-authoritative over the existing ws.
4. **Monsters run by the rules engine**, not AI: a few monster types per danger band with simple tactics (charge nearest, flank, keep range, flee when hurt). Encounters triggered by rules (region danger, terrain, time travelling) and around dungeon entrances. One line of flavour text per round from templates (the AI DM is phase 3).
5. **Dungeon interiors** (spec 5.2 step 6): generated on first entry, rooms and corridors on the same tile grid, the same connectivity proof, always a way back out. Phase 1 only placed entrance markers.
6. **Loot, XP, gold**: rarity tiers, base + 0 to 3 properties scaled by danger (template names for rare+ until phase 3), XP from fights and first discoveries, gold. A simple inventory and equipment on the sheet.
7. **Death** (spec 4.3): 0 HP = down; allies stabilise; normal = wake at the last shrine/settlement with half HP, unbanked loot dropped where you fell (recoverable), one scar (-1 to a random stat until removed); hardcore = dead, a grave on the map, deeds recorded, gear on the body for anyone to find.
8. **Admin**: extend `GET /admin/world` with adventurer level/calling/alive; NEURO's tabs stay as they are until phase 3.

## How the last two phases were run (worked well; repeat it)
1. Ask Nick any genuinely open design question first, ONE at a time (his standing preference). Phase 2's design is mostly settled in spec section 4; check it rather than re-asking. The setting/world flavour question is phase 3, not now.
2. Delegate the build to ONE general-purpose subagent with a precise brief (the phase 1 brief style: scope, hard technical constraints, tests with positive controls, "done means", report format), working in the scratchpad clone on a `phase-2` branch, never pushing `main`, never deploying.
3. Verify yourself: re-run `npm test` and `npm run typecheck`, read the security-relevant code, LOOK at its screenshots (phone 360 px and desktop).
4. Deploy with `scripts/deploy/README.md` (backup first, the update script keeps `.env` and the DB and leaves `quest.prev` for rollback), then prove it live with `scripts/deploy/live-check.mjs` (extend it to start and finish a fight), remove the check player in NEURO, then fast-forward `main` to `phase-2`.
5. Update the spec's phase table, this repo's README, and the `quest-rebuild` memory note.

## Nick's standing rules that apply
- UK English, no em dashes anywhere (UI copy, comments, docs, replies).
- One question at a time; TL;DR first; push back when something is wrong.
- Ship your own finished, verified change without asking (commit, push, deploy), but confirm anything destructive or outward first.
- Never print or store credentials in chat, files or commits; read secrets file to file or via stdin.
- pi-apps must never hold a key to pi5; pi5 calls pi-apps.
- Unknown is never zero or empty: an unread thing is a named gap.
- Junk input is refused with 400, never clamped.
- Tone of the game is fully adult (limit: Anthropic's usage policy); that matters from phase 3, when the DM writes text.
