# Handoff: Quest phase 5b (truth vs belief, the context builder, canon tools, shorter replies)

For the next Claude session on Quest. Start fresh. Written 12 Dec 2026 after 5a shipped.

## Read first, in this order

1. `docs/quest-mystery-layer-spec.md`: the whole design for phase 5 (5a to 5f), locked with Nick one question at a time on 11 Dec 2026. **5b is the section "Knowledge: world truth vs discovery (5b)"**. Read 5c too (Mysteries): 5b is its foundation, so the data model must be ready for clues, threads and stage-gated secrets even though 5c builds them.
2. The `quest-rebuild` memory note (Claude memory for the nuero project): process, deploy, gotchas, every earlier decision.
3. `scripts/deploy/README.md` (deploy recipe), `scripts/deploy/live-check.mjs` and `scripts/deploy/whatnow-check.mjs` (live proofs).
4. `docs/handoff-phase-5b.md` is the OLD "it's boring" handoff (done by 5a); its "Nick's list" at the end is still open (persist happenings and gather caps, recap card, address bar, world detail, balance), parked behind phase 5 unless Nick says otherwise.

## Where things are (verified 12 Dec 2026)

| What | State |
|---|---|
| Repo | Wardy-uk/DandD `main` = baf4c95 (PR #4, phase 5a, merged by Nick). Working clone `C:\Users\NickW\Claude\DandD-v2`. |
| Live | pi-apps `/quest/`, schema 9, deployed 11 Dec 20:21 from what is now `main`. 570 tests. |
| Players | Nick only (adventurer Wardy, id 3). Arc 4 (the Whispering Oak) is `done`. Test players removed. |
| Backups | pi5 `/mnt/data/backups/quest/` (latest before 5a: `quest-2026-12-11_2021.db`). |

## How Nick works (keep doing this)

- **Design questions first, ONE at a time, each with options A/B/C and a recommendation, before any code.** Nick often runs the answers past ChatGPT and pastes its tweaks back: take the good ones (they were all good on 11 Dec), push back where they break a locked decision (e.g. "actions advance the shared clock" broke the shared world; we fixed it with action duration). Record each answer in the spec and in the memory note as you go.
- Visual changes: a real-size mockup first (Design canvas artifact; the 5a one is https://claude.ai/artifact/24miAE3vEavEEhf53qUahb, boards copied into `docs/mockups/5a/`).
- No em dashes anywhere (code text, prompts, docs, commits). British English. Plain words.
- Ship: branch off `main` (sessions cannot push `main`: a hook refuses), one builder agent with a tight brief, review its diff yourself, `npm test && npm run typecheck && npm run build`, back up (`ssh pi5 '~/bin/pull-piapps-dbs.sh'`), deploy from the branch (README recipe), live-check by SCRIPT, remove check players, PR for Nick to merge. Never a test login in Nick's Chrome.
- Live checks need an invite: `ssh pi5`, read `QUEST_ADMIN_TOKEN` from `/mnt/data/nuero/backend/.env` without printing it, `POST http://100.83.97.46:3012/admin/invites` with header `X-Quest-Admin-Token`; remove players with `DELETE /admin/players/:id`.

## What 5b is (from the spec, summarised)

- ONE world truth and, separately, PER-ADVENTURER knowledge with a status per fact: known, suspected, rumour, NPC claim (who said it), contradicted, unresolved. Hidden truth never reaches a player and reaches the DM only where a gate allows.
- The separation is STRUCTURAL (separate tables and queries, with tests), never only a prompt rule. One adventurer resolving something gives another the changed world, never their explanation, clues, suspicions or journal.
- What is said aloud at a shared table becomes a "claim" fact for listeners ("Wardy said ..."), not truth.
- A context builder: every DM call gets sections built fresh, never the transcript: tone; adventurer; scene (place, light/time when 5f lands, who is present, visible threats, notable objects, the immediate situation); relevant NPCs (what they know of this adventurer); this adventurer's knowledge; open threads touching the scene (empty until 5c); recent events; SECRET DM FACTS fenced and gated; rules; the player's words. 5a already added WHAT NOW and engine bearings: keep them.
- Canon tools: the DM records what it establishes (new facts, NPC attitude changes, knowledge gained) by tool calls, never parsed from prose. Established canon is never overwritten; the engine refuses a contradiction.
- DM style: concise and interactive, sensory detail, real NPC dialogue, the consequence, a clear hand-back (not "What do you do?" every time); never decides the adventurer's significant actions, beliefs or words; failure moves the story; NPCs are individuals, not all helpful.
- Proof scenario (test data only, never in the engine): a lone traveller reaches a rain-soaked village where the bell rings with no one in the tower; a wounded woman warns that people vanish and sometimes return; something in the reeds wears familiar faces.

## What exists to build on (look before designing)

- `src/server/dm.ts` (1,533 lines): `sceneText(a, members, npcId, lean)` at ~822 builds the DM's scene today; `scene()` at ~1293 runs arrival scenes; DM tools `DM_TOOLS` (~405, ~1405) incl. talk_effect, rest, drink_potion, gather, turn_in_job, move_to; `historyLine`, `quoteInput` (prompt-injection fencing), `rumourArea`.
- `src/ai/prompts.ts` (246 lines): the DM system prompt and the "never name an unfound place" rule.
- `src/server/chronicle.ts` + `src/rules/chronicle.ts`: the chronicle (what the DM remembers).
- Tables already per adventurer: `leads_heard` (adventurer heard lead, from_npc), `npc_relations` (disposition -3..3, notes JSON, last_met), `adventurer_visits`, `standing`, `arc_members`. World-level: `leads`, `npcs`, `region_lore`, `world_events`, `story_lines`, `arc_beats`.
- Earlier security fixes to keep: cross-player prompt injection via shared history, private facts and AI arc text crossing players, AI faction names leaking unfound place names (tests in review3b/review4a).

## Design questions to ask Nick FIRST (one at a time; my recommendation first)

1. **Who may create a fact?** A: the DM freely creates facts through a `record_fact` tool (subject: an NPC, place, item or later a thread; text; for whom it is known and with what status), the engine validates refs, stores, and refuses contradictions of canon; B: only the engine creates facts, the DM only narrates; C: free text notes like today's npc_relations notes. Recommend A (the GPT campaign worked because the DM invented freely and then stuck to it).
2. **What happens to today's leads and NPC notes?** A: migrate `leads_heard` into knowledge as rumours (from that NPC) and NPC notes into facts, so one system remains; B: leave them, new system only for new facts. Recommend A (one source per rule).
3. **Can Nick see his knowledge in 5b, or wait for the 5d journal?** A: a plain "What you know" panel now (list grouped by status), the journal replaces it in 5d; B: invisible until 5d. Recommend A: it is the only way to test truth vs belief by playing.
4. **Reply length.** A: about 60 to 120 words normally, longer only for a reveal or an arrival; B: let the DM judge; C: a hard cap. Recommend A as a prompt target with the engine trimming nothing.
5. **When the DM tries to break canon**: A: the engine refuses the tool call and the DM must narrate around it (the player sees nothing); B: allow, flag in a log for Nick. Recommend A.
6. **Mistaken impressions** (5c needs them): may a "suspected" fact be FALSE in the world truth? A: yes, stored with a hidden truth flag the player never sees, the journal says "you suspect"; B: suspected facts are always true but incomplete. Recommend A (the GPT campaign's best moments were reinterpretations).

Ask them in that order; stop after each answer; record answers in the spec under 5b and in the memory note. Then brief one builder (branch e.g. `truth-5b` off `main`), with the proof scenario as a test fixture.

## Gotchas

- `.gitattributes` forces LF for `*.sh` (the deploy script refused CRLF once). Windows warns about CRLF for other files: harmless.
- Schema is 9; migrations must be additive or rehearsed on a live backup copy (see db.test.ts migration tests).
- What now is recomputed about once a second per online adventurer, sent only on change: keep the context builder's work out of that tick.
- The DM budget: about 0.9 US cents per DM call (4a). The context builder must not blow it up: measure prompt tokens before and after on a real scene and write the numbers in the spec.
- Gather caps and open happenings are still in memory (reset on restart): from the old list, not fixed yet.
