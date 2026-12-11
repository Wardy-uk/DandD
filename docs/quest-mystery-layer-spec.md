# Quest: the mystery layer (phase 5): design, locked 11 Dec 2026

Why: Nick, 11 Dec 2026: "it's boring, there are no obvious things to do". He then played a campaign with ChatGPT (a small rain-soaked village, layered secrets, truth vs belief) and wants Quest to be that immersive. Quest is wide and shallow (big regions, generated sites, fetch-shaped arcs); the GPT campaign was small and deep. This layer adds the depth on top of what exists. It does NOT change: the shared world (Nick + family/friends, asynchronous), the house rules (not 5e-heavy sheets), the tile map (not a location graph: v1's room graph is what trapped him), the engine owning truth.

Every decision below was put to Nick one question at a time with a recommendation; ChatGPT reviewed answers 1-5 and its edge tweaks were accepted (marked "tweak").

## Build order

| Step | What | Notes |
|---|---|---|
| 5a | What now + offers you cannot miss + engine directions | Mockup: https://claude.ai/artifact/24miAE3vEavEEhf53qUahb (desktop + 3 phone states). Decisions in `docs/handoff-phase-5b.md` follow-up below. |
| 5b | Truth vs belief; context builder; canon tools; shorter replies | Foundation for everything after. |
| 5c | Mysteries | Seeded by Opus; engine-gated revelation. |
| 5d | Scene panel, Journal, People, item lore | |
| 5e | Character unknowns, evolving principles | |
| 5f | World clock, weather, atmosphere, DM debug view | The clock may be pulled forward into 5c if gates need it (they do: "at night"). |

Each step ships on its own (branch, deploy from branch, PR, Nick merges), live-checked by script.

## 5a: What now (locked)

1. Arc offers surface in three places: a card in the story with Accept / Not now when created; the DM mentions a waiting offer in character; arriving at an offered arc's target asks there and then. Still always offered, never forced.
2. A "What now?" list from engine state, 2-4 lines (see 7): current arc step + Go, waiting offers, jobs to hand in, nearest unvisited site (bearing + distance), visible monsters (no button), gather here. Desktop: above the story in the side panel (replaces the arc strip). Phone: chip row above the text box. The DM ends every reply on one real hook from it.
3. Go walks the whole way (roads where they help) and stops for: a visible hostile coming, a happening, a new place in sight, an offer firing, arrival. One DM line; Go stays on the list to carry on.
4. Not now parks an offer: it stays as a What-now line with a countdown, the DM mentions it at most once more, one reminder under 24 h left. Decline only as a deliberate button in the Arcs panel.
5. (Bug, not a question) The DM gets engine bearing + tile distance for every place it may mention; it never guesses a direction again.
6. (Nick, mockup sign-off) What now is ADVISORY, NEVER AUTHORITATIVE: contextual memory, not the list of allowed actions. Typing something completely different must always work, and nothing in the engine or the DM may treat the list as the menu. The panel says so in one quiet line ("Ideas, not a menu: type anything below").
7. (Nick) Keep it SMALL: 2-4 items, ranked by immediate relevance. Never a backlog ("Jira in chainmail").
8. (ChatGPT, accepted) Lines read as world awareness, not a quest log: a human headline from engine templates (no AI call), mechanics and distance on the small second line. E.g. "The Oak is waiting for you" / "1 tile NW · offer, 2 days 21 h left"; "The tanner at Brackcote wants the pelts" / "14 SE · hand in"; "Wolves east of you" / "3 of them, 7 tiles".
9. (ChatGPT, accepted) Less repetition and a calmer rail: an offer shows as its story card + one What-now line/chip only; the map banner is ONLY for transient state changes ("Stopped: wolves coming", "You are at the Oak"), never for a new offer; the Arcs button loses its "(1 offered)" count; quick-action buttons are quieter so What now is the dominant block. Mockup updated to match.

## Knowledge: world truth vs discovery (5b)

- ONE world truth (facts, NPC states, place states, mystery answers) and, separately, PER-ADVENTURER knowledge: each fact an adventurer holds has a status: known, suspected, rumour, NPC claim (who said it), contradicted, unresolved. Hidden truth is never sent to a player and only reaches the DM where the gate allows (below).
- tweak: the separation is STRUCTURAL (separate tables, separate queries, tests), never only a prompt rule. If one adventurer resolves a regional mystery, another inherits the changed world but none of the first one's explanation, clues, suspicions or journal entries, and may reach understanding by a completely different route.
- What is said aloud at a shared table becomes an "NPC claim"-style fact for listeners ("Wardy said ..."), not truth.
- Context builder: each DM call gets sections, built fresh, never the transcript: tone; adventurer; scene (place, world time, light, weather, who is present, visible threats, notable objects, the immediate situation); relevant NPCs (with what they know of this adventurer); this adventurer's knowledge; open threads touching this scene; recent events; SECRET DM FACTS (clearly fenced, gated); rules; the player's words.
- Canon tools: the DM records what it establishes (new facts, NPC attitude changes, knowledge gained, thread updates) through tool calls, never parsed from prose. Established canon is never overwritten; contradicting it is refused by the engine.
- DM style: concise and interactive; sensory detail, real NPC dialogue, the consequence, new obvious information, a clear hand-back (not "What do you do?" every time). Never decides the adventurer's significant actions, beliefs or words. Failure moves the story. NPCs are individuals, not all helpful; not every mystery is about the player.

## Mysteries (5c)

1. Ownership (Q1 A): BOTH regional mysteries (shared world truth, discovered separately per adventurer; resolving one changes the world for all, the explanation is not handed over) and personal mysteries (from an adventurer's unknowns, private to them).
2. Size (Q2 A): one deep mystery per region, centred on one settlement, seeded by Opus when someone first enters the region (start region seeded now). Opus writes the hidden structure up front (local problem, NPC motives, hidden truths, likely consequences, 1-2 hidden links to a wider mythology) and expands as people dig; never the whole campaign. tweak: ONE PRIMARY mystery at a time, not one forever: once resolved or substantially progressed, another may emerge, so a mature region never feels finished. tweak: 4-8 named NPCs, 3-8 threads, 4-6 revelation stages are GENERATION GUIDANCE; the engine validates shape (every stage reachable, every secret owned by a stage), not counts. The rest of the region stays sandbox.
3. Hooks (Q3 A): mysteries HAPPEN. The hook is a scene you walk into (arrival, dusk, the road, something at the settlement's edge); no Accept; threads appear in the journal as you notice things. tweak: no separate mystery clock; ESCALATION RULES on world time ("at the third midnight after first contact", "if Rowan is not found by dawn", "after two game days"), evaluated by the engine, worsening things if ignored (villagers vanish, a ward fails). Concrete jobs that come out of a mystery are ARCS, offered as now.
4. Gates (Q4 A): the engine controls what information may become available; the DM controls how it shows up in the scene. Each stage has unlock conditions set at seeding (clues found, place + world time, NPC trust, a check passed, an event). tweak: MULTIPLE ROUTES per stage, not a ladder (stage 3 via the crypt OR Marrick's trust OR a critical reading of the pendant), so mysteries are not invisible checklists. The DM's context holds only secrets up to the current stage plus hints it may drop; it cannot leak what it was never given. A failed roll still moves: half a clue, a cost, or a mistaken impression recorded as "suspected" (possibly wrong). A natural 20 grants a glimpse past the gate, recorded as a vision/intuition, not a fact.
- Ambiguous truth is allowed: contradictory accounts can both stand; the journal may ask the player what they believe.
- Open thread record: question, status, origin scene, related NPCs/places/items, clues found, false leads, the adventurer's hypotheses, and the answer (hidden until learned).

## Time (5f, gates need it from 5c)

5. (Q5 A + tweak) Three separate concepts:
   - WORLD TIME: one shared clock, about 1 game day per 4 real hours (~6x), never moved by any action. Quest owns it; the DM never invents the time. Weather is regional and evolves on world time. Gates and escalation use it (midnight bells, dawn patrols, shops closing, fog lifting, ritual windows). The UI always shows e.g. "Barrowwick · 23:18 · Night · Light rain" (no em dashes in anything Quest writes).
   - REAL TIME: deadlines, band arrivals and offers keep ordinary UK timestamps, unchanged.
   - ACTION DURATION: how long an adventurer is occupied. (Q5b A+) Long actions take their game duration at clock speed (8 h rest = 80 real min; 2 h archive search = 20 min; crafting its time); start it and leave, come back to the result; other players unaffected. Conversation and fights take minutes. My call: you can stop a long action early and keep partial progress.
   - "Wait until..." (dusk, midnight, dawn, the shop opening) is an action like the others, and the guardrail applies: world events scheduled inside the span still happen and can INTERRUPT or alter it (the inn attacked at 22:30 wakes you at 22:30).

## Still to ask Nick (one at a time, at the start of the step that needs it)

- 5d: scene panel placement against the What-now list; journal sections; can the player edit or only annotate the generated journal.
- 5e: unknowns for EXISTING adventurers (Wardy was made before this); how principles grow (DM proposes, engine bounds, player accepts?).
- 5f: the DM debug view shows hidden truth and prompts: Nick's admin scope said "no story reading" (6 Dec); his call whether it lives in NEURO's Quest page, and whether it may show other players' stories.
- Proof scenario (test data only, never in the engine): a lone traveller reaches a rain-soaked village where the bell rings with no one in the tower; a wounded woman warns that people vanish and sometimes return; something in the reeds wears familiar faces. Used to prove hidden truths, knowledge, NPC and place continuity, evolving threads, rolls, consequences, gradual revelation.
