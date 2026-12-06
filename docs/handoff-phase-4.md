# Handoff: Quest v2 phase 4, "Arcs and a living world" (written 6 Dec 2026)

For the next Claude session. Nick will say "start Quest phase 4". Read this, then `docs/quest-v2-spec.md` (sections 6.2-6.4, 6.6, 6.7, 8, 10), `README.md`, `scripts/deploy/README.md`, and the `quest-rebuild` memory note. Ask Nick the open design questions one at a time before any code.

## Where things are (verified 6 Dec 2026, ~21:20)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD `main` = phase 3b (merged from `phase-3b`). Working copy `C:\Users\NickW\Claude\DandD-v2`. |
| Live | pi-apps `/quest/`, schema 5, deployed 21:17. AI on (DM Sonnet 5.5, routine Haiku 5.5, cap £30). First boot added 142 sites to the stored world (308 ms on the Pi), 0 left out. |
| World now | Two goblin bands marching: the Burnt Rabble on Brackcote (ETA 7 Dec ~18:00), the Weeping Rabble on Stoneend (ETA 7 Dec ~23:30). |
| Players | Nick only. All check players removed (usernames reserved). |
| NEURO | System → Quest: Players + AI spend tabs; watchdog warns on unreachable / ≥90% of cap. World tab not built yet (phase 4). |
| Backups | `~/bin/pull-piapps-dbs.sh` on pi5 before any deploy (last: `quest-2026-12-06_2117.db`). |

## Phase 3b as built (details in spec 6.7 and README)
~3.2x places (10 site kinds, hamlets with trader + notice board), visible roamers with temperaments by kind (chase / flee / guard / ignore-unless-close) replacing the invisible encounter roll, spotting with Stealth/Notice/Ranger tracks, road folk you can hail, five kinds of road happenings opening DM scenes (fast tier, templates at the cap), monster bands marching on hamlets over 1-3 days, raids that scar then recover (40% of a hamlet's people die, services shut 10 days, revenge jobs), daily news from real events. Measured: places in sight per 1,000 tiles 2.3-2.9 → 7.3-7.5; hostile contacts 2.5-3.2 per 1,000 tiles; a roamer in view on 62-69% of samples; tick 1.05 ms with 10 adventurers + 60 roamers on the laptop (Pi 4 not measured).

Review fixes in 3b: offline adventurers and anyone in settlement grounds are never pulled into fights; a band is fought once and gone when broken/raided; undiscovered places never named or located to a client; site finds once per player and guarded caches only after the guardian; one job per target per player; road-folk rewards one a day; news rewording on stable text, 30/day; hail checks range first.

## Known gaps
- The DM sometimes asks for an Easy check on a haggle and then narrates rules-talk ("too easy to count for a discount"): tell it in the prompt that discounts and bluffs need Normal or harder, and never to mention mechanics in prose.
- Road merchants don't trade; road folk can't be attacked; happenings are in memory (lost on restart); band marches are straight lines; `world_events` never pruned.
- Pi 4 timings unmeasured; shared fights never tried with two real browsers; stair-stepped roads; chunk cache never evicted.
- Item lore stored but not shown; NPC names on zoom/select, not hover.

## Phase 4 scope (spec section 10)
Chronicle memory, arcs (offered from leads, up to 3 per adventurer, shared by a group), the nightly world tick with region snapshots and rollback, news and "while you were away", and the World tab in NEURO (whole map so far, pause/resume the living world, run a tick, roll back a region). 3b already built news and bands lazily; phase 4 should turn that into the tick rather than build a second system.

## Process that worked
One builder agent per phase on its own branch (no push/deploy); an independent read-only security review of the diff; I verify: tests, typecheck, build, a migration rehearsal on a copy of the latest live backup (count every table before/after, boot twice), a local templates-only server in a real browser at desktop size and in a 390x844 frame, including a real fight. Deploy with the recipe, prove it with `live-check.mjs` (a script, NEVER a test login through Claude in Chrome: that is Nick's own browser and it replaced his Quest session on 6 Dec), remove the check players, fast-forward `main`, update spec, README, the next handoff and the memory note. After any CSS merge conflict, run `src/client/styles.test.ts` and look at both widths.
