# Handoff: Quest v2 phase 3, "The DM" (written 6 Dec 2026)

For the next Claude session. Nick will say "start Quest phase 3". Read this, then `docs/quest-v2-spec.md` (sections 6, 8, 10, 11), then `scripts/deploy/README.md`.

## Where things are (verified 6 Dec 2026, ~18:10)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD, `main` = phase 2 (fast-forwarded from `phase-2`). v1 kept at tag `v1-final`. |
| Working copy | `C:\Users\NickW\Claude\DandD-v2` (clean clone, used for phase 2). Do NOT use `C:\Users\NickW\Claude\DandD` (stale v1 tree mid-merge). |
| Live | pi-apps, `https://pi-apps.tailecb90f.ts.net/quest/`, schema 3. Phase 2 deployed 6 Dec 2026 18:06; the live check played and won a fight through Funnel. |
| Players | No real players yet. Removed test players (usernames reserved): `claude-smoke`, `claude-walk`, `check-888e4b`. |
| Backups | Run `~/bin/pull-piapps-dbs.sh` on pi5 before any deploy (last pre-deploy copy: `quest-2026-12-06_1805.db`). |

## Phase 2, as built
Six callings (Paladin added by Nick), the pure rules engine in `src/rules/` with a balance simulation (`tuning.ts` holds the numbers), fights on the tile map, monsters with tactics, dungeons on their own plane, loot with rarity, death (normal: scar + owner-only pile; hardcore: grave + body anyone can loot), rest scaled by damage (meditate x1.5, Paladin prayer x1.75, Mystic prayer x2), potions, settlement shop / healer / forge (salvage, combine, upgrade, reforge) / quest board (bounty, clear, delivery, gather), trading (live, courier, drop). 237 tests. Decisions are listed in the README and spec section 4.

Nick's call: leaving a fight means your adventurer defends, solo or shared; there is no turn timer for connected players. "Left" = no live ws for 30 s.

## Known gaps from phase 2 (fix if they get in the way)
- Not measured on the Pi 4: generation speed, fight pacing, phone smoothness.
- Shared fights, latecomers, defend and reconnect are tested on the server only, never with two real browsers. Worth doing with Nick and one family member.
- A rest in progress is lost on a server restart (healed HP is kept); open trades are cancelled by a restart (by design).
- Thrown weapons are never actually lost; client ability targeting highlights by range, not line of sight (server checks properly).
- On the phone, HP shows twice when the sheet or town panel is open.
- Levelling pace, encounter rate and job rewards are estimates from constants, not measured play.
- Phase 1 gaps still open: stair-stepped roads, map peeking via the chunk API, chunk cache never evicted.

## Phase 3 scope (spec section 6 and the phase 3 row)
Scenes at places, NPC conversation, region naming and leads (rename `named_by: 'template'` places, rare items and quest board jobs), the ledger, budget pacing (£30/month ceiling, configurable), the AI spend tab in NEURO. Ask Nick the setting-flavour question first (spec 11.1), one question at a time. **Nick parked new ideas for phase 3 on 6 Dec 2026: collect them here before building.**

## Process that worked (phases 1 and 2)
One general-purpose builder agent with a precise brief, on a `phase-3` branch, no push, no deploy. Verify yourself (tests, typecheck, build, security paths, screenshots, and a live run of anything a screenshot shows: a phase 2 screenshot used staged state). Deploy with `scripts/deploy/README.md`, prove it with `live-check.mjs`, remove the check player via the admin API or NEURO, fast-forward `main`, update the spec table, README and the `quest-rebuild` memory note.
