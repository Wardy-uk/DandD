# Handoff: Quest v2 phase 3b, "A living world" (written 6 Dec 2026)

For the next Claude session. Nick will say "start Quest phase 3b". Read this, then `docs/quest-v2-spec.md` (sections 5, 6 and 6.6), `README.md`, then `scripts/deploy/README.md`.

## Where things are (verified 6 Dec 2026, ~20:00)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD, `main` = phase 3a. v1 at tag `v1-final`. |
| Working copy | `C:\Users\NickW\Claude\DandD-v2`. Never `C:\Users\NickW\Claude\DandD`. |
| Live | pi-apps, `https://pi-apps.tailecb90f.ts.net/quest/`, schema 4, deployed 19:49. AI on: DM `claude-sonnet-5-5`, routine `claude-haiku-5-5`, cap £30 (set in the DB via the admin API; v1's `QUEST_AI_MODEL` env is deliberately ignored). |
| NEURO | System → Quest → AI spend tab live (NEURO 31953ebb); watchdog `checkQuest` warns on unreachable / ≥90% of cap. |
| Players | Nick only. Check players removed: `check-4f60b5`, `check-8920e4`, `check-35ff32` (plus the phase 0-2 ones). |
| Spend so far | £0.034 (the live check and cap test). |
| Backups | `~/bin/pull-piapps-dbs.sh` on pi5 before any deploy (last: `quest-2026-12-06_1949.db`). |

## What phase 3a proved live
The real DM: a question got narration naming the town's real NPCs and services; haggling with the shopkeeper made the engine roll Persuade (a 1, failure), the NPC answered in character, no discount applied. Cap test: cap set to £0.01, a typed line got a template reply (202, play went on), `skipped_budget` counted, cap put back to £30. Measured cost is in spec 6.5.

## Nick's decisions for 3b (locked 6 Dec 2026)
Nick explored live: "it's dead, nothing there". A region is 256x256 tiles with only 5-9 places and nothing moves; a local walk of 2,000+ tiles met no encounter at all. He picked all four fixes:
1. **Many more places**, roughly 3-4x: hamlets, farmsteads, mills, camps, shrines, watchtowers, caves, wrecks, gallows, standing stones. Each has something in it or someone there. Rules only, no AI cost. Keep the connectivity proof.
2. **Life on the map**: visible travellers, merchants, patrols, pilgrims on the roads; beasts and monster bands roaming the wilds. Replaces invisible random ambushes (encounters come from things you can see). **Monsters behave by kind** (Nick): wolves and bandits stalk and chase if they spot you, deer and some beasts flee, undead and cultists guard a spot, big things ignore you unless you get close. Sneaking (Agility/Rogue) and Ranger tracking matter. You can usually see a fight coming and choose.
3. **Happenings on the road**: an overturned cart, a body in a ditch, a fight you can join, someone running from something. Each opens a DM scene through `DungeonMaster.scene(adv, source)` (add a `SceneSource` kind). Budget-paced like everything else; templates at the cap.
4. **A slice of living world** (pulled forward from phase 4): settlement news and rumours that change daily, and monster bands with a target. **An unstopped raid leaves a hamlet scarred, then it recovers** (Nick): some NPCs really die (remembered), buildings burn, services close, survivors hand out revenge jobs and leads; it rebuilds over 1-2 weeks unless raided again. Lazy evaluation from the injected clock; no nightly tick or snapshots yet (that stays phase 4).

My calls (change if play says otherwise): densities and roaming counts are tuning constants measured with a sim and written next to the constant; roaming entities are simulated only near adventurers (lazy, like chunks) and are server-authoritative.

## Known gaps from 3a (fix in 3b where they touch it)
- A brand-new adventurer sees an empty story: add an opening scene on creation.
- The **Town** button shows when you are 54 tiles out of town.
- Dungeon arrival template reuses town text ("Mud, smoke and wary faces").
- The fallback intent parser is too literal: "Who is worth talking to here?" got "Nothing comes of that", while "Who is around here worth talking to?" listed the people.
- The new fight buttons (one "Attack <name>" per foe, action descriptions, Move/Action budget line) were checked in code and on a live screen by Nick, but never screenshotted by me in a fight.
- NPC names show when zoomed in or selected, not on hover. Item lore is stored but not shown.
- Cache-read prices for Sonnet 5 / Opus 5 / Opus 4.8 (fallback models) are assumed at 0.1x input.
- Still open from earlier phases: stair-stepped roads, chunk cache never evicted, Pi 4 timings unmeasured, shared fights never tried with two real browsers.

## Process that worked
One general-purpose builder agent on a `phase-3b` branch with a precise brief (no push, no deploy); an independent read-only security review agent on the diff; I verify (tests, typecheck, build, a local templates-only server in a real browser at desktop size and in a 390x844 frame, then a live run with the real AI); deploy with `scripts/deploy/README.md`; prove it with `live-check.mjs`; remove the check players via the admin API; fast-forward `main`; update the spec table, README, the next handoff and the `quest-rebuild` memory note. Hotfixes to live go in a separate worktree off `main` and are merged into the phase branch (remove a worktree with `node C:/Users/NickW/.claude/hooks/safe-remove.js <path> --worktree`).
