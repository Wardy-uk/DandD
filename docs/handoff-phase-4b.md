# Handoff: Quest v2 phase 4b, "The world turns" (written 7 Dec 2026)

For the next Claude session. Nick will say "start Quest phase 4b". Read this, then `docs/quest-v2-spec.md` (sections 6.2 to 6.4, 6.8, 8 and 10), `README.md` ("How arcs and factions work" and "How the living world works"), `scripts/deploy/README.md`, and the `quest-rebuild` memory note. The design questions for phase 4 were all answered on 7 Dec (below), so 4b can go straight to a builder brief. Ask Nick only if play has raised something new.

## Where things are (verified 7 Dec 2026, ~09:50)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD `main` = phase 4a. Working copy `C:\Users\NickW\Claude\DandD-v2`. |
| Live | pi-apps `/quest/`, schema 6, deployed 09:43. AI on: DM Sonnet 5.5, routine Haiku 5.5, **planner Opus 5.5** (arcs), cap £30. |
| NEURO | System → Quest: Players and AI spend tabs (planner model and effort shown; NEURO 1b3dea3e). World tab not built yet. |
| Players | Nick only. Check players removed: `check-866329`, `check-bc3b9a`. |
| Backups | On pi5, run `~/bin/pull-piapps-dbs.sh` before any deploy (last: `quest-2026-12-07_0942.db`). |

## Nick's phase 4 decisions (locked 7 Dec 2026)
1. Arcs come from leads AND deeds, and are always offered (built in 4a).
2. **The nightly tick is rules plus 1 to 3 AI story moves per active region**, all engine-validated. Rules do the steady part: bands, raids, recovery, prices, roads getting dangerous. The planner reads the chronicle and proposes story moves: a lord hires the bandits you spared, an NPC dies of old wounds, a rival party clears your dungeon.
3. **"While you were away" is a DM-narrated recap with the plain list underneath.** The list alone when the budget is tight.
4. Arc clocks are mixed: some arcs carry deadlines, shown when offered (built in 4a).
5. **Opus 5.5 plans arcs and runs the tick** (the planner tier; changeable in NEURO).
6. Factions with per-adventurer standing (built in 4a).

## Phase 4b scope (spec section 10)
- **The nightly world tick.**
  - Runs once a night (my call: 04:00 UK time) and on demand from the admin.
  - Regions count as active when an adventurer was within one region of them in the last 7 days.
  - Turn 3b's lazy band, raid and news logic into the tick: do not build a second system.
  - Factions move here: holdings change hands, relations shift, and abandoned arcs get resolved (`arcs.outcome` is kept as data for this).
  - Tick changes are structured diffs, validated, applied, written to the chronicle and turned into news.
  - Pause at the monthly cap (spec 6.5).
- **Region snapshots and rollback.**
  - Take a snapshot before each tick.
  - My call for what rollback undoes: reverse *that tick's own diff* only, never players' actions since. Refuse, and name the conflicts, when a later change touched the same rows.
- **"While you were away".** On return after a gap, a recap of what changed near you, your arcs, and other players' deeds that touched you.
  - Public chronicle facts only, never another player's private kinds (4a review fix 4).
  - Engine wording in the list; the DM narrates on top.
- **The NEURO World tab** (spec 8).
  - The whole map made so far: the chart renderer, zoomable.
  - Pause and resume the living world, run a tick now, roll a region back.
  - Read-only faction view, building on `GET /admin/world/factions`.
  - NEURO needs authority-matrix rows for the new admin writes (house rule 3), an MCP inventory refresh (revert the VANTAGE half), and docs in `docs/features/platform.md`.

## Known gaps (fix where 4b touches them)
- Template pitch grammar: "Something has made a nest of Ruins of Ashbridge Abbey" (no article before a proper name, and "nest of a camp" reads oddly).
- `hold` beats are detected but no seed makes one. Standing does not yet change which NPCs will talk, beyond refusing talk effects when hostile. There are no faction patrols on the roads.
- DM calls cost ~40% more since 4a (the chronicle and faction context): measure the context size and trim if needed.
- From 3b: road merchants don't trade; happenings live in memory (lost on restart); band marches are straight lines; Pi 4 timings unmeasured; shared fights never tried with two real browsers.
- Remembering "nothing to offer" for the day means a trigger that becomes offerable later that day waits until tomorrow (fine for now).

## Process that worked (4a)
- **Build:** one builder agent on `phase-4a` with a precise brief. Then an independent read-only security review of the diff; it found 11 real issues, sent back to the same builder.
- **My checks:**
  - tests, typecheck, build and the styles test;
  - a migration rehearsal on a fresh copy of the live backup (count every table and index before and after, boot twice);
  - a local templates-only server in Claude in Chrome on **localhost only**, at desktop size and in a 390x844 iframe on the same origin;
  - live proof by SCRIPT: `scripts/deploy/arc-check.mjs` (arc offer, accept, Opus plan) and `live-check.mjs` (fight, DM, haggle).
- **After the checks:** remove the check players via the admin API, fast-forward `main`, and update the spec, README, this handoff and the memory note.
- **Hotfixes** go in a worktree on `main`. Remove it with `node C:/Users/NickW/.claude/hooks/safe-remove.js <path> --worktree`.
- **Lesson:** check model prices against the claude-api skill's `shared/models.md` before putting them in a brief. On 7 Dec my brief "fixed" the correct Opus cache price; Opus 5.5 cache reads are $0.20 per million.
