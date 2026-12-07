# Quest v2: design spec and build plan

Status: **draft for Nick's review** (6 Dec 2026). Nothing is built yet. Quest v1 is stopped and its data wiped (archive on pi5: `/mnt/data/backups/quest-before-wipe-20261206.db`).

Map mockups: https://claude.ai/artifact/TRGcbKLbqRPyXhEfMFsKtH (B is the default, C is the chart view).

---

## 1. Why v2, and what v1 got wrong

Nick's verdict on v1: shallow gameplay, poor map building, and a small area he could not find his way out of.

What the v1 code shows:

- **There was no world, only rooms.** The world was a graph of scenes (`scenes.connections`), some connections hidden until a check found them (`revealHiddenConnection`). A scene with no visible connection told the player "No exits are obvious." Nothing guaranteed a way on, and there was no continuous land to walk out into. That is the trap.
- **Depth was bolted on as text.** The later handoffs (map intel pills, room markers, expedition summaries) decorated the same room graph rather than adding places to go or reasons to go there.
- **AI was a background job with no ceiling.** 1,989 nightly-growth jobs were queued when it was stopped, with no budget.

v2 is a fresh codebase. v1's rules tables and spell lists are not carried over (v2 uses lighter house rules); anything worth reusing is lifted deliberately, not inherited.

## 2. Locked decisions

| Area | Decision |
|---|---|
| Play | Three layers: AI-DM story scenes, a big explorable world, tactical fights |
| World | One shared world, generated only as players near its edge. What anyone discovers is there for everyone |
| Players | Nick + family/friends, each with their own adventurers. No turns: anyone plays on alone |
| Map | Top-down tiles by default (also the battle map). Hand-inked chart view on demand, drawn from the same data. No scene pictures in v1 of v2 |
| Rules | Light house rules inspired by 5e |
| Devices | Phone and desktop equally, two proper layouts |
| Depth | Levels and loot, story arcs the DM remembers, a living world that moves while you are away. Not a home base |
| Tone | Fully adult. Limit: Anthropic's usage policy (no sexually explicit content) |
| Death | Per adventurer, chosen at creation: hardcore (permadeath) or normal (return at a price) |
| AI budget | £30/month ceiling to start, configurable from the admin |
| Admin | In NEURO: players, AI spend + cap, world controls |
| Accounts | Invite-only (assumed; no public sign-up) |
| Hosting | pi-apps, same `/quest` address (assumed) |

## 3. The core loop

```
explore the world  ->  find a place / meet trouble  ->  scene (DM) or fight (rules)
      ^                                                        |
      |                                                        v
  level up, better gear, arc advances  <-  loot, XP, story consequences
```

- **Session shape:** open the game, see where your adventurer is and what changed since you left (a short "while you were away" from the living world), pick a direction or a lead from your arc, play 10 to 60 minutes, stop anywhere. Nothing waits on another player.
- **Reasons to go somewhere** (the fix for "shallow"): every region has a handful of places with something in them (a settlement with people who want things, a dungeon with a reward worth the risk, a landmark that advances an arc), and the DM hands out leads that point at them. Rumours on the map show where the leads go.
- **Together when you want:** if two adventurers are near each other, they see each other live on the map, can travel as a group, and share a fight.

## 4. House rules (v1 of the rules)

Small enough to learn in five minutes, deep enough to build a character. All mechanics live in a **pure rules engine** (no AI, no database), fully unit-tested. The AI never decides a mechanical outcome.

### 4.1 Characters
- **Four stats:** Might, Agility, Wits, Spirit. Start values from a point buy (total 6, each 0 to 3); max 6.
- **Checks:** d20 + stat + skill (0 or +2 if trained) against a difficulty: Easy 8, Normal 12, Hard 16, Heroic 20. Advantage/disadvantage: roll 2d20, take the better/worse.
- **Health:** HP = 10 + 2 x Might at level 1, +5 + Might per level. **Guard** (armour) is the number an attack must reach.
- **Callings (classes), six to start:** Warrior (Might, takes hits, controls the front), Ranger (Agility, range, tracking, beasts), Rogue (Agility/Wits, hiding, locks, big single hits), Mystic (Spirit, healing, wards, talking to the dead), Arcanist (Wits, area spells, utility magic), Paladin (Might and Spirit, heavy armour, protects allies, heals by touch, hits bosses hard; added 6 Dec 2026).
- **Levels 1 to 10.** Each level: more HP, and a choice of one of two talents from the calling's list (so two Rangers at level 5 can differ). Levels 3, 6 and 9 add a stat point.
- **Skills:** a short list (Athletics, Stealth, Survival, Lore, Persuade, Notice, Craft). Pick two at creation; talents add more.

