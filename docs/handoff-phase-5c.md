# Handoff: Quest phase 5c (mysteries)

For the next Claude session on Quest. Start fresh. Written 12 Dec 2026 after 5b shipped and merged.

## Read first, in this order

1. `docs/quest-mystery-layer-spec.md`: the whole phase 5 design. **5c is "Mysteries (5c)"**, decisions 1 to 4 plus ambiguous truth and the open thread record, all locked on 11 Dec 2026. Read "Time (5f)" too: gates and escalation run on world time. Read "5b decisions" and "5b measured": 5c builds on them.
2. The `quest-rebuild` memory note (Claude memory for the nuero project): process, deploy, gotchas, every earlier decision.
3. `docs/brief-phase-5b.md`: the shape of a good builder brief here; reuse it.
4. `scripts/deploy/README.md`, `scripts/deploy/truth-check.mjs` (the 5b live proof).
5. `docs/handoff-phase-5b.md` "Nick's list" is still parked behind phase 5 (persist happenings and gather caps, recap card, address bar, world detail, balance).

## Where things are (verified 12 Dec 2026)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD `main` = af60ce5 (PR #5, phase 5b, merged by Nick). Working clone `C:\Users\NickW\Claude\DandD-v2`, branch `mystery-5c` for this handoff. |
| Live | pi-apps `/quest/`, schema 10, deployed 12 Dec 09:44 from 0b0ce77 (= `main` minus a 6-line spec note). 604 tests. |
| Players | Nick only (Wardy, adventurer 3). Check players removed. |
| Backups | pi5 `/mnt/data/backups/quest/` (latest before 5b: `quest-2026-12-12_0927.db`). |

## What 5b left ready for 5c

- `facts` has `stage` and `mystery_id` (unused) and its subject CHECK already allows `thread` and `item`; the engine accepts only npc, place, faction, arc today (`SUBJECT_KINDS` in `src/server/knowledge.ts`).
- `Knowledge.secretsFor(adv, subjects)` is THE single gate for secrets: 5c narrows it by mystery stage. At a shared table a secret shows only if every member's scene holds it (`buildPublicScene`, `context.ts`).
- The context builder has an empty "Open threads touching this scene" section (`threadLines` in `context.ts`).
- Pace `big` is reserved for "a mystery stage revealed" and "a natural-20 glimpse"; wire them.
- `note_knowledge` takes a fact by id only if this scene could show it (`DungeonMaster.sceneFact`): keep that true for thread and stage facts.

## How Nick works (keep doing this)

- **Design questions first, ONE at a time, options A/B/C with a recommendation, before any code.** Nick often runs answers past ChatGPT and pastes its tweaks back: take the good ones, push back where they break a locked decision. Record each answer in the spec ("5c decisions") and in the memory note as you go.
- Visual changes: a real-size mockup (Design canvas artifact) approved before the builder brief; boards copied into `docs/mockups/5c/`.
- No em dashes anywhere. British English. Plain words.
- Ship: one builder agent with a tight brief; review its diff yourself; `npm test && npm run typecheck && npm run build`; back up (`ssh pi5 '~/bin/pull-piapps-dbs.sh'`); rehearse the migration on that backup; deploy from the branch; live-check BY SCRIPT; remove check players; PR for Nick to merge. Sessions cannot push `main`. Never a test login in Nick's Chrome.

## Lessons from 5b (do not repeat)

- **Fake-AI tests cannot see API schema limits.** The first 5b deploy broke every DM call: at most 16 union-typed parameters across ALL strict tools. `src/ai/prompts-schema.test.ts` now pins it. New tools with many nullable fields: make them non-strict and validate in the engine.
- **Prompt compliance is only proved live.** 5b's first working build made replies longer and never called the new tools; a tuning pass fixed both. Every 5c behaviour that depends on the model (seeding, hints, stage reveals) needs a live acceptance check with numbers, written as criteria before the build.
- Deploying `pi-apps-update.sh` keeps only ONE previous code folder (`quest.prev`); a second deploy overwrites the good rollback. Keep the last good tarball until a deploy is proved.

## Design questions to ask Nick FIRST (one at a time; my recommendation first)

1. **The clock: pull it forward into 5c?** Gates ("at night", "the third midnight") and escalation need world time, which the spec put in 5f. A: a minimal shared clock now (1 game day per 4 real hours, day and night, the "Place · 23:18 · Night" line), weather and the rest stay in 5f; B: 5c gates only on clues, trust, checks and events, with time gates switched on in 5f; C: all of 5f now. Recommend A (the spec already expected it, and escalation is the thing that makes a mystery happen without you).
2. **Where the first mystery sits.** The start region is already explored. A: Opus picks one EXISTING settlement there and builds on its real NPCs (engine validates the shape); B: the engine places a new hamlet for it; C: Nick picks the settlement. Recommend A (real NPCs Wardy has met give it roots).
3. **Personal mysteries now or in 5e?** They come from an adventurer's unknowns, which are 5e. A: regional only in 5c, personal in 5e; B: both now. Recommend A.
4. **Seeing threads before the 5d journal.** A: an "Open questions" group in What you know (question, what you have found, your guesses), the journal replaces it; B: invisible until 5d, the DM carries them. Recommend A (same reason as 5b's panel: it is the only way to test by playing); mockup first.
5. **What escalation may do.** A: the existing story-move guardrails (never kill the start town's NPCs or any settlement's smith, healer, shopkeeper or board keeper; deaths stay rare and remembered), plus mystery-specific harms (a villager vanishes, a ward fails, a place shuts); B: anything the seed says. Recommend A.
6. **When is a regional mystery resolved, and by whom?** A: when any adventurer reaches the final stage AND does the resolving act the seed defines (engine-recorded); the world changes for everyone, the explanation stays with them; B: final stage reached is enough. Recommend A.
7. **Seeding cost and failure.** A: one Opus seed per region, capped (state the cents), validated by the engine (every stage reachable, every secret owned by a stage, at least two routes for each stage after the first); on failure one retry, then no mystery and a log line; B: retry until valid. Recommend A.

Ask them in that order; stop after each answer; record answers in the spec under "5c decisions" and in the memory note. Then mockup (if Q4 is A), then the builder brief with live acceptance criteria, then one builder.

## Gotchas

- Schema is 10; migrations additive or rehearsed on a live backup copy (the 5b rehearsal script pattern is in the 5b PR description).
- What now is recomputed about once a second per online adventurer: keep seeding, gating and escalation out of that tick.
- The DM budget: a normal DM turn is ~8,000 prompt tokens (5b measured). Stage secrets and thread lines will grow the uncached scene: measure before and after.
- Known from 5b: a "who is here?" look-around can still run long (113 words); Nick may want the engine to answer it as a compact list.
