# Handoff: after Quest v2 phase 4b (written 7 Dec 2026, evening)

For the next Claude session on Quest. Phase 4 is done; phase 5 ("Polish": tile art, optional sound, a balance pass from real play) is Nick's call, so **ask Nick what he wants next before building anything**, one question at a time. Read `docs/quest-v2-spec.md` 6.9 and 10, `README.md` "How the world turns (phase 4b)", `scripts/deploy/README.md` and the `quest-rebuild` memory note first.

## Where things are (verified 7 Dec 2026, ~20:40)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD `main` = 06c2569 (phase 4b merged with the evening's side-panel hotfix 0202da1). |
| Live | pi-apps `/quest/`, **schema 7**, deployed 20:33. AI on: DM Sonnet 5.5, routine Haiku 5.5, planner Opus 5.5 (arcs + the tick's story moves), cap £30. |
| Nightly tick | 04:00 UK. Tick 1 was run by hand at 20:36 (£0.067, 9 active regions); The Tarnside's road change from it was rolled back as the live proof. |
| NEURO | System → Quest → World tab live (NEURO 131e36ed): map, pause/resume, run a tick now, ticks with one-press rollback per region, factions. Capability `quest.world`. MCP gateway rebuilt. |
| Players | Nick only. Check player `check-1f85a7` removed. |
| Backups | On pi5, `~/bin/pull-piapps-dbs.sh` before any deploy (last: `quest-2026-12-07_2032.db`, schema 6, the pre-4b copy). |

## Watch first (the first nights)
- **The 04:00 tick:** next morning, check `GET /admin/world/ticks?limit=3` (or the World tab): status done, cost, and that the story moves read well. If a night reads badly, roll the region back from NEURO.
- **The recap card** ("While you were away") has only been checked by tests and the build, never on a phone. It needs an 8 h gap, so Nick's next session after a night is its first real outing: ask him how it read.
- **Ledger:** feature names `world_tick` and `recap`. Expect about £2 a month for ticks at today's footprint.

## Known gaps (not built; candidates for phase 5 or later)
- Faction patrols as roamers on the roads; road-merchant trade and faction prices for them.
- No seed makes a `hold` beat.
- Happenings live in memory (a restart drops open ones).
- Recap lines are not de-duplicated against news the player already read in town, and the recap narration is not added to the story log.
- The admin chart shows only discovered places; it grows ~2.3 KB a chunk (passes 5 MB near 2,200 chunks).
- "Regenerate a region nobody has entered yet" (spec 8) was left out of 4b.
- The tick's rules half is not one transaction (a crash part-way marks the tick failed; its changes so far can still be rolled back).
- From earlier phases: band marches are straight lines; Pi 4 timings mostly unmeasured; shared fights never tried with two real browsers; Nick wants dandd.nickward.co.uk kept in the address bar (Netlify proxy + ws ticket, ~1 h), parked "later".

## Process that worked (4b)
- Two builders in parallel against one written admin contract: the Quest engine in a separate worktree on `phase-4b` (other sessions hotfix `main` in DandD-v2 the same day), and NEURO's tab in the shared NEURO tree with no commits by the builder.
- An independent read-only security review of the diff found 8 real issues and 5 real suspicions, all fixed by the same builder with tests that fail on the old code.
- Migration rehearsed on fresh live backups (pure migration, then a driven boot: pause, tick, rollback, boot twice). Note: node:sqlite keeps writes in the WAL until close, so copy `-wal` too if you copy a DB a running server wrote.
- The World tab checked in Claude in Chrome against an isolated NEURO (`backend/scripts/isolated-neuro.js`'s env plus `QUEST_ADMIN_URL` at a local Quest; `--dir` must be outside the home folder, e.g. `C:/tmp`), localhost only.
- Merge `origin/main` into the phase branch before deploying: other sessions ship Quest hotfixes the same day.
- Live proof by script (`live-check.mjs`) and the admin API; remove check players afterwards.
