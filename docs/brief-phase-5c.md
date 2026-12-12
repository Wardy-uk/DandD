# Builder brief: Quest phase 5c (mysteries, the minimal world clock, Open questions)

For ONE builder agent. Written 12 Dec 2026. Everything marked as a decision was put to Nick one question at a time; do not reopen it. Lines marked "my call" are the brief writer's readings, told to Nick; follow them. If the code makes something impossible, stop and report instead of inventing a way round it.

## Ground rules

- Branch `mystery-5c` in `C:\Users\NickW\Claude\DandD-v2` (checked out, spec and mockup committed). Commit in logical steps. Do NOT push `main`, do NOT deploy, do NOT open a PR, do NOT touch pi5 or pi-apps: I review the diff and ship.
- No em dashes anywhere (code text, prompts, comments, docs, commit messages). British English. Plain words.
- Match the existing style: node:sqlite, type stripping, `src/rules` pure, `src/server` engine, `src/client` React. Read before you write.
- Done means `npm test && npm run typecheck && npm run build` all pass, plus "Report back".
- SPOILER RULE (Nick plays this mystery): no test, script, log line, admin route or report may print a real seed's hidden text (truths, secrets, clues, answers, harms' wording). Counts, ids, kinds, stage numbers and costs only. Fixtures in tests are invented and fine.

## Read first

1. `docs/quest-mystery-layer-spec.md`: "Mysteries (5c)" and "5c decisions" 1 to 7 are the requirements. "Time (5f)" for the clock (5c builds only the part decision 1 lists). "5b decisions" and "5b measured": 5c builds on them and must keep every 5b rule (structural separation, no truth on player knowledge, no prose comparison establishing truth, append-only facts).
2. The approved mockup: `docs/mockups/5c/` (Main.dc.html desktop, Phone-know.dc.html, Readout.dc.html). Match it.
3. Code: `src/server/knowledge.ts` (`secretsFor`: THE single gate for secrets; `SUBJECT_KINDS`; `panel`), `src/server/context.ts` (`threadLines` is the empty section 5c fills; `secretLines`; `buildScene`; `buildPublicScene` ~462 shows a secret at a shared table only if every member's scene holds it; `Pace`), `src/server/canon.ts` (`recordFact`, `noteKnowledge`), `src/server/dm.ts` (`exec` ~500, `toolCheck`, `sceneFact`, the mid-turn pace upgrade ~442, `narrateCall`), `src/ai/prompts.ts` (`DM_TOOLS`, strict vs non-strict), `src/ai/prompts-schema.test.ts` (the 16 union-typed parameters limit across strict tools), `src/server/arcs.ts` (`plan` ~968 is THE pattern for a planner-tier call with schema, validator, one retry, cap and budget checks; `planFoes`/`FoeRef` put a foe at a place), `src/server/npcs.ts` (`ensure` makes a settlement's NPCs on first need; `KEY_ROLES`), `src/server/worldtick.ts` (`candidates` ~505: the guardrails; the nightly run), `src/server/game.ts` (`hooks.enterRegion` and `checkRegion` ~1236: the first region is not reported, see 4; `tick` ~1051), `src/server/living.ts` (`shutReason` ~434), `src/server/db.ts` (migrations; schema is 10; `knowledge.source_kind` has a CHECK, so add columns, never new CHECK values), `src/client/game/knowledge.tsx`, `know.ts`, `GameScreen.tsx` (`Readout` ~615).
4. Tests to keep green and extend: `review3b.test.ts`, `review4a.test.ts`, `truth5b.test.ts`, `proof5b.test.ts`.
5. The claude-api skill's reference before writing the seed call: structured output schema limits (the 5b deploy broke on a limit fake-AI tests could not see; pin whatever limit applies in a test, as `prompts-schema.test.ts` does) and Opus 5.5 prices (`src/ai/pricing.ts` already has them: $4 in, $20 out per MTok).

## 1. The world clock (decision 1, hard boundary)

