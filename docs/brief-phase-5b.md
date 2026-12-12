# Builder brief: Quest phase 5b (truth vs belief, context builder, canon tools, reply shape, What you know)

For ONE builder agent. Written 12 Dec 2026. Everything here was decided with Nick one question at a time; do not reopen a decision. If the code makes a decision impossible, stop and report instead of inventing a way round it.

## Ground rules

- Branch `truth-5b` in `C:\Users\NickW\Claude\DandD-v2` (already checked out, spec committed). Commit in logical steps. Do NOT push `main`, do NOT deploy, do NOT open a PR: I review the diff and ship.
- No em dashes anywhere (code text, prompts, comments, docs, commit messages). British English. Plain words.
- Match the existing style: node:sqlite, type stripping, `src/rules` pure, `src/server` engine, `src/client` React. Read before you write.
- Done means `npm test && npm run typecheck && npm run build` all pass, plus the measurements in "Report back".

## Read first

1. `docs/quest-mystery-layer-spec.md`, section "Knowledge: world truth vs discovery (5b)" and its "5b decisions" 1 to 7. They are the requirements. Read "Mysteries (5c)" too: the data model must leave room for threads, stages and stage-gated secrets, but 5c builds none of them.
2. The approved mockup: `docs/mockups/5b/` (Main.dc.html desktop, Phone-know.dc.html, Phone-entry.dc.html). Match it.
3. Code: `src/server/dm.ts` (`sceneText` ~822, `publicSceneText` ~1348, `turn` ~365, `exec` ~438, `toolRemember` ~726, `leadsOf` ~1081), `src/ai/prompts.ts` (DM system prompt, `DM_TOOLS`, `BREVITY`), `src/server/whatnow.ts` (`contextFor` ~360), `src/server/npcs.ts` (relations, notes, `remember`), `src/server/chronicle.ts`, `src/server/snapshot.ts` (~192 uses `leads_heard` for rollback conflicts), `src/server/db.ts` (migrations; schema is 9), `src/server/routes-game.ts` (the arcs routes are the pattern for new routes), `src/server/routes-admin.ts`, `src/client/game/arcs.tsx` and `GameScreen.tsx` (panel switching).
4. Existing security tests you must keep green and extend: `review3b.test.ts`, `review4a.test.ts` (cross-player injection, private facts crossing players, unfound place names leaking).

## 1. Data model (migration 10, additive only)

No table rebuilt, nothing dropped. Old columns and tables stay, unused where replaced.

- `facts`: WORLD TRUTH. `id`, `kind` ('canon' | 'memory'), `subject_kind` ('npc' | 'place' | 'faction' | 'arc'; leave the CHECK open to add 'thread' and 'item' in 5c), `subject_ref`, `about_adv` (NULL, or the adventurer an NPC memory is about), `text`, `source` ('dm' | 'engine' | 'migration'), `created_at`, `approx_time` (0/1), `adv_id` (the adventurer whose turn created it, NULL for engine), `supersedes` (fact id, NULL), `reason` (required when superseding), `hidden` (0/1: nobody learnt it when it was recorded), `stage` and `mystery_id` (NULL, reserved for 5c gating, unused now).
  - Append-only. There is no update or delete path for `text`, `subject_*` or `supersedes`, in code or API. A fact is CURRENT when no other fact supersedes it.
- `knowledge`: PER-ADVENTURER BELIEF. `id`, `adventurer_id`, `status` ('known' | 'suspected' | 'rumour' | 'claim' | 'contradicted'), then ONE of: `fact_id` (they hold that world fact as worded), `lead_id` (a heard lead; text comes from `leads` by join, never copied), or `text` (their own wording, e.g. a false belief). Plus `relation` ('affirms' | 'contradicts' | NULL) with `rel_fact_id` (an explicit link to a world fact) or `rel_field` (an explicit structured field, see 3), `source_kind` ('seen' | 'npc' | 'adventurer' | 'heard' | 'hunch' | 'migration'), `source_npc_id`, `source_adv_id`, `place_id`, `learned_at`, `changed_at`, `approx_time`, `prior_status` (for contradicted), `contradicted_by_text` (engine-made line, e.g. "you saw the tower empty when it rang"), `contradicted_at`.
  - NO truth column, flag or derived field on `knowledge`, ever. Truth lives only in `facts` and the engine's own tables. Add a schema test that fails if any knowledge column name matches /true|truth|false|correct|real/.
  - Superseding a fact never touches knowledge rows: an adventurer who learnt the old fact keeps it until they discover the change.