- **As built (phase 2):** Guard = 10 + Agility (capped by the armour's maximum) + armour + shield + talents + item properties. Each calling has one active ability from level 1 (Challenge, Aimed Shot, Backstab, Mend, Burst, Lay on Hands) and a fixed pair of talents at each level (120 in all, every one with an effect the engine applies; a table test fails if any talent changes nothing). Phase 1 adventurers (name only) must finish creation before they can fight or be attacked. Skills each do something in phase 2: Athletics (flee), Stealth (hide), Survival (fewer encounters), Lore (more discovery XP), Persuade (shop prices), Notice (+2 initiative), Craft (healer's kits and the forge).

### 4.2 Fights (on the tile map)
- **Initiative:** d20 + Agility, once per fight; turns go in that order.
- **A turn:** move up to your speed (6 tiles; difficult ground costs 2) **and** one action: attack, use a talent or spell, use an item, dash (move again), hide, or help.
- **Attack:** d20 + stat (+2 if proficient) against Guard; hit = weapon die + stat. 20 = critical (double dice).
- **Cover and terrain matter:** trees and walls give cover (+2 Guard), water slows, high ground gives advantage at range. This is where the tile map earns its keep.
- **Enemies are run by the rules engine**, not the AI: each monster type has simple tactics (charge the nearest, flank, keep range, flee when hurt). The AI writes one or two lines of colour per round, not the decisions.
- **Shared fights:** anyone within range when a fight starts is in it; a player who arrives later can join at the next round. A player who leaves mid-fight has their adventurer **defend** (hold position, attack anything adjacent) until the fight ends.
- **As built (phase 2):** the battle map is the 29 x 29 tiles around where the fight started. Forest, marsh and stony ground cost 2 to enter, wading water 3; diagonals cost the same as straight steps. Cover (+2 Guard) applies to ranged attacks only: the target stands in forest, a tree is on the line, or a tree, wall or rock is right beside the target on the attacker's side. Walls and rock block line of sight. "In range" for a shared fight is 10 tiles; joining later is a choice (a Join button), not automatic. "Left" means no live connection for the player for 30 seconds; a connected player is waited for (no turn timer). Fleeing is free with no foe within 2 tiles, otherwise an Agility (Athletics) check against 12 (disadvantage with two or more foes adjacent). Monsters flank (advantage when another monster is on the same target), keep range, and run when hurt (they escape 10 tiles from everyone). After the last foe falls, standing allies get 2 more rounds to stabilise anyone down. Fights are stored after every change and resume after a restart. Encounters come from walking (a chance per tile by danger and terrain, none in settlements or the first 30 tiles after a fight) and from dungeon groups that see you.
- **As built (phase 3b):** the walking roll is gone. Open-world fights come from roamers you can see (6.7), started by `FightManager.startRoamFight` (source `roam`, or `happening`), shared like any fight. Dungeon groups and rest interruptions are unchanged.

### 4.3 Death
- **0 HP = down.** Allies can stabilise you (Mystic heals, or a Normal Wits check with a kit).
- **Normal adventurers:** if not stabilised by the end of the fight, wake at the last shrine or settlement visited with: half HP, **unbanked loot lost** (dropped where you fell, recoverable), and **one scar** (a permanent -1 to a random stat until a quest or a costly healer removes it).
- **Hardcore adventurers:** dead is dead. A grave appears on the map where they fell, their deeds go into the world chronicle, and their gear stays on the body for anyone to find. Make a new adventurer.
- **As built (phase 2):** "unbanked" = everything picked up and all gold earned since the adventurer last entered a settlement; entering any settlement banks it (no stash). The dropped pile can be taken only by its owner. Stabilising: a Mystic's Mend, a Paladin's Lay on Hands, a potion, or a Normal (12) Wits (Craft) check with a healer's kit (used up on success). Shrines are landmarks whose template name ends in "Shrine" (a `shrine` flag set at generation and back-filled by the migration); standing within 2 tiles makes one your waking place. A hardcore grave records name, calling, level, deeds (fights won, kills, places found first) and what killed them; the dead stay readable and free their slot. The healer removes a scar for 250 gold.
- **Healing (Nick's rule, 6 Dec 2026):** rest heals over real time in proportion to missing HP (2.5 s per HP, capped at 90 s), is interruptible and keeps what was healed; a danger-based encounter chance is rolled across its length, never in a settlement. Meditating (anyone, x1.5) or praying (Paladin x1.75, Mystic x2; the Mystic's Serene talent adds 0.5) speeds it up on a passed Spirit check (12). Potions heal at once, in or out of a fight, in four tiers by rarity. The settlement healer heals fully and safely for 5 gold.