- One shared clock derived from real time, never moved by anything: game time = a fixed game epoch + (real now - a fixed real epoch) x 6 (1 game day per 4 real hours). Store both epochs in the database at migration (additive columns on `world`), so a restart never shifts the clock. My call: at migration, game time starts at day 1, 08:00.
- Phases (my call): dawn 05:00 to 07:00, day 07:00 to 18:00, dusk 18:00 to 20:00, night 20:00 to 05:00.
- One pure module (`src/rules/clock.ts` or similar): game time, hour:minute, phase, game day number, midnights between two real times. Unit-tested at the boundaries.
- DM scene: one line in the Scene section, e.g. "World time: 23:18, night (dark)". The DM never invents the time; the prompt says so.
- Client: the readout's location line gains " · 23:18 · Night" exactly as `docs/mockups/5c/Readout.dc.html` (time and phase in the brighter text colour). The client gets the epochs and speed once (with the world payload) and computes locally, refreshing about once a game minute (10 real seconds). No per-second server traffic.
- OUT of 5c, do not build: weather, action durations, "wait until", interruptions, shops or NPCs keeping hours, the debug view. Nothing else changes behaviour by time of day.

## 2. Data model (migration 11, additive only)

No table rebuilt, nothing dropped. Names are suggestions; the shape is the requirement.

- `mysteries`: `id`, `rx`, `ry`, `place_id` (the settlement), `owner_adv` (NULL: regional; reserved for 5e personal mysteries, decision 3, unused now), `status` ('active' | 'resolved'), `seeded_at`, `model`, `first_contact_at` (NULL until anyone walks into the hook), `resolved_at`, `resolved_by` (adventurer id), `seed` (the validated, engine-normalised seed as JSON: stages, routes, escalation, resolving condition, harms; prose lives in facts, not here, where it can).
- `mystery_attempts`: `id`, `rx`, `ry`, `at`, `attempt` (1 or 2), `ok`, `why` (validator reason codes, never seed prose), `cost_usd`. Feeds the admin count and the once-a-real-day retry.
- `mystery_threads`: the seed's questions. `id`, `mystery_id`, `idx`, `question` (player-facing wording), `answer_fact_id` (the world fact that answers it, hidden, at the stage that reveals it), related NPC ids and place ids (JSON).
- `mystery_progress`: per adventurer per mystery. `adventurer_id`, `mystery_id`, `stage` (0 = not met; 1 = the hook seen), `stage_at`, `first_contact_at`.
- `adventurer_threads`: per adventurer per thread. `adventurer_id`, `thread_id`, `opened_at`, `origin_place_id`, `status` ('open' | 'answered'), `answered_at`.
- `mystery_harms`: escalation steps applied. `id`, `mystery_id`, `step_idx`, `kind`, `target_ref`, `applied_at`, `undone_at`.
- `facts`: add `'thread'` (and keep room for `'item'`) to `SUBJECT_KINDS`; use the existing `mystery_id` and `stage` columns. A mystery fact at stage s becomes available to the DM of an adventurer who has reached stage s.
- `knowledge`: add `thread_id` (NULL; files a belief under a thread) and `via` (NULL or 'glimpse'). Keep the 5b schema test (no column name matching /true|truth|false|correct|real/) green.
- `npcs`: add `missing_since` and `missing_mystery` (NULL). A missing NPC is never "present", never in a player payload as present, and listed to the DM as missing.

## 3. The seed (decisions 2, 6, 7)