- `adventurers.knowledge_seen_at` (TEXT NULL): for the "N new" badge.
- `canon_refusals`: `id`, `ts`, `adventurer_id`, `tool`, `subject_kind`, `subject_ref`, `field`, `conflict_fact_id`. Refs and counts only, NO prose (Nick's "no story reading" admin rule).

### Data migration (in migration 10, SQL)

- Every `leads_heard` row becomes a `knowledge` row: status 'rumour', `lead_id`, `learned_at` = `heard_at`, `source_npc_id` = `from_npc`, `source_kind` = 'npc' when `from_npc` is set else 'heard', `approx_time` 0.
- Every `npc_relations.notes` entry (JSON array, use `json_each`, KEEP ORDER by array index) becomes a `facts` row: kind 'memory', subject npc, `about_adv` = the adventurer, `source` 'migration', `created_at` = the relation's `last_met` (fall back to now), `approx_time` 1, order preserved (insert in index order so ids follow it). `disposition` stays where it is.
- From then on all reads and writes of heard leads go through `knowledge` (dm.ts, sites.ts, arcs.ts, whatnow, snapshot rollback conflict check), and `remember` appends a memory fact instead of the capped notes list. Storage is never capped; the context may SHOW only the last few memories with a count.
- Test on a schema-9 database seeded with leads_heard and notes (mirror the db.test.ts migration tests): counts, order, times, approx flag, source npc, and that What now and discovery behave exactly as before.

## 2. Canon tools (DM tools in prompts.ts, run in dm.ts `exec`)

Keep the tool count low and the inputs simple; the model must use them well.

- `record_fact`: world truth the DM has just established. `{ subject: {kind, id}, text, hidden?: boolean, supersedes?: fact id, reason?: string, asserts?: {field, value} }`. Engine checks: subject exists (and is present or relevant to this scene); text cleaned like other DM prose with a length cap; `supersedes` must name a CURRENT fact about the same subject and needs a reason (world change, never a retcon; the prompt says so); `asserts` checked as in 3. Who learns it: unless `hidden`, everyone at the table gets a `knowledge` row 'known', source 'seen', linked to the fact.
- `note_knowledge`: what this adventurer (or the table) now believes. `{ status, fact_id? | text?, source: 'seen' | 'hunch' | 'heard' | {npc: id} | {adventurer: id}, to?: 'me' | 'table', relation?: {affirms|contradicts: fact id | field} }`. Claims at a shared table: status 'claim', source the speaking adventurer or NPC, given to the OTHER table members only; the engine checks the source is actually at the table. Changing a belief: `{ knowledge_id, status }`, e.g. suspected to known; to 'contradicted' it also needs `contradicted_by` (short engine-cleaned text). Knowledge ids the DM may touch are only this adventurer's (or the table's), shown in the context.
- `remember` (existing): now appends a memory fact (kind 'memory', about the adventurer). Mood still moves disposition.
- Every other tool unchanged.

## 3. Refusing contradictions

- Structured fields are owned by engine tables that already exist: NPC alive or dead (`npcs.alive`), where an NPC is (`npcs.place_id`, x, y), attitude (`npc_relations.disposition`), place state (open, shut, burnt: `living.shutReason`), and ownership where the engine already tracks it. `asserts` never CHANGES them (deaths come from fights, attitude from `remember`); it is checked against them, and a mismatch is refused.
- Narrative facts cannot be refused by meaning (no AI or prose comparison, ever: decision 7). They are protected by being append-only and by the context showing the subject's current canon before the DM writes.
- A refusal returns `ok: false` with EXPLICIT CONFLICT DETAIL the DM can narrate from, e.g. `refused: Marrick (npc 12) is dead since 10 Dec (fact 41)`. The player sees nothing. Log a `canon_refusals` row. Admin: `GET /admin/canon-refusals` on the admin API (counts by day, tool and field; refs only).
- Stricter fallback: after 2 refusals in one turn, remove the canon tools for the rest of that turn and add "narrate only from the scene as given". If the turn still ends unusable, use the existing template reply path.
- Prose cannot be refused. So: dead NPCs are listed as dead and never in "present"; a test with a fake AI that tries to bring a dead NPC back must show the record refused and the context giving no path to it.