### 4.4 Loot and levels
- **Rarity:** common, uncommon, rare, legendary. An item = a base (sword, cloak, ring) + 0 to 3 properties drawn from tables scaled by area danger. Rare and legendary items get an AI-written name and one-line history.
- **XP** from fights, discoveries (first to find a place) and arc beats. Levelling is roughly one level per 3 to 5 sessions early on, slower later.
- **Gold** buys gear, healing, and information (leads) in settlements.
- **As built (phase 2):** properties (keen, brutal, warding, hardy, swift, vicious, soothing, stealthy, sturdy, quick, deft) have ranks 1 to 3 by danger. Rare and legendary items get template names (`named_by: 'template'`) for the phase 3 DM to rename. Discovery XP = 20 to 40 by kind + 5 x danger (x1.5 with Lore). XP for level 2 is 400, level 10 is 23,000 (an estimate of one level per 3 to 5 sessions early on, from the constants; not yet measured in play).
- **Trading (added 6 Dec 2026):** a live trade window (both accept, any change clears both, one transaction, cancelled if they part, fight, die or disconnect); a courier from any settlement to any living adventurer for a fee of 5% of the value (at least 2 gold), delivered on the recipient's next settlement entry and returned if undeliverable; and dropping items on the ground for anyone. Materials move as whole stacks.
- **Crafting (added 6 Dec 2026):** salvage into materials (by base, plus essence by rarity) anywhere; at a settlement forge, combine, upgrade (rare to legendary needs a boss heart, which only bosses drop) or reforge, each settled by a Craft check against the target rarity (12, 16, 20). A failure never destroys the item: half the materials and the gold are lost.
- **Quest board (added 6 Dec 2026):** 3 to 5 jobs per settlement per day from (seed, settlement, day): bounty, a shared Clear of a nearby dungeon's boss (full pay for those in the fight, a quarter for other holders), delivery of a parcel that cannot be traded and is lost where its carrier falls, and gathering materials. Up to 3 jobs; progress only after accepting; turned in once, at the right board.

## 5. The world

### 5.1 Model: one tile grid, built in chunks
- The world is an **unbounded grid of tiles**. One tile is roughly 3 m: small enough to be a fight square, so the same map is both the world and the battle map (style B).
- It is stored in **chunks of 32 x 32 tiles**. A chunk is generated the first time any adventurer comes within **2 chunks** of it, and never before. That is "built only as needed".
- Each tile: terrain (grass, forest, water, shallows, sand, rock, road, floor, wall, ...), height band, and an optional feature id (door, chest, grave, shrine, campfire).
- **Regions** are 8 x 8 chunks. A region has a theme (marsh, highlands, old forest, coast...), a danger level that rises with distance from the start, and a faction or two. A region's identity is decided once, when its first chunk is made.