- ONE planner-tier call (Opus 5.5 by default, through `ai.call` like `Arcs.plan`), with a JSON schema, `maxTokens` about 16,000, recorded in the ledger as feature `mystery_seed`, respecting the AI cap and budget bands like every other call. Estimate ~$0.20 per attempt, worst ~$0.35: measure and report.
- The prompt gives engine facts and ids only, never any player's words: the region (name, theme, flavour band, danger), its settlements with ids (NEVER the start town: it is not offered), each candidate's existing NPCs (id, name, role; call `npcs.ensure` first so an undiscovered hamlet has its people), places nearby with ids, factions, species, and the fixed lists below. Generation guidance (not validated): 4 to 8 named NPCs, 3 to 8 threads, 4 to 6 stages, 1 or 2 hidden links to a wider mythology, the rest of the region stays sandbox.
- The seed returns: the chosen settlement id; new NPCs to add there (name, role `local` or `guard` only, a short trait); the hidden truths and secrets (each owned by a stage); the hook (what happens when someone first arrives, stage 1); the stages, each with 2 or more ROUTES after the first (decision: multiple routes, not a ladder); the threads (question, which stage's fact answers it, related NPC and place ids); clue facts (each findable at a stage, each tied to a thread); escalation steps; the resolving condition.
- Route conditions, from a FIXED engine list (all of one route must hold): `clue` (the adventurer holds a named clue fact, any status but contradicted), `place_phase` (the adventurer is at a place id during a phase), `trust` (an NPC's disposition to the adventurer at or above a level), `check` (a check of stat and optional skill, at a place or with an NPC, passed at or above a difficulty), `stage_event` (an escalation step has happened).
- Harms, from a FIXED engine list (decision 5): `npc_missing` (an NPC of the settlement, plus where they are held: a place id), `ward_fails` (a ward the seed declared at stage 1 as an engine canon fact; failing it supersedes that fact with an engine-made one), `place_shuts` (a place's services shut, through `shutReason`, which gains a mystery source beside raids), `danger_near` (a foe the engine puts at a place near the settlement, as arcs do).
- Escalation steps: `{ after: midnights N | game_days N after first contact, unless: any adventurer at stage K or more, harm }`.
- The resolving condition, from a FIXED engine list (decision 6, Nick: "a real world-state condition the engine can verify"): `check_at` (a check of stat and optional skill passed at or above a difficulty at a place), `defeat_at` (a seed foe the engine puts at a place when an adventurer reaches the final stage, defeated in a fight), `npc_returned` (a missing NPC brought back).
- VALIDATOR (engine, pure, unit-tested; reasons as codes): settlement exists in this region and is not the start town; every id real; every stage reachable from stage 1 (a route's clue facts are findable at an earlier stage, its places and NPCs exist); every secret owned by a stage; every stage after the first has at least two routes; every thread's answer fact exists and is at some stage; every harm and condition kind from the fixed lists; harms never target a protected NPC (the guardrails, 5); the resolving condition checkable; text cleaned with `cleanProse` and length-capped.
- Failure (decision 7): one retry with the validator's reason codes fed back; if that fails too, no mystery yet, a log line (codes only), an attempt row, and the region tries again at the next nightly run, at most once a real day.
- WHEN (decision 2 plus "seeded now"): a region with no active mystery is seeded when an adventurer enters it (the `enterRegion` hook), never twice in flight; the start region is seeded at boot if it has none (the hook does not fire for the region an adventurer starts in); after a resolution, the next nightly run may seed the region's next primary mystery. One primary active mystery per region at a time.
- Expansion "as people dig" (my call): in 5c this is the DM's `record_fact` inside the gated frame (canon about the mystery's NPCs and places, never contradicting secrets it has not been shown, which it cannot see anyway). No second Opus call.
- On success: insert the NPCs (`named_by` 'mystery'), the facts (hidden, `mystery_id`, `stage`), threads and the ward canon fact if any, in ONE transaction.

## 4. Gates, stages, threads (decision 4, spec "Mysteries (5c)" 3 and 4)

- `secretsFor(adv, subjects)` stays THE gate: hidden facts with no mystery as today; mystery facts only at stages the adventurer has reached. Nothing else may hand a mystery fact to a DM call or a payload. The shared-table rule stays (every member's scene must hold it).
- First contact: an adventurer arriving in the mystery's settlement (the existing arrival path) with progress 0 reaches stage 1: the hook goes into this turn's scene as a fenced, gated section, the turn is a BIG MOMENT (pace set by the engine), the threads tied to stage 1 open for them (origin place and time recorded). The mystery's `first_contact_at` is set by the first adventurer ever (escalation runs from it).
- Stage evaluation: the engine checks the adventurer's next stage's routes after each canon tool call, each check, each arrival and on the mystery tick. A stage reached in a DM turn upgrades that turn to BIG MOMENT (the existing mid-turn upgrade) and adds "STAGE REVEALED" with the newly available secrets to the scene for the rest of the turn. Threads tied to the new stage open.
- Checks (`toolCheck`): a check that matches a route's `check` condition here passes or fails as now. A FAILED one still moves: its result text tells the DM to give half a clue, a cost, or a mistaken impression noted with note_knowledge as 'suspected' (possibly wrong). A NATURAL 20 on any check at the mystery's settlement grants a GLIMPSE: one fact of the next stage goes to the DM for this turn only, as a vision or intuition; the engine records it for the adventurer as knowledge status 'suspected', `via` 'glimpse', `thread_id` set; it never advances the stage; the turn is a BIG MOMENT.
- Threads in the DM's scene: section 6, "Open threads touching this scene", lists this adventurer's open threads whose NPCs or places are here (or all of them when they are in the settlement), with thread ids and a short count of what they have found. The prompt tells the DM to file what the adventurer learns or guesses about a thread with `note_knowledge` (add an optional `thread` id field; note_knowledge is NOT strict, keep it so, check every field in canon.ts). A guess the player states is `status 'suspected', source 'hunch'`.
- Answering a thread: when the adventurer holds the thread's answer fact as 'known' (learned through the gate), the thread is 'answered'. The panel shows THEIR knowledge row's words (Nick's rule: what this adventurer learned, never a dump of the hidden truth).
- Clue facts: the DM may hand one over (note_knowledge with fact_id) only if `sceneFact` allows it, which it does exactly when the gate has given it to this scene: keep that true.
- Keep all gate and seed work out of the What now once-a-second tick. My call: a `mysteries.tick(now)` that does its work at most once a real minute.

## 5. Escalation (decision 5)

- ABSOLUTE guardrails, shared with the world tick (import, do not copy): never the start town's people, never a smith, healer, shopkeeper or board keeper anywhere, never an NPC an open arc still needs. The validator refuses a seed that targets one, and the applier re-checks at apply time (an arc may need that NPC by then) and skips the step if so.
- Steps run on world time only after `first_contact_at`, in order, at most ONE step per game day per mystery, never while the living world is paused, never after resolution. A step whose `unless` holds is skipped for good.
- Applying a step: the harm, an engine canon fact recording it (not hidden: the world changed), a chronicle line like other world changes, and a ws nudge. Adventurers who were not there learn nothing until they see it or hear of it (5b).
- A missing NPC is found when an adventurer at the stage that reveals where (or later) arrives at the place they are held: they return (engine), the harm is undone, canon fact recorded.

## 6. Resolution (decision 6)

- Resolved when an adventurer at the FINAL stage meets the resolving condition (or a table that includes one). Engine-evaluated after state changes; never declared by the DM, never read from prose.
- Then: status 'resolved'; reversible harms undone (missing NPCs return, shut places reopen, the danger foe goes); an engine canon fact recording the change, visible to all; escalation stops. Other adventurers keep their threads, stages and secrets and can still work it out by their own route. The resolver gets a BIG MOMENT turn.
- The region's next primary mystery may be seeded at the next nightly run (3).

## 7. DM prompt

- Mysteries happen: no Accept, no quest-giver framing. Use the hook and stage-revealed sections when present; never reveal what the gate has not given; a failed check still moves the story; never decide what the adventurer believes; file learnings and guesses under threads with note_knowledge.
- Keep the 5b pace and hand-back rules. Big moments only where the engine sets them (5b list plus stage revealed and glimpse, now wired).
- No new strict tool. If you add any tool, re-run the prompts-schema test and keep under the union limit.

## 8. Client: Open questions (mockup `docs/mockups/5c/`)

- An "Open questions" group at the TOP of What you know (decision 4): each thread's question; "Since <origin place> · <time>"; **Found** (their knowledge rows on the thread that are not contradicted and not guesses); **Went nowhere** (their rows on the thread with status 'contradicted', with what contradicted them: Nick's rule, ONLY what this adventurer ruled out through something they learned, never what the engine knows is false: a confidently held false lead stays under Found or Your guesses until they learn otherwise); **Your guesses** (their 'suspected' rows on the thread from a hunch or a glimpse; a glimpse reads "A glimpse"); empty guesses show "None yet. Tell the DM what you think and it is kept here."
- Answered threads stay in the group, muted, with "Answered · <time>" and the answer as THEY learned it.
- No per-line "new" markers. Thread changes count towards the existing "N new" badge.
- Payload: only this adventurer's threads and rows: no stage numbers, no route or gate data, no thread they have not opened, no answer they have not learned, no truth. Test it in the style of review4a.
- Phone and desktop, 44px targets, existing styles; extend `styles.test.ts` for new CSS blocks.

## 9. Admin (no story reading)

- `GET /admin/mysteries` on the admin API: per region: status, settlement id, stage count, thread count, harms applied (kinds and times), next escalation due (game and real time), adventurers per stage (counts), attempts and cost. NO prose.
- `POST /admin/mysteries/seed` with `rx`, `ry`: one seed attempt now for a region with no active mystery (counts against the cap like any other). For the live check.

## 10. Tests (fake AI, invented fixtures, the proof scenario as a fixture only)

- Clock: boundaries, phases, midnights, restart stability.
- Validator: each failure code, including a ladder (one route after stage 1), an orphan secret, an unreachable stage, the start town, a protected NPC targeted, an unknown harm or condition kind.
- Seeding: success inserts everything in one transaction; invalid then valid; invalid twice (no mystery, attempt rows, retried at the next nightly run, once a real day); capped budget (no call); never two in flight; start region at boot.
- Gating: an adventurer at stage 1 never gets stage 2 facts in any DM scene (normal, shared, narration, opening) or payload; a shared table shows only what every member holds; `sceneFact` refuses an ungated clue.
- Stages: each condition kind unlocks; two routes both work; big moment set on the turn; threads open.
- Checks: failed check text; natural 20 glimpse recorded as suspected via glimpse, no stage change, big moment.
- Escalation: injected clock across midnights; one step per game day; `unless` skips; guardrails at apply time; paused world; none before first contact or after resolution; missing NPC absent from present and payloads, then found.
- Resolution: each condition kind; harms undone; others keep their threads; a second adventurer inherits the changed world and none of the first's explanation.
- Panel: the two Nick rules (a false lead stays under Found until contradicted by something they learned; an answer shows their words only); empty guesses line; answered stays.
- Proof scenario (fixture): the rain-soaked village, the bell with no one in the tower, the wounded woman's warning, the reeds wearing faces, driven through hook, two routes to stage 2, a failed check, a natural 20, an escalation (someone missing), a resolution, and a second adventurer.

## Out of scope

5d (journal, scene panel, people, item lore), 5e (personal mysteries, unknowns, principles), 5f (weather, durations, wait until, NPC hours, debug view), mystery-made arcs (my call: concrete jobs from a mystery as arcs wait for a later step; told to Nick), a What now line for threads (my call: the panel covers it in 5c), Nick's older list. Do not start them.

## Report back

- What you built, file by file, and anything you could not do as written (with why).
- Test count before (604) and after; typecheck and build clean.
- PROMPT TOKENS (chars/4 estimate, no paid calls) on a COPY of the local backup named in your prompt, after running a FAKE seed into the copy so a mystery exists in The Sallow: Wardy where he stands (no mystery in reach), and Wardy placed in the mystery settlement at stage 1. Compare with 5b's ~8,038 normal turn. Targets: outside a mystery +3% or less; at the settlement +20% or less (trim hook and thread lines first). Say what you trimmed.
- The seed prompt's size and the seed schema's size, and your cost estimate per attempt.
- Migration 11 rehearsed on a copy of that backup: rows before and after, nothing else changed.
- A live-check script `scripts/deploy/mystery-check.mjs` in the style of `truth-check.mjs` (I run it, not you): see "Live acceptance" below; it prints numbers, ids and counts only (SPOILER RULE).

## Live acceptance (I run these after deploy; build so they can pass)

1. Seed: within 10 minutes of the deploy (boot seeding), The Sallow has one active mystery, in Duncote, Harewick or Wickthwaite (never Thornbridge); at most 2 attempts; cost per attempt logged and under $0.40; every stage after the first has 2 or more routes (from the admin route, counts only).
2. Clock: the readout shows the time and phase; it matches the clock formula to the minute; the DM scene carries the time line.
3. Hook: a check player walked to the mystery settlement gets a big-moment arrival reply (8 sentences or fewer) and at least 1 open thread in their Open questions.
4. Gating: on a copy of the post-deploy backup, the check player's built scene holds no mystery fact above their stage (script, fact ids by stage).
5. Play: within 10 directed turns at the settlement, at least one clue is filed under a thread (a Found line), and normal-turn replies stay within 5b's numbers (median 70 words or fewer).
6. Isolation: a second check player at the same place sees none of the first's threads or rows.
7. Escalation: the admin route shows the next step's due time after first contact (the steps themselves are proved by the clocked tests; days of real time are not waited for live).
8. Clean-up: check players removed; their first contact does not count as Nick's (my call: `first_contact_at` from a check player is reset before handover, so Nick's own arrival starts the escalation clock).