## 4. The context builder

Move scene assembly out of `sceneText` into `src/server/context.ts`: one function per section, each returning lines, each unit-tested. Every DM call (`turn`, `scene`, `opening`, `publicSceneText` for shared tables) uses it. Built fresh each call. Keep EVERYTHING the scene has today (bearings, jobs, leads, factions, arcs, offers, WHAT NOW, the "never name an unfound place" handling, quoteInput fencing); this is a reorganisation plus new sections, not a rewrite of content.

Sections, in this order:
1. Tone (region flavour band, theme).
2. Adventurer (condition, gold, calling, level).
3. Scene: place, who is present (alive only), visible threats, notable objects, the immediate situation, happening.
4. Relevant NPCs: those present, with disposition and their memory facts about THIS adventurer only (last 6, plus "and N older").
5. This adventurer's knowledge: grouped by status, with knowledge ids, so the DM speaks from what they believe. Heard leads appear here (replacing today's "Leads this adventurer has already heard"), keeping the 5a rough-bearing rule for unfound places.
6. Open threads touching this scene: the heading with "none yet" (5c fills it).
7. Recent events: relevant chronicle facts (as today) plus a SHORT recent story window from this table (8 lines, down from 20) so a conversation keeps its thread. This is my reading of "never the transcript": no long transcript, but the DM must still know what was said a moment ago.
8. Canon for subjects in this scene: CURRENT non-hidden facts about the NPCs, place and arcs here, with ids, and a one-line note of what each superseded.
9. SECRET DM FACTS: fenced (clear begin and end markers, "never say these outright; they shape what NPCs do and what can be found"), holding hidden facts about subjects in THIS scene only, through a single function `secretsFor(adv, subjects)` that 5c will gate by stage. Never another adventurer's knowledge, never another adventurer's private story.
10. WHAT NOW and engine bearings (5a, keep).
11. Rules for this turn: pace (see 5), hook turn or not (see 6), canon tool reminders.
12. The player's words (quoteInput, unchanged).

Structural separation is the point of 5b. One adventurer's knowledge, claims and story lines must never reach another adventurer's context or payload except as the engine-made claim rows in 2. Add tests in the style of review4a: A learns and believes things; B at the same place gets the changed world (current facts) and none of A's knowledge, suspicions or story; at a shared table only what was said aloud reaches B, as a claim.

Keep the context builder's work out of the What now once-a-second tick.

## 5. Reply length and big-moment turns (decision 4)

- Normal: the existing 1 to 4 sentences, 1 to 2 at brief pace. Unchanged.
- The ENGINE sets `Pace: big moment` (up to about 8 sentences) only on these turn types: first arrival at a place, a mystery stage revealed (hook only, 5c), an arc completed or failed, a death or near-death, a natural-20 glimpse (hook only, 5c), the while-you-were-away recap. The DM can never declare one.
- The `cleanProse` length cap is a safety rail, not a style tool: raise it for big-moment turns so an 8-sentence reply is not cut.

## 6. How a reply ends (decision 5, replaces a 5a rule)

- Remove "End every reply on ONE real hook" from the prompt (prompts.ts ~21 and ~33) and from the WHAT NOW heading in `whatnow.ts` `contextFor`.
- New rule: hand back in whatever way the moment offers (an NPC waiting for an answer, a consequence landing, a noise in the dark); "What do you do?" stays banned; never end on mood alone.
- The engine flags HOOK TURNS in the rules section: the player asked what to do (reuse the intent parser where it helps, plus plain phrases like "what now", "what should I do"), something just finished (arc, fight, happening), or this is the first turn after a gap of 8 hours or more. Only then: "end on ONE hook from WHAT NOW, in the world's words".