### 5.2 Generation pipeline (deterministic first, AI second)
1. **Terrain** from seeded noise (height, moisture) so neighbouring chunks always match at their borders, with no seams.
2. **Rivers** run downhill across chunk borders; every river has fords or bridges at least every 2 chunks.
3. **Places** are placed by rules per region: 1 to 2 settlements, 2 to 4 dungeons or ruins, a few landmarks. **Roads** connect settlements to each other and to neighbouring regions.
4. **Connectivity check (the fix for being trapped):** after a chunk is made, a flood-fill proves that walkable tiles reach **every edge** of the chunk that borders walkable land, and that every place's entrance is reachable. If not, the generator carves a path (a ford, a pass, a gap in a wall) and checks again. This invariant is **property-tested over thousands of seeds**, and a chunk that fails it is never saved.
5. **AI pass (once per region, cheap):** names the region and its places, writes 3 to 5 lines of history, and seeds 2 to 3 leads (things people want, rumours). Output is structured JSON, checked against the rules, then stored. If the AI is unavailable or over budget, template names and leads are used and the region is marked for an AI pass later.
6. **Dungeon interiors** are generated when first entered: rooms and corridors on the same tile grid, with the same connectivity proof. A dungeon always has a way back out.
8. As built (phase 3b): step 3 also places **sites**, about 15 a region (3.2x places in all; 6.7), each with its whole footprint inside one chunk and clear of its edges, so gates never move and the proof is unchanged; chunks stored before 3b are patched in place and proved again at boot.
7. As built (phase 1): the edge rule in step 4 is implemented in a stronger form. Every seam between two chunks has one **gate** that both chunks choose identically (from the seam's hash and the pre-carve tiles on both sides), and each chunk must make all of its walkable tiles, its four gates and its place entrances one connected area, so the whole world is provably one connected area. Rivers follow the zero line of their own noise field (with valleys carved along them) rather than tracing downhill, and get a ford wherever they cross the line x or y = 16 in any chunk, which guarantees a crossing at least every two chunks.

### 5.3 Exploration, shared
- **Explored:** world-level, per tile chunk: once anyone has seen it, it is mapped for everyone (the chart inks it in).
- **Seen by me:** per adventurer, for "you have not been here yourself" hints.
- **Presence:** live positions of adventurers who are online, over a WebSocket. Offline adventurers stay where they stopped (shown greyed with "last here 2 days ago").
- **Never lost:** the map always shows the way back to the last settlement, and "Travel to" works along known roads to any place someone has discovered (time passes, encounters can interrupt).

### 5.4 The two map views
- **Tiles (default):** a 2D canvas renderer that draws visible chunks with a tile set. Phone: map full screen, scene and actions in a bottom sheet. Desktop: map plus side panel, like the mockup.
- **Chart (on demand, a "Chart" button):** an SVG renderer over the **same chunk data**: coastlines and rivers traced along land and water edges, forest and mountain symbols placed over those areas, routes from travel history, labels from places, inked where explored and faint pencil beyond, with the generation edge as the amber line. No extra storage, no AI. It can never disagree with the tile map.
- **Tile art:** a free-licensed tile set (licence checked and recorded in the repo) or a small drawn set in one consistent style. Decided in phase 1.

## 6. The AI DM

### 6.1 What the AI does, and what it never does
| The AI does | The rules engine does |
|---|---|
| Narrates scenes and outcomes | Every dice roll, hit, damage, HP change |
| Plays NPCs in conversation | Loot drops, item stats, XP, gold |
| Plans story arcs and their beats | Monster tactics in fights |
| Names places, rare items, characters | What exists on the map and where |
| Writes the living world's news | Whether a world change is allowed |

The AI proposes; the engine validates and applies. Anything the AI returns that is not valid (an item that does not exist, a move that breaks a rule) is dropped and logged. This is what stops the DM inventing nonsense and keeps the game a game.

### 6.2 Memory: the chronicle
- A structured **chronicle** of facts: who did what, where, to whom, and what was promised. Each fact is tagged with places, people and adventurers.
- Each AI call gets only the facts relevant to the scene (by place, NPC and adventurer), plus the adventurer's current arc. Stable parts of the prompt (world rules, tone, the adventurer sheet) are **prompt-cached**.
- An NPC remembers each adventurer they have met.

### 6.3 Story arcs
- An **arc** is a stored structure: a goal, 3 to 6 beats, the places and NPCs involved, clues, and what success and failure change in the world.
- Arcs are offered from leads (anyone can take one). An adventurer can carry up to 3. A group in the same place can share one.
- Arcs advance on real events (reaching a place, a fight's outcome, a conversation), detected by the engine, narrated by the AI. Abandoned arcs resolve themselves in the living world (someone else got there first).

### 6.4 The living world
- A **world tick** runs once a night (and on demand from the admin). It reads the chronicle and region states, then proposes changes: a faction takes a village, a road becomes dangerous, a dungeon's boss moves, prices change, an NPC dies of old wounds.
- Changes are structured diffs, validated by the engine, applied, and summarised as **news** (in settlements, as rumours) and as each player's "while you were away".
- Every tick takes a **region snapshot** first, so a bad tick can be rolled back from the admin.
- Other players' actions ripple through it: Wren clearing a dungeon shows up in Kestrel's news and changes that region's danger.

### 6.5 Models and budget
- **Fast model** (the newest Haiku) for routine narration, NPC lines and naming. **Strong model** (Sonnet or Opus) for arc planning and the nightly world tick. Both configurable.
- **Every call goes through one ledger:** feature, adventurer, model, tokens and cost, priced from the API's own usage figures.
- **Ceiling:** £30 a month to start, set in the admin. The game paces itself: a daily allowance = what is left this month / days left.
  - Under allowance: full narration.
  - Over allowance for the day: shorter narration, templates for routine lines; arcs and ticks still run.
  - At the monthly ceiling: **play never stops**. Templates for everything, arcs and the world tick pause, and the admin shows "cap reached". Raising the cap resumes them.
- What the money buys, **measured on pi-apps 6 Dec 2026** (7 real calls in the phase 3 live check, prompt caching working: ~4,000 tokens read from cache per call):
  - a typed message to the DM: ~1.3 US cents (two Sonnet calls when it asks for a check; ~0.6-0.7 cents a call)
  - a first-arrival scene: ~1.25 cents (it writes the cache); a fight ending: ~0.3 cents; naming a region (Haiku): ~0.09 cents
  - so £30/month ≈ 2,500-3,000 typed messages plus narration. A first measurement from one session: re-measure from the ledger after a week of real play.
- **Tone:** fully adult (the system prompt sets it). Limit: Anthropic's usage policy. A refused generation falls back to a template line, never an error on screen.

### 6.6 As built (phase 3, on the `phase-3` branch, 6 Dec 2026)
- **Setting (Nick, 6 Dec 2026):** varies by region distance from the origin, in four flavour bands (a pure function, `src/ai/bands.ts`): "The Mud" (under 2 regions: grim, muddy, low magic, sellswords, plague villages, petty lords), "The Old Marches" (2 to 4), "The Uncanny Reach" (4 to 7: old uncanny ruins, present gods, odd peoples) and "The Far Strange" (7 and beyond). Each band's brief is in the DM and naming prompts. Fully adult tone; the limit is Anthropic's usage policy.
- **DM chat everywhere:** a story panel with a text box is always on screen. Typed text becomes real engine actions through tools (move_to, request_check, talk_effect, start_fight, remember, open_service, say); taps and buttons work as before; fights stay buttons with a short narrated ending. NPC speech is the `say` tool (one attributed line per call); the DM's own text is narration.
- **Shared table:** online adventurers within 8 tiles on the same plane see each other's lines, the DM's replies and NPC lines; DM turns are queued per table.
- **Talk with real effects, engine-bounded:** checks use the house difficulties (8/12/16/20) and are rolled by the engine; discounts (up to 20% at that NPC's own counter for 24 h), scaring off trouble, small rewards (5 + 3 x level gold, at most 40, once per NPC per day) all need a successful check earlier in the same turn (enforced in the engine, one outcome per check); leads and quest board jobs are given freely but only from what the engine lists.
- **NPCs** in every settlement (five key roles, locals, guards), made on first entry; attacking one is a normal map fight (townsfolk and guard stat blocks) and makes everyone in it wanted there (services refuse, guards engage on entry, a bounty); wanted clears after 7 days or by paying at another settlement's board; the dead stay dead and are remembered; key roles are replaced after 3 days. All lazy, from the injected clock.
- **Region naming** is queued when an adventurer first enters a region or arrives at a place in it (not when its chunks are generated: most generated regions are never visited, and naming only what players see keeps the queue small). Template history and leads exist until the pass lands; invalid entries keep template names. AI names use `named_by = 'dm'`.
- **Ledger and pacing** as in 6.5, in GBP with an admin-set dollar rate (0.79, an assumption until set). The daily allowance is computed from what was left at the start of the day, so spending during the day does not shrink today's own allowance. Settings (models, effort, cap, rate) live in the database and override the environment defaults.
- **Models:** DM conversation and scenes on Sonnet 5.5, routine work on Haiku 5.5, both changeable from the admin API; server-side refusal fallback on Sonnet and Opus. What the money buys: see 6.5 (measured 6 Dec 2026).
- **Not built in phase 3 (by design or left for later):** arcs, the chronicle and the living world (phase 4); the DM does not write rare-item lore into the sheet view yet (it is stored in `items.lore`); NPC names show on the map when zoomed in or selected, not on hover.

### 6.7 As built (phase 3b, "A living world", on the `phase-3b` branch, 6 Dec 2026; not yet live)

Nick's verdict on 3a live: "it's dead, nothing there". His four picks, built as rules evaluated lazily from the injected clock (README "How the living world works" has the detail and the API):

- **Many more places.** Ten kinds of site (hamlet, farmstead, mill, camp, shrine, watchtower, cave, wreck, gallows, standing stones), about 15.5 a region on top of the 7 major places: 3.2x. Along the walk bot's routes, places within sight went from 2.3 to 2.9 per 1,000 tiles to 7.3 to 7.5. Hamlets are small settlements with a trader and the headman's notices only (banking, waking place, no roamers); farmsteads, mills, camps, shrines and watchtowers have people; caves and wrecks a cache, gallows and stones lore and a lead, once per adventurer; caves, stones, gallows and wrecks a guardian on half the days. Rules only, template names until the region naming pass.
- **Life on the map.** Roamers you can see replace the invisible encounter roll in the open world: road folk (travellers, merchants, patrols, pilgrims; hail them to talk through the normal NPC path) and, in the wilds, deer, boars, bears and the danger band's monster groups. Temperaments by kind (Nick): wolves and bandits stalk and chase, deer flee, the dead and cultists guard a spot, big things ignore you until you are within 3 tiles. Sneaking (Agility, Stealth, Rogue, Survival) shortens their sight, a passed Stealth check halves it; Rangers and Notice see them sooner, Rangers see tracks. Simulated only near online adventurers, parked when nobody is near, at most 80. Measured: 2.5 to 3.2 hostile contacts per 1,000 tiles for a walker who never dodges (the old roll: 5.4 to 5.7 expected), 1.5 to 2.2 for a sneaky Rogue; a roamer in view in about two thirds of samples. Tick cost with 10 adventurers and 60 roamers: 1.05 ms mean on the laptop, the roamers' share 0.055 ms.
- **Happenings on the road.** Five kinds placed ahead on your route (0.3 to 1.0 per 1,000 tiles on the bot's routes, about 2.5 per 1,000 tiles of road); a scene through `DungeonMaster.scene` with `SceneSource` kind `happening` and the engine's facts; options are checks, fights or capped table rewards (buttons, typed words, or the DM's `happening` tool); a fast-tier call when the budget allows, a template otherwise.
- **A slice of the living world.** Monster bands form for regions near players (about one day in four, deterministic), march on the nearest hamlet over 1 to 3 real days (on the map, in the news, a bounty on nearby boards), and raid it unless broken: 40% of its people die (at least one, never all), it burns, its services shut for 10 days, survivors post revenge bounties and a lead. At most one active band a region, 8 in all; up to 14 days are caught up when a region is looked at again. Settlement and hamlet news changes daily, built from real events (`world_events`) and rules-made colour, reworded through the naming queue when the band is full. No nightly tick or snapshots: those stay phase 4.
- **3a gaps fixed:** an opening scene for a new adventurer; the Town button only in a settlement's grounds with services; per-kind arrival templates; the fallback parser answers who / what / where questions.
- **Schema 5.** The places table is rebuilt (foreign keys off, checked before commit) to widen its kinds; new tables for site finds, world events, bands, raids, per-region band bookkeeping and reworded news.
- **Not built in 3b (by design or left for later):** road merchants do not trade (their shop needs a place for discounts) and road folk cannot be attacked; happenings are in memory (a restart drops open ones); a band's position on the march is a straight line (it is drawn where the line puts it, nudged onto open ground when it becomes a roamer); roamers' small deviations are not stored; tick timings on the Pi 4 are not measured yet.

### 6.8 As built (phase 4a, "Arcs", live on pi-apps 7 Dec 2026 09:43)

Nick's decisions (7 Dec 2026): arcs come from leads and from deeds and are always offered (Accept / Not now); most wait, some carry a real deadline shown at offer time; arc planning on Opus 5.5 through a new `planner` tier; 2 or 3 factions a region with a standing per adventurer. The nightly tick, snapshots, "while you were away" and NEURO's World tab are phase 4b. README "How arcs and factions work" has the detail and the API.

- **The chronicle (6.2)** is 3b's `world_events` with a weight (1 to 3) and tags (`event_tags`: adventurer, place, NPC, faction, arc). Engine-written strings only (names, numbers, `{place:ID}` tokens rendered per reader): never a player's words or AI text, so the 3a cross-player injection stays shut. Written on notable fights, deaths, killings, raids, broken bands, jobs, arcs, the DM's `remember` (as an engine line, never the note), talk effects, site finds, standing and holdings. A pure retrieval (`selectFacts`) picks the facts for a DM call by tag, weight and age: at most 12 facts or about 600 tokens, in the uncached part of the turn; narration for a whole table and the news see only public kinds. Pruning keeps weight 3 for good and drops lighter facts after 30 days. **Measured** (`scripts/measure-chronicle.ts`, one adventurer walking 8 x 1,000 tiles from the start through the real server, seeds 20261206, 7 and 42): 35 to 42 facts, **4.4 to 5.3 facts per 1,000 tiles**, 1.8 to 1.9 tags a fact, almost all weight 2 (places found 27 to 34, bands 5 to 8); 8 to 14 contact fights of which 0 or 1 was notable; 2 or 3 arc offers (war bands near the settlements entered). DM talk facts need the AI and are not in that count. So an evening (about 2,000 tiles and a dozen DM turns) writes roughly 10 to 25 facts, and four nightly players about 3,000 rows a month before pruning.
- **Factions (6.1, 6.4)**, made lazily per region from (seed, region, places): the ruler first (a petty lord in the Mud; odd peoples or courts of the dead further out), then bandits, temples, guilds, cults or cunning folk by flavour band. Holdings (one owner per place), a seat, two aims, a stance with each other faction; template names until the region naming pass names them (faction names never carry a place's name). Holdings and relations are plain rows for 4b's tick.
- **Standing** -3 to +3 (hunted, hostile, wary, unknown, known, trusted, sworn; Nick's proposal as written): wary +15% prices, known -5%, trusted -10% and its own arcs, sworn -15%, stacked with a talked-down discount and capped at 25% off and 15% on; hostile holdings refuse service; hunted brings its guards on sight. Moved only by engine events (a job +1, an attack -1, a killing -2, defending a holding from a band +2, arc effects, abandoning -1), with a knock-on to allies and enemies at war for changes of two or more, and by the DM's `talk_effect standing` after a passed Normal-or-harder check, once a faction a day. Gains capped at 2 a faction a day.
- **Arcs (6.3)**: offers seeded by the rules from real ids (eight goal kinds; from leads, boards and deeds; band ETAs, amends for a killing and a third of recoveries carry deadlines), with limits (3 waiting, 3 active, 1 deed offer a day, 3 days to accept, never the same thing twice to one player). Planned at accept by one planner-tier call that may only reword and add beats from a candidate list (anything else refused; one retry; then the template); templates at the cap, with no AI, over a player's share or past 3 plans a day. Beats the engine detects (reach, talk, defeat a band, master, guardian or a foe the engine places, find, deliver gold or a find, choose, hold), any member counting; the DM's `arc_beat` tool takes only the current beat with the NPC present. Engine-validated effects (standing, capped rewards scaled by level, dispositions, a lead, holdings), paid once per arc per member and per player. Shared with others at the table; deadlines checked lazily from the clock; abandoned arcs resolve by a rules-picked outcome kept as data for 4b.
- **3a gaps fixed:** the engine refuses an Easy check for haggling, bluffing or persuasion, and the DM prompt forbids mechanics, dice, difficulties and numbers in prose; item lore (`items.lore`) shows on the sheet.
- **Settings and admin:** `plannerModel` / `plannerEffort` (defaults Opus 5.5, low; env `QUEST_AI_PLANNER_MODEL`, `QUEST_AI_PLANNER_EFFORT`); Opus 5.5 cache reads stay at $0.20 per million (the API reference figure, checked 7 Dec 2026); `GET /admin/world/factions` read only for 4b's World tab.
- **Schema 6**, additive only: `world_events.weight` and `event_tags` (both backfilled), factions, holdings, relations, standing and its log, arcs, beats and members.
- **Security review (7 Dec 2026), fixed:** the plan cap counts plans started; faction names may not use a word of any place name the naming call saw; a broken band never fails a defend arc (a member in the fight completes the steps up to it, otherwise others saw it through with no reward and no penalty); private facts reach only their own adventurer's prompt; planner text stays with the arc's owner (others get engine wording, the owner's is quoted); invitations run out after the first step and no two of a player's arcs share a target; knock-on uses the change applied; the pitch cap counts queued pitches; abandoning moves no holdings; invitations are counted apart from offers; the clock looks only at due arcs.
- **Tests:** 439 (374 before 4a), including pure tests for faction generation, standing and its caps, offer seeds from real ids, plan validation, every beat kind, deadlines on a pinned clock, abandon, rewards and retrieval caps; live-game tests for shared arcs, rewards once, the template at the cap and the Opus planner through the fake AI; the admin route; a migration from a schema 5 database.
- **Measured live (7 Dec 2026, the arc-check and live-check scripts):** an Opus 5.5 arc plan took 16 s and cost 3.4 US cents (2,971 input, 737 output tokens; it added a talk step with a real NPC and a clue). DM calls now carry the chronicle and faction context: 0.83 to 0.97 US cents each (2,600 to 3,600 uncached input tokens, ~5,400 cached), up from ~0.65, so a typed message with a check is ~1.8 cents and £30 buys roughly 2,000 typed messages a month. The haggle check was Normal (12) and the narration carried no rules-talk.
- **Not built in 4a (by design or left for later):** the nightly tick and everything in 4b; `hold` beats are detected but no seed makes one; a hunted adventurer's bounty is the usual wanted bounty from the guards' fight, not a separate faction bounty; faction patrols on the roads and faction prices for road merchants; standing does not yet change which NPCs will talk in a DM turn beyond refusing talk effects at hostile.

### 6.9 As built (phase 4b, "The world turns", live on pi-apps 7 Dec 2026 20:33)

The nightly tick (6.4) runs at 04:00 UK time, on demand from the admin and once at boot when the last run is over a day old, for every region within one region of where an adventurer was in the last 7 days. Its rules half reuses 3b's band code and adds bounded drifts (roads, prices, holdings after raids and retakes, relations from shared facts, abandoned arcs settled from their outcome); its story half asks the planner tier to pick 1 to 3 moves per region, for the 6 most recently visited, only from a list of legal moves built from real ids, with one retry and then a rules pick, and writes them in engine words (the AI's sentence kept as data). Every change is snapshotted per (tick, region) and can be rolled back once, refused with the conflicts named when play or a later tick has moved on; snapshots go after 30 days. The admin can pause the living world (no ticks, bands, raids or recovery; clocks shifted on resume). Players back after 8 hours get "While you were away", told by the DM when the budget is full. Story moves pause at the monthly cap and past twice the day's allowance (the tick has no player share of its own: this is the world's own throttle, an interpretation of 6.5's "lean keeps ticks running"). **Measured** on the laptop (6 active regions, seed 424242): the rules half takes 33 to 56 ms (median 48); a region's planner call is about 1,200 to 1,400 input and 150 output tokens, about 0.8 US cents on Opus 5.5 (a night of 6 regions about 5 cents, about 4p; a refused reply and its retry double a region's cost); a recap call is about 2,500 input tokens, 0.3 to 0.7 cents on Sonnet 5.5; the admin chart of 1,141 chunks is 2.6 MB. The README's "How the world turns" has the rules, the player and admin API and schema 7.

- **Security review (7 Dec 2026), fixed before deploy:** a rollback could undo a player's change made while the tick waited on the planner (rows are now sealed at the end of the step that changed them, and play in between is named as a conflict); a rolled-back raid raided again at once (the band gets 12 hours) and a rolled-back arc settlement came back the next night (it no longer does); story moves could kill the start town's or any settlement's smith, healer, shopkeeper or board keeper (excluded); plus re-checks after the AI wait (pause, open arc steps, the day's budget), rollback marked in the same transaction, a failed save never leaves the tick "running", pending recaps cleared at boot, hold steps and band days shifted on resume, names quoted in the planner and recap prompts, clients told after a rollback. 496 tests.
- **Measured live (7 Dec 2026, 20:37):** the first real tick (run from the admin) covered 9 active regions in 41 s and cost £0.067 (Opus 5.5 story moves in 2 regions, 3 each, rules picks elsewhere): about £2 a month nightly at today's footprint. The planner's moves were in character and engine-valid (a bandit toll on the moor road, a cave taken, two factions going to war). A rules-only region rolled back live (2 rows), a second rollback refused. The admin chart for 118 chunks is 259 KB. Schema 7 migration rehearsed twice on the live backup: every existing table unchanged, 7 new empty tables.

## 7. Accounts

- **Invite-only.** Nick creates an invite in the NEURO admin; it yields a one-time link (expires in 7 days). The invitee sets a username and password.
- Passwords hashed (argon2id). Sessions: an httpOnly cookie, signed with a secret that only lives in pi-apps' `.env` (production refuses to start without it, as v1's fix did).
- As built (phase 0): passwords use Node's built-in `crypto.scrypt` (N=2^15, r=8, p=1) instead of argon2id, so there is no native module; sessions are random opaque tokens stored only as SHA-256 hashes, so no signing secret is needed.
- Each player can have up to 3 adventurers.

## 8. The NEURO admin

- **How it connects:** NEURO (pi5) calls Quest's admin API on pi-apps over the tailnet (`http://100.83.97.46:3012/admin/...`, a separate port from the public 3002) with an admin token held in both `.env` files. pi5 calls pi-apps, never the reverse; pi-apps still holds no key to pi5. The admin API listens on the tailnet only, never through Funnel.
- **In NEURO:** a Quest page (NEURO-side route + view; a new authority-matrix row for the machine call, per NEURO's governance rule). Three tabs:
  - **Players:** create/revoke invites, remove a player, reset a password (sends a new one-time link), last played, adventurers and levels.
  - **AI spend:** this month against the cap, by player and by feature, daily trend, and the cap itself (raise or lower).
  - **World:** the whole map made so far (the chart renderer, zoomable), pause/resume the living world, run a tick now, roll a region back to a snapshot, or regenerate a region nobody has entered yet.
- NEURO's watchdog gets one check: Quest unreachable or the ledger past 90% of the cap.

## 9. Tech

- **Server:** Node 22 + TypeScript, Express, `ws` for live presence and fights, Node's built-in `node:sqlite` (WAL; no native module).
- **Client:** React + Vite; Canvas 2D for tiles; SVG for the chart; one codebase, two layouts (phone and desktop).
- **Served from pi-apps** (Express serves the built client under `/quest`), dropping the Netlify front end: one deploy, no build minutes, no cross-site API calls.
- **Structure:** `rules/` (pure engine), `world/` (generation + chunks), `ai/` (DM, ledger, prompts), `server/`, `client/`, `admin/` (API for NEURO).
- **Tests:** the rules engine and world generation are pure and fully unit-tested; connectivity is property-tested across seeds; the budget pacing has tests pinning each band; the admin API has route tests. A test that pins a date pins every call it makes.
- **Backups:** unchanged. pi5 pulls `quest.db` nightly; the watchdog alarm already covers it.

## 10. Build plan

Each phase ends playable and deployed. Nick plays it before the next starts.

| Phase | Delivers | Done when |
|---|---|---|
| **0. Skeleton** (live on pi-apps 6 Dec 2026) | New repo layout, accounts and invites, admin API (players only), NEURO Quest page with the Players tab, deploy to pi-apps | Nick invites a test player from NEURO and they can log in |
| **1. Walk the world** (live on pi-apps 6 Dec 2026) | Chunk generation with the connectivity proof, tile renderer (phone + desktop), movement, live presence, shared exploration, the Chart view, travel along known roads | Two players can walk away from the start in any direction, for as long as they like, see each other, and never get trapped |
| **2. Fight and grow** (live on pi-apps 6 Dec 2026) | Character creation (six callings, stats, skills, death mode), the rules engine, fights on the map with monster tactics, loot, XP and levels, death and graves, dungeon interiors, rest, settlement shop, healer, forge and quest board, trading between players | A full fight on a phone and on a desktop; a normal death returns you at a price; a hardcore death leaves a grave |
| **3. The DM** (3a and 3b live on pi-apps 6 Dec 2026) | Scenes at places, NPC conversation, region naming and leads, the ledger, budget pacing, AI spend tab in NEURO; 3b: many more places, life on the map, happenings, bands, raids and news (6.7) | Narrated play end to end; spend visible in NEURO; hitting a test cap degrades to templates without stopping play |
| **4. Arcs and a living world** (4a and 4b live on pi-apps 7 Dec 2026) | 4a: chronicle memory, factions and standing, arcs (6.8). 4b: the nightly world tick with snapshots, "while you were away", World tab in NEURO | An arc started one evening carries on the next; another player's action shows up in your news; a tick can be rolled back |
| **5. Polish** | Tile art, sound (optional), balance pass from real play | Nick's call |

## 11. Open questions (for later phases, not blocking phase 0)

1. **Setting flavour:** a name and feel for the world (grim and muddy, high fantasy, something stranger)? Phase 3 needs it for the DM's voice.
2. **Tile art:** a free-licensed set or a drawn set? Phase 1.
3. **Adventurers per player:** 3 assumed.
4. **Repo:** v2 in this repo (v1 moved to a `v1/` folder or a tag) or a new repo? Assumed: this repo, v1 kept at a git tag `v1-final`, `main` replaced.
