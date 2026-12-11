# Handoff: Quest after 11 Dec 2026 (phase 5 and the "it's boring" problem)

For the next Claude session on Quest. Read `docs/handoff-phase-5.md` (7 Dec), `docs/quest-v2-spec.md` 6.9 and 10, `scripts/deploy/README.md` and the `quest-rebuild` memory note first. Nick's rule for new features: **ask the design questions first, one at a time, with a recommendation, before any code.** Visual changes: a real-size mockup first.

## Where things are (verified 11 Dec 2026, ~19:10)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD `main` = 0e22008 (PR #3 merged; it contains PR #2). Only `main` exists on GitHub; all old branches deleted. |
| Live | pi-apps `/quest/`, schema 8, deployed 16:17 from what is now `main`. |
| New today | Play inside NEURO (LIFE → Quest, play tickets); resizable "While you were away" card; real gathering (button, `POST /adventurers/:id/gather`, DM tool `gather`, caps 3/region and 6/day **in memory**); `talk_effect turn_in_job` (hand a job to an NPC in the paying town); DM prompt rule "nothing changes hands without a tool"; admin `POST /admin/adventurers/:id/jobs/:takenId/credit` (used once: adventurer 3, taken job 1, 19 gold / 31 XP). |
| Nightly tick | Every night 04:00 since 8 Dec, all `done`, about $0.07 to $0.09 each. |
| Process | Sessions cannot push Quest `main` (a hook refuses): work on a branch, deploy from it, open a PR, Nick merges. **Before deploying a branch, merge in any branch that is live but not yet on main**, or the deploy rolls it back. Back up first (`~/bin/pull-piapps-dbs.sh` on pi5). |

## Do this first: "it's boring, there are no obvious things to do" (Nick, 11 Dec, angry)

Live case, verified in the DB: Wardy (adventurer 3) stands at (57,87), one tile from **The Whispering Oak** (`0_0_5`, landmark, (56,86)). He typed "go to the whispering oak", then "I pray for inspiration" twice, and nothing happened.

Root causes found:
1. **The quest exists but is hidden behind an offer he never saw.** The oak's lead (lead 3, heard at the Osric Ring) created **arc 4 "Recover what lies hidden at The Whispering Oak", status `offered`**, expiring 14 Dec 16:45. Until he presses Accept in the Arcs panel, arriving at the oak does nothing. Neither the story nor the DM told him an offer was waiting. (Earlier arcs 2 and 3 went `expired` and `declined`: offers are being missed.)
2. **The DM contradicted itself on direction:** line 87 "the Whispering Oak stands south of you", line 89 (same spot) "north-west of you". The oak is north-west. Check what the scene gives the DM for lead and arc targets (`dm.ts` ~914-930 lists leads as text only, no direction or distance) and give it bearing + tiles from the engine so it cannot guess.
3. **Nothing tells the player what they can do.** The DM ends on mood, not on a concrete next step, and the screen has no "what now" list.

4. **The arcs themselves are thin (Nick, 11 Dec, after playing arc 4 to the end: "that was it?????").** Arc 4 was the `recover` template in `src/rules/arcs.ts` (~265-285): talk to Elga → `find` at the oak, **completed automatically on arrival** (no search, no check, no guardian, nothing at risk) → a `choice` whose two options both had **empty effects** (meaningless) → `deliver` to Hild. Danger 1, no fight anywhere. The lead's own hook ("dead children calling from the oak after dark") was never used: no night, no ghost, no rats' nest, nothing at the tree. Opus wrote good flavour text on top of a skeleton with no play in it. Every template needs looking at with this eye: a find that needs a search (check, time, maybe a guardian or something waiting), choices whose options change something real, at least one moment of danger or cost, and the lead's promise paid off.

Candidate fixes (ask Nick, one question at a time, recommend one):
- Arcs with real play: searching takes an action and a check, the place has something there (a guardian, a haunting, a trap, a rival), choices carry real consequences, and the lead's hook shapes what is waiting.
- Arc offers surface where he is looking: a card in the story with Accept / Not now, the DM mentions a waiting offer, and arriving at an offered arc's target asks there and then.
- A short "What now?" list from engine state (the current arc step with a Go button, jobs ready to hand in, an unexplored site near by, monsters near by, gather here), and the DM ends each reply on one of those.
- Directions and distances for every place the DM may mention come from the engine.

(Arc 4 was accepted and finished at about 19:10 on 11 Dec, so it is no longer waiting.)

## Then: Nick's list (11 Dec), in the order recommended

1. **Things that reset on restart:** open happenings and the gathering caps live in memory; every deploy clears them. Persist them (schema 9).
2. **Recap card:** the narration is not added to the story log, and recap lines repeat news already read in town.
3. **Keep dandd.nickward.co.uk in the address bar** (Netlify proxy + WebSocket ticket, about an hour; parked "later").
4. **World detail:** faction patrols and merchants on the roads; war bands march in straight lines; no arc seed uses the `hold` step; empty regions cannot be regenerated (spec 8).
5. **Phase 5 polish (Nick's call):** tile art, optional sound, a balance pass from real play (XP, gold, monster difficulty, encounter rate).
6. **Never tried live:** two real browsers in one fight; the Gather button and NPC hand-in in a real session.