## 7. DM style (prompt)

Add from the spec: concise and interactive; sensory detail; real NPC dialogue (through `say`); the consequence; new obvious information; never decide the adventurer's significant actions, beliefs or words; failure moves the story; NPCs are individuals, not all helpful; not every mystery is about the player. Record what you establish with the canon tools; never contradict CANON; never say SECRET facts outright.

## 8. Client: What you know (mockup in docs/mockups/5b)

- Button "What you know" beside Sheet and Arcs; opens a panel in the side column the way Arcs does (Back, title). Intro: "What Wardy has seen, heard or come to believe. Some of it may be wrong." (the adventurer's name).
- Groups in this order, only groups with lines: Known (you saw it yourself), Suspected (your own hunch), Rumours (heard, nobody stands behind it), Claims (someone told you), Contradicted (something since says otherwise). Each line: the belief, then a quiet meta line with source, place and time ("Heard on the road · The Whispering Oak · 11 Dec 16:45"; "Tamsin Reed said it, wounded, at the inn door · today 18:05"). Contradicted lines crossed through, with "Contradicted: ..." under the meta line. Read only.
- Times are real UK time until the 5f clock. A migrated line with an approximate time shows "about" before it.
- "N new" badge: rows learned or changed after `knowledge_seen_at`; opening the panel sets it and clears the badge.
- Quiet story line "Noted in What you know: ..." only for a new fact, a contradiction or a status change; several in one turn make ONE consolidated line.
- Routes: `GET /adventurers/:id/knowledge`, `POST /adventurers/:id/knowledge/seen`, both guarded like the arcs routes (`mine`). A ws nudge when knowledge changes; the client refetches.
- The player payload carries ONLY that adventurer's rows: no hidden facts, no fact ids beyond what the panel needs, no truth, no other adventurer's anything. Test it.
- Phone and desktop both, 44px targets, the existing styles; extend `styles.test.ts` if you add CSS blocks.

## 9. Proof scenario (TEST FIXTURE ONLY, never in the engine or seed data)

A lone traveller reaches a rain-soaked village where the bell rings with no one in the tower; a wounded woman warns that people vanish and sometimes return; something in the reeds wears familiar faces. Build it as a fixture with a fake AI and drive it through:
1. Arrival: big-moment pace set by the engine.
2. The empty tower: `record_fact` (bell rings unrung) learnt as known.
3. A rumour heard earlier that the sexton rings it: contradicted, kept crossed through with its provenance.
4. The wounded woman's warning: a claim from her NPC.
5. A hunch: suspected.
6. Rowan at the reeds: KNOWN and FALSE (it contradicts the hidden fact "Rowan is in the crypt", recorded hidden), with no trace of falseness in the payload or the panel.
7. A second adventurer at the village: sees the current world, none of the first one's knowledge; at a shared table hears only what was said aloud, as claims.
8. The DM tries to bring a dead NPC back (refused with detail, logged), then a second refusal in the same turn (canon tools removed, turn still usable).
9. A superseding change (the bell stops for good): world changes; the first adventurer still believes the old fact until they see it.
10. Badge count and the single consolidated story line.

## Out of scope

5c (mysteries, threads, stages, seeding, escalation), 5d (journal, people, item lore), 5e, 5f (clock, weather, debug view), and Nick's older list (persisting happenings and gather caps, recap card, address bar). Do not start them.

## Report back

- What you built, file by file, and anything you could not do as written (with why).
- Test count before (570) and after; typecheck and build clean.
- PROMPT TOKENS on a real scene, before and after: use the local copy of the live backup named in your prompt (work on a COPY of it; never touch pi5 or pi-apps), Wardy (adventurer 3) where he stands, a normal turn and a shared-table turn. Give the numbers and the cost per call at the current DM model. If after is more than 25% over before, trim (memories shown, story window, canon shown) and say what you trimmed.
- The migration's effect on that backup copy: rows created, Wardy's rumour and Hild Wick's three memories carried over in order.
