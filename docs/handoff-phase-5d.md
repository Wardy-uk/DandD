# Handoff: Quest phase 5d (scene panel, journal, people, item lore)

For the next Claude session on Quest. Start fresh. Written 12 Dec 2026 after 5c shipped and Nick merged it.

## Read first, in this order

1. `docs/quest-mystery-layer-spec.md`: the whole phase 5 design. **5d is "Scene panel, Journal, People, item lore"** in the build order. Read "5b decisions" and "5c decisions" in full: 5d replaces the 5b "What you know" panel and the 5c "Open questions" group, so every rule in them carries over (truth vs belief, no truth on player knowledge, "Went nowhere" only what this adventurer ruled out, answers as they learned them, glimpses never in the fact's words). "Still to ask Nick" lists the 5d questions he expected.
2. The `quest-rebuild` memory note (Claude memory for the nuero project): process, deploy, gotchas, every earlier decision.
3. `docs/brief-phase-5c.md`: the shape of a good builder brief here, including the SPOILER RULE and live acceptance criteria with numbers; reuse it.
4. `scripts/deploy/README.md`, `scripts/deploy/mystery-check.mjs` (the 5c live proof, counts only).
5. `docs/mockups/5b/` and `docs/mockups/5c/`: the panels 5d replaces.
6. `docs/handoff-phase-5b.md` "Nick's list" is still parked behind phase 5 (persist happenings and gather caps, recap card, address bar, world detail, balance).

## Where things are (verified 12 Dec 2026)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD `main` = 1778ccb: PR #6 (phase 5c), PR #7 (fight HUD clarity: End turn beside the turn line, spent actions hidden, rare actions folded) and PR #8 (seed prompt tightened), all merged by Nick. This handoff is on branch `journal-5d` (from 1778ccb), in the worktree `C:\Users\NickW\Claude\DandD-5d`; the usual clone `C:\Users\NickW\Claude\DandD-v2` is on `main` at 1778ccb. |
| Live | pi-apps `/quest/`, schema 11, deployed 12 Dec 13:46 from `main` 1778ccb (5c, the fight HUD and the seed prompt; client bundle `index-Ca4kqHZE.js`, unchanged since 12:12). 632 tests. Backup before it: `quest-2026-12-12_1346.db`. |
| Mysteries | Mystery 1 in Duncote (`0_0_s1`), 5 stages, 4 threads, 2 escalation steps; first contact EMPTY (reset after the check players): Wardy's first arrival in Duncote starts its escalation clock. Mystery 2 in `0_-1_s1` (region 0,-1, north), seeded at 11:44 when an adventurer first entered that region. |
| Players | Nick only (Wardy, adventurer 3). Check players 18 to 20 removed. |
| Backups | pi5 `/mnt/data/backups/quest/`: `quest-2026-12-12_1133.db` (before 5c), `_1140.db` (before the fix redeploy). |

## FIRST: what did Nick find in Duncote?

5c is only proved by script. Before the design questions, ask Nick (one question) whether he has played Wardy into Duncote and how it felt: did the hook land, did Open questions fill, were replies the right length, did anything leak or read like a quest log. His answer may reorder 5d or add fixes first. SPOILER RULE: never read the seed's text, the DM's lines or the threads to "check" for him; counts, ids and his own words only (the 5f debug view question is still open).

## What 5c left ready for 5d

- `Knowledge.panel(advId)` returns `lines` (status groups) and `threads` (Open questions: found, nowhere, guesses, answered); `src/client/game/knowledge.tsx` renders both. The journal replaces this panel; keep the payload rules (own rows only, no ids beyond the panel's, no stage or route data).
- `facts.subject_kind` CHECK already allows `'item'`; `SUBJECT_KINDS` in `knowledge.ts` does not yet (add it for item lore). Items live in `items` (AUTOINCREMENT ids, `base`, `rarity`, `props`).
- `mystery_threads` carry related NPC and place ids: the links from a question to People and Places.
- NPC memory facts (`kind 'memory'`, about an adventurer) are what an NPC keeps about the ADVENTURER: DM context only, never the player's journal. A People page is built from the PLAYER'S knowledge about NPCs, not from NPC memories.
- Missing NPCs (`npcs.missing_since`), dead NPCs (`alive = 0`): the player sees them as missing or dead only once THEY know it (a knowledge row), never from the engine field.
- The world clock (`src/rules/clock.ts`, `game.gameNow`, `clockView` in the world payload): journal times can be in world time now (question 7).
- `context.ts` builds the DM scene in sections; a player-facing scene panel must be built from the PUBLIC side only (what anyone standing there sees), never from `buildScene`'s secrets.

## How Nick works (keep doing this)

- **Design questions first, ONE at a time, options A/B/C with a recommendation, before any code.** Nick often runs answers past ChatGPT and pastes its tweaks back: take the good ones, push back where they break a locked decision. Record each answer in the spec ("5d decisions") and in the memory note as you go.
- Visual changes: a real-size mockup (Design canvas artifact, desktop AND phone) approved before the builder brief; boards copied into `docs/mockups/5d/`. Nick approved 5c's mockup with two rules attached: expect rules with approvals and write them into the spec and brief.
- No em dashes anywhere. British English. Plain words.
- Ship: one builder agent with a tight brief; review its diff yourself (read the gate and payload code, do not trust the report); `npm test && npm run typecheck && npm run build`; back up (`ssh pi5 '~/bin/pull-piapps-dbs.sh'`); rehearse the migration on that backup; deploy from the branch; live-check BY SCRIPT; remove check players; PR for Nick to merge. Sessions cannot push `main`. Never a test login in Nick's Chrome.

## Lessons from 5c (do not repeat)

- **A validator limit the model must meet goes in the prompt as an exact number.** The first live seed was refused for keys over 12 characters while the prompt only said "short", costing a paid retry. Test a value at the limit.
- **Admin API auth** is the header `x-quest-admin-token` (not a Bearer token): read the token on pi5 from `/mnt/data/nuero/backend/.env` into a variable, never print it.
- **Deploy tarball:** build it with a relative path in the repo (`tar czf quest-update.tgz ...`); a `C:\...` path (such as `$TEMP`) makes Git Bash tar treat `C:` as a remote host. Delete the tarball after.
- **Invites:** `POST /admin/invites` returns the token inside `link`, not as a field. A failed parse still CREATES the invites: list them afterwards (`GET /admin/invites`, note) and revoke stray open ones (`DELETE /admin/invites/:id`).
- **Check players leave traces:** their mystery progress rows stay counted in the admin "adventurers per stage" (cosmetic), and their first contact starts escalation unless reset (`node scripts/deploy/mystery-check.mjs recount <id>` after removing them).
- **After a builder edits through a script, scan for control bytes and CRLF** (one put raw bytes into `mysteries.ts`; it caught and fixed them itself).
- **Check `git status` and the branch before working**: during the 5c session the usual clone was switched to another branch (the fight HUD work, since merged as PR #7). Several sessions share that clone; use a worktree off `origin/main` for phase work.
- From 5b, still true: fake-AI tests cannot see API schema limits; prompt compliance is only proved live, with numbers; `pi-apps-update.sh` keeps ONE previous code folder.

## Design questions to ask Nick (one at a time; my recommendation first)

1. **The scene panel: what and where.** 5a made What now the DOMINANT block (decision 9), so the scene must not compete with it. A: a compact two-line "Here" strip under the readout (place · time · phase; who is here, any visible threat, one notable thing), tap to expand; phone: inside the sheet handle; B: a card over the map; C: no scene panel, fold it into the readout and What now. Recommend A.
2. **Journal shape.** A: one Journal panel replacing What you know, sections Questions (5c's Open questions), People, Places, Things, and Notes (5b's status groups), Questions first; B: separate panels per section; C: one chronological diary. Recommend A.
3. **Can the player change the journal?** A: annotate only: their own short notes on any entry and an "I doubt this / I'm sure of this" mark, recorded as THEIR stance (never touching truth); generated text never editable; notes reach the DM fenced as player words and capped; B: free edit; C: read only. Recommend A. (Injection: notes are player text and must go through `quoteInput` like everything typed.)
4. **Ambiguous truth: should the journal ask what they believe** when two of their accounts conflict (spec "Mysteries" bullet)? A: no prompt in the journal: guesses stay conversational (Nick praised "Tell the DM what you think" in 5c) and the DM may ask in character; B: a "Which do you believe?" choice on conflicting pairs. Recommend A.
5. **People: who and what.** A: every NPC this adventurer has met or heard of, with only what THEY know (their beliefs about the person, how the person seemed towards them in words, last seen where and when as they saw it; dead or missing only once they know it), linked to the Questions they touch; B: also engine truth such as alive or dead. Recommend A (truth vs belief).
6. **Item lore.** A: items can carry lore facts (subject 'item'): the DM records them with `record_fact` on an item the adventurer holds or sees, rare and legendary items get one engine line at creation, a mystery seed may name a key item; shown in the item's detail and the journal's Things, as the adventurer learned it; B: DM free text only; C: leave item lore for later. Recommend A, kept small.
7. **Times in the journal.** A: world time first ("Day 3, 23:18"), real time quietly second ("2 h ago"); B: real UK time only, as 5b. Recommend A (the clock is the story's time now).

Ask them in that order; stop after each answer; record answers in the spec under "5d decisions" and in the memory note. Then the mockup (desktop + phone, at real size), then the builder brief with live acceptance criteria, then one builder.

## Gotchas

- Schema is 11; migrations additive or rehearsed on a live backup copy (`rehearse.ts` pattern: copy, open, `migrate`, compare row counts and column content).
- What now is recomputed about once a second per online adventurer: keep journal and scene building out of that tick.
- DM budget: a normal DM turn is ~8,700 prompt tokens by the 5c builder's method (tool JSON counted in full; 5b's ~8,038 was a different count). The journal is player-side; if annotations reach the DM, measure before and after.
- **Both live seeds were refused on the first attempt** (mystery 1: keys over 12 characters, fixed in 2186a70; mystery 2: `unknown_npc@hook`) and passed on the retry, about $0.10 a refusal. PR #8 (deployed 13:46) then made the prompt state every ref form and hard limit the validator checks, and the validator accept a bare known place id (the likely `unknown_npc@hook` cause: the settlement listed by bare id; raw responses are not stored, so it is inferred). **Watch the next seed** (the first time anyone enters a new region): `GET /admin/mysteries` gives each region's `attempts` (count, ok, cost, recent codes). If it is still refused first time, tighten where the codes point (codes and counts only, SPOILER RULE).
- Open from 5c, not done (Nick knows): arcs made from a mystery's concrete jobs, a What now line for threads, a second Opus "expansion" call. Not 5d unless Nick asks.
- Known from 5b: a "who is here?" look-around can still run long; the scene panel (question 1) may answer it on screen instead.
