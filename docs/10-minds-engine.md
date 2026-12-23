# 10 — Minds engine: one narrator, character minds, per-character briefs

**Status: M1–M8 are built: the Minds engine is the engine for new stories (dialogue mode, thread compaction, the public profile, names that are learned, the narrator's hand-over and ties, relation variables, thoughts with kinds and importance that fade, places and things reused by #handle (§5.1d), event order (§6), focus tiers (§5.1e), who is here and who can perceive (§5.1f), the roll call every round with here / nearby / away (§5.1g), reasons to act and passing (§5.1h), one scene shaped from what everyone brings (§5.2b), the record check (§5.3), the record of every round (§10d), branching (§10e), the story's style and rules (§8.5), Revert and edits that reach the minds (§10a), review each reply before it is applied (§10c), the director that works out who is spoken to, the full UI); the classic engine and NPC story mode are retired (they run existing stories only) and get deleted in M9, when the owner says so.** Companion docs:
[11 — character sheets](11-character-sheets.md) (description, state, variables, thoughts) and
[12 — models and providers](12-models-and-providers.md) (tiers, DeepSeek, caching).

A third engine beside the classic one and NPC Story Mode (see [docs/README](README.md) for those two). Every
character is a persistent AI mind with its own thread. A single narrator resolves each round and writes two
kinds of output: rich prose for the player and a short brief for each character, covering only what that
character perceived. The app (code, not AI) checks that output and delivers each part to the right thread.

---

## 1. Requirements (from the owner's brief)

| # | Requirement |
|---|---|
| R1 | A separate AI mind per character, each with its own persistent thread. |
| R2 | Characters have a description, a state (one sentence: emotional and/or physical) and scenario variables (stats). |
| R3 | Each character receives its **own brief version** of the story, limited to what it perceived. |
| R4 | Characters only declare a **short intent** and their **exact words**. Everything that happens to them is told by the narrator. |
| R5 | **Dialogue mode**: quick back-and-forth with one character instead of simultaneous rounds. Manual toggle first; automatic detection is a TODO. |
| R6 | One narrator weaves the story: verbose prose for the player, brief versions for the AIs. The app routes each part. |
| R7 | Threads are laid out for prompt-cache hits. |
| R8 | Characters write, keep and revoke their **own thoughts** (memories). Thoughts carry tags. Tagged thoughts are recalled when the situation evokes their tags. The narrator can evoke tags, and object IDs work as tags. |
| R9 | Variables are flexible: numbers with any range, text, choices, flags, lists. Each has rules: visibility (may be hidden even from its holder), who may change it, how and when. Defined per story scenario. The user sees and edits them in advanced mode. |
| R10 | A character always sees its own description, state and non-hidden variables. The narrator sees everything. |
| R11 | **Advanced mode**: everything visible and editable, plus a **POV filter** showing what each character sees, down to its exact prompt. |
| R12 | Model **tiers** (3 by default, user can add more) instead of picking a model per role; DeepSeek as a provider. (Doc 12.) |

## 2. Decisions

### Settled with the owner

| Topic | Decision |
|---|---|
| Narrator topology | **One central narrator.** Its single call returns prose for the player plus a hidden block of per-character briefs and state changes. The app does the routing; there is no AI "orchestrator". |
| Variables | Many types (any numeric range, text, choices, flags, lists), with visibility and changer rules. Defined per scenario. Visible and editable by the user in advanced mode. Doc 11. |
| Dialogue mode | Manual toggle in v1. Automatic detection: **TODO** (§14). |
| Player character | Gets the same sheet (description, state, variables), set up with the story. No AI mind. |
| Model tiers | User-defined; three by default (Heavy, Medium, Light). Doc 12. |
| Visibility | A character always sees its own description, state and non-hidden variables; the narrator sees all of them for everyone. |
| Advanced mode | Shows everything, allows editing everything, and has a POV filter (§10). |
| Player input syntax | `"…"` = speech, `((…))` = out-of-character note to the narrator, the rest = action (§6). Made obvious in the UI: placeholder hint, live preview, and the help panel. |
| Help | A **?** button opens a help panel that briefly explains every user-facing feature: syntax, modes, sheets, settings (§11.1). |
| Dice | The adjudicator + hidden dice **stay in the code** but are **not part of the v1 round**: the narrator decides outcomes itself. They may come back later for special cases (§9.4, §14). Never deleted. |
| Providers | DeepSeek and OpenRouter first. Claude moves to the official SDK later, at low priority (doc 12 §5.1). |

### Settled after the first review

| Topic | Decision |
|---|---|
| What characters hear of the player's turn | They hear the player's **spoken words** at once (the player has initiative). They do **not** see the player's *action*; they learn its outcome from the narrator. |
| Uncertain actions | v1: the **narrator decides** outcomes (no dice in the round). A referee pass with dice is a later feature for special cases (§9.4). |
| Narrator and thoughts | The narrator does **not** read characters' thoughts by default (they are private; characters reveal things through speech and intent). Per-story setting to allow it. |
| Old engines | The pre-Minds code is frozen on branch **`v1-backup`** (= `main` at `d506cd2`). Minds replaces the old engines on `main`, through PRs. The dice system is kept regardless. |

## 3. Vocabulary

| Term | Meaning |
|---|---|
| **Round** | One beat of play in normal mode: everyone declares → narrator → distribution. One `turns` row. |
| **Declaration** | What an actor puts in for a round: `say` (exact words) + `intent`/`do` (a short attempt, never an outcome). |
| **Brief** | The narrator's short second-person account for one character of what it perceived this round and what happened to it. |
| **Round block** | The fenced JSON the narrator appends after its prose: briefs, state and variable changes, tags, cast/scene/clock changes. Hidden from the player. |
| **Thread** | One agent's persistent conversation (narrator, or one character): a frozen system prompt + an append-only log. |
| **Sheet** | A character's description, appearance, state and variables. Doc 11. |
| **Thought** | One self-written memory record with optional tags; can be revoked. Doc 11. |
| **Handle** | A short `#name` ID for a roster object (character, place, item). Usable as a tag. |
| **Referee** | *(Later, special cases.)* The impartial chance-judge (today's adjudicator) plus hidden dice. |
| **Distributor** | A light fallback call that rebuilds a missing or broken round block from the narrator's prose. |
| **Compactor** | A light call that folds the oldest part of a thread into a recap when the thread grows too long. |
| **Tier** | A named model setting (Heavy / Medium / Light / user-defined) that roles point at. Doc 12. |

## 4. Coexistence with the existing engines

A story setting `engine: 'classic' | 'npc_stories' | 'minds'` replaces the `npcStories.enabled` flag. A migration
maps the old flag: `true` → `npc_stories`, otherwise `classic`. Existing stories keep their engine. Once milestone
M4 (§13) is in, new stories default to `minds`.

**Reused as-is:** story lock, snapshots/rewind (extended, §12), streaming gate (hides fenced blocks), clock,
scenes and the present-cast list, `memory_objects` as the roster (characters, places, items), the job queue,
`thread_log`, settings plumbing, the player interview (for drafting the player character's sheet), the dice and
outcome bands from `resolution.ts`.

**Not used by Minds:** memory facts and knowledge links, retrieval, the context planner, `scribe_memory` and its
cleanup jobs, `consult_npc`, scene summaries and the digest (the narrator's own thread plus compaction replace
them), `npc_profiles`.

## 5. A normal round

```
player input ──▶ parse {say, do, ooc}
                    │
   ┌────────────────┴──────────────────┐
   ▼ (parallel, Medium tier)           │
 character minds: declarations        │   stage 1
   └────────────────┬──────────────────┘
                    ▼ (Heavy tier, streamed to the player)
 narrator: prose ⏎ ```round {briefs, states, vars, tags, …}```   stage 2
                    ▼ (code)
 validate → commit in one transaction → distribute briefs
```

0. **Preflight.** Take the story lock, create the turn row, capture the snapshot.
1. **Parse the player's input** into a declaration (§6).
2. **Character calls** (parallel, Medium tier or the character's own tier override). Present characters are
   called when the gate passes (§5.1). Each call appends the round message to the character's thread and
   returns a `CharacterReply` (§9.1). Replies are **held in memory**, not applied yet, so a failed round leaves
   nothing behind. A failed call becomes "unavailable this round", as today.
3. **No referee in v1.** The narrator decides what every attempt achieves, judging by the sheets it sees
   (skills, health, state). The dice code stays; a referee for special cases is planned (§9.4).
4. **Narrator** (Heavy tier, streamed). Its thread receives the round message (§8.2). It writes prose for the
   player (verbosity setting applies), then a ```` ```round ```` block (§9.3). The existing gate stops
   streaming at the fence.
5. **Block check.** Parse and validate the block against the schema and the variable rules (doc 11 §4.6). If it
   is missing or unparseable, run the **distributor** (Light tier) on the prose and the cast list to produce
   one. If that also fails, give each present character a generic brief built mechanically (everyone's spoken
   lines + "see what happens next"). The round still completes.
6. **Commit** (single transaction):
   - Character replies → each character's thread as its assistant message, stored **byte-for-byte** as received.
   - Thought operations → `thoughts` (doc 11 §5).
   - Variable and state changes: characters' allowed proposals first, then the narrator's (the narrator wins on
     the same field). All of them go to the change log.
   - Briefs → stored as pending brief text for each character. They are delivered as the opening part of that
     character's next round message (§8.1), together with everyone's spoken lines they heard, so the exact
     words never depend on the narrator's paraphrase.
   - Narrator notes, situation tags, cast/scene changes, clock → applied.
   - The narrator's reply → its thread.
   - The turn row → `complete`, with meta: declarations, round block, call timings, cache usage.
7. **Post-round jobs (async):** compaction for any thread over its threshold (§8.4), seeding for newly entered
   characters (doc 11 §2.3).

**Latency:** two sequential stages (characters in parallel → streamed narration). The classic engine worst case is up to three storyteller calls plus consults, and the
player sees nothing until the end. The heavy background scribes are gone; the only post-round work is occasional
compaction.

**Requests per round** matter for rate-limited free models (OpenRouter `:free`: 20 per minute; 50 per day
without purchased credits, 1000 with; doc 12 §6.1).

| Case | Calls |
|---|---|
| Typical round | 1 narrator + 1 per called character (≤ `maxCharactersPerRound`). With 3 characters: **4**. |
| Occasional | + distributor (broken block), + compactor (per thread over its threshold), + seeder (new character) |
| Dialogue mode | **1** per exchange; 1 narrator call at wrap-up |

The UI shows the day's request count per provider (doc 12 §6.1) so a free quota running out is visible before it
fails.

### 5.1 Who gets called (the gate)

Reuses `shouldInvokeNpc`. A present character is called when any of these holds:

- it has no reply yet in its thread (just created or just entered);
- the player's speech or `do` mentions it;
- its pending brief is non-empty and the narrator listed it in `spotlight` (§9.3);
- it has a reason of its own (§5.1h);
- the user forces it (UI: tap the character chip).

Having acted last round is no reason (it used to be; settled after a play test). A character called may still
**pass** (§5.1h).

Present but not called: no call, but its pending brief stays pending, so the next time it is called it reads
everything it witnessed, in order. Cap: `maxCharactersPerRound` (default 4; spotlighted characters first).

**A new order every round (settled after a play test).** The present characters are shuffled at the start of each
round: the order breaks ties for who is called under the cap, and it is the order the narrator reads them in and
the order the lines heard are delivered. The same order every round made the narrator go round the same circle. A
replayed round (§10a) keeps its first order; tests pass a fixed random source.

Whoever the player spoke to is read first, the rest in the round's random order. (An "Order this round: … tell them
in this order" line used to follow. It made the prose go round the room one character after another, so it is gone:
the storyteller decides the order, §5.2b.)

### 5.1b Who is being spoken to (the director)

The gate above calls everyone who is new or acted last round, and the player's words reach everyone with no
addressee. So when the player asked one girl her name, all three people present answered. The player can't name
the addressee either: they may not know the name yet (doc 11 §2.5). Before the gate, the round works out **the
direction** of the player's words:

1. **Obvious cases, no AI call:**
   - no speech (only an action): no direction, the gate works as above;
   - only one other person present: them;
   - the player's message names someone present: by a #handle, a name the player knows, or their known-as label
     ("the wary woman");
   - pure speech (no action) when exactly one person spoke to the player last round: a reply to them.
2. **Otherwise a director** (role `director`, Light tier, prompt `minds-director`, a stateless helper) reads the
   people present as the player knows them, the last lines spoken (who said what to whom) and the player's
   message, and answers `{ "to": ["#handle"], "all": false, "react": ["#handle"], "why": "…" }`. If it fails,
   there is no direction and the gate works as above.

**What the direction changes:**
- **The gate:** when the words are for particular people, those are called, plus anyone the director says would
  react, the narrator's spotlight and forced characters; nobody else (no "first appearance" calls, no reasons of
  their own). `all` calls everyone (capped).
- **What everyone hears:** the player's line carries its direction, `#tall-stranger: "What's your name?" (to
  #elf-girl-in-green)`, live and in the *Heard* lists; the narrator reads "says … to #…".
- **The character prompt:** words said to someone else aren't yours to answer: react, or cut in only when you
  really would.
- The turn records it (`meta.direction`: to, all, react, and whether it came from a rule or the director).

### 5.1c Briefs carry perception only

A brief tells a character what it perceived: what it saw, heard and felt in its body, and the outcomes that touch
it. It never says what the character thinks, plans, concludes or wants: that is the character's own mind's job. (A
play test brief said "You're calculating: is this a scam?"; the character then acted out the narrator's thought.)
The narrator and distributor prompts say so, and a soft check (like the he/she check) flags briefs that tell a
character its thoughts ("you're calculating", "you decide", "you wonder") and reminds the narrator next round; the
brief is still delivered.

### 5.1d Places and things (settled after a play test)

A play test's Memory tab filled with empty duplicates: "Agnes's stuffed rabbit" and "Agnes's stuffed rabbit
(Bun)", "Caseworker's clipboard" and "Caseworker's clipboard (removed)". The narrator was never shown which places
and things already existed or their #handles, so it named them afresh each time, and marked a removal by renaming.

- **The narrator's round message lists them:** `Places and things (reuse these #handles):` the location, the
  things in view, then up to 12 other known places and things, most recently touched first (`#handle (name) —
  line`). Things that are gone are left out.
- **`objects` matches what exists** by #handle, by name ignoring case and a trailing parenthesis ("(Bun)" becomes
  an alias), and by the handle its name would get. A trailing "(removed)", "(gone)", "(destroyed)", "(lost)" or
  "(taken)" marks the thing gone instead of creating one. `"gone": true` is the proper way.
- **The Memory tab in a Minds story** shows what Minds keeps: places and things with their public line, whether
  they are here, in view or gone, and (advanced mode) how many thoughts mention them; edit the name and line,
  mark gone or back, merge a duplicate into another (its thoughts' tags follow), delete. No facts, no
  promote/demote: those belong to the legacy engines. Characters live on the Cast tab.

### 5.1e How much each character says (focus tiers, settled with the owner)

Every called character used to get the same "short" rule and the same 80-word cap: the one the player talks to
was too terse, bystanders too chatty. Each called character now gets a **focus** for the round, worked out from
what the round already knows:

| Focus | When | Speech | Action |
|---|---|---|---|
| **sole** | the dialogue partner; the only one the player addresses (no one else called by the player or the narrator); or given the floor (⚡⚡) | ~240 words | ~50 words |
| **lead** | spoken to by the player (with others), made to act (⚡), or spotlighted by the narrator | ~120 | ~25 |
| **part** | the player spoke to everyone, mentioned them, they just entered, or they have a reason of their own (§5.1h) | ~40 | ~15 |
| **background** | only reacting | ~15 | ~10 |

- The round message ends with one line saying the focus and how much to say ("You have the floor: say and do as
  much as {{name}} naturally would, up to about …"). The numbers are ceilings, not targets: a taciturn character
  stays brief.
- The reply is held to the tier's limits (cut at a sentence end).
- **Story options → Minds engine → character verbosity** (1–5, default 3) scales every tier (×0.5, ×0.75, ×1,
  ×1.5, ×2).
- ⚡ on a character card cycles: off → act next round (lead) → give them the floor (sole) → off.
- The narrator does not mark minor characters (settled with the owner: not now).

### 5.1f Who is here, and who can perceive (settled after a play test)

The play test: a character who had fallen asleep kept hearing everything and acting, and turned up in the scene as
if awake; someone who had left stayed "here". Every present character got every word spoken and a brief, and could
be called, whatever their condition; presence only changed when the narrator remembered `cast.exit`.

- **Awareness** (`character_sheets.awareness`, migration `019-minds-awareness.sql`): `awake` (the default),
  `asleep` or `unconscious`. The narrator sets it in the block, `"awareness": { "#handle": "asleep" }` (and
  `"awake"` to wake someone); you set it by hand on the character card. Synonyms are read leniently (sleeping →
  asleep; knocked out, fainted, passed out → unconscious; woken, conscious → awake).
- **Someone who isn't awake** (from the start of the round):
  - is never called: not by the gate, the director ("to everyone" leaves them out), a spotlight or ⚡/⚡⚡, and a
    conversation (§7) can't start with them;
  - hears nothing and learns no names from speech;
  - gets nothing in their thread: no brief, no *Heard* list, no "Nothing notable changes". A brief the narrator
    writes for them anyway is dropped, and the narrator gets a note to wake them in the block if something wakes
    them;
  - shows on the narrator's sheet as `Asleep: perceives nothing and can't act…`, and in the other characters'
    *Here:* line as `(asleep)` or `(unconscious)`: anyone present can see it.
- **Changes within a round:**
  - awake at the start, asleep or unconscious by the block: they lived through the round, so their brief and the
    words they heard are delivered, followed by "Then you fall asleep." / "Then you lose consciousness.";
  - not awake at the start, woken by the block: they slept through the round, so what was said is not delivered;
    "You wake up." / "You come to." and their brief (what they notice as they wake) are;
  - a newcomer who enters not awake gets "You are asleep." / "You are unconscious." instead of an arrival.
- **Set by hand** (the card): their thread gets "You fall asleep." / "You lose consciousness." / "You wake up.", the
  narrator a note ("#marta is now asleep (set by the player).").
- **Here or not, by hand** (the card's *Here* switch; presence is still scene membership, which the narrator
  changes with `cast.enter` / `cast.exit`):
  - out: they leave the scene; the narrator is told they are gone and not to bring them back unless the story
    does; their thread gets "You are no longer at <place>: you have gone elsewhere.";
  - in: as when adding a character who is here now (doc 11 §2.2): "You have just arrived at <place>." and a note for
    the narrator to bring them in.
  - The player's character is always here.
  - The Cast tab lists everyone met under *Here* and *Elsewhere* in both modes (before, *Elsewhere* was advanced
    mode only), so someone moved out can be brought back; the chips mark 💤 asleep and 😵 unconscious, and the card
    disables Talk and ⚡ for them.
- The narrator prompt: "When a character falls asleep, faints or is knocked out, set their awareness; wake them the
  same way. Someone who isn't awake perceives nothing and does nothing: no brief, no words, no actions. When
  someone leaves, put them in cast.exit." The fallback block (distributor) and the block revised after an edited
  reply (reviser) carry `awareness` too.

### 5.1g The roll call: here, nearby, away (settled with the owner)

The play test: the player climbed to the attic, both characters said they were leaving, and four rounds later both
were still "here" and still called. Presence, sleep and condition only moved when the narrator remembered a field,
often rounds late.

- **Everyone has a place:** `here` (in the scene with the player; still the scene's own list), `nearby` (out of the
  room, but within earshot or a step away) or `away`, with `where` in a few words. Stored on the sheet (`nearby`,
  `whereabouts`; migration `021-minds-whereabouts.sql`).
- **Every round the narrator calls the roll** for everyone here or nearby: `"roll": { "#marta": { "place": "away",
  "where": "in her room", "awareness": "asleep", "state": "same", "hears": false } }`. It counts at once, in the same
  commit, after a scene break or a new location: when the player goes elsewhere, only those said to come along are
  "here". `state: "same"` leaves the state alone (a character's own words about itself stand). `cast.exit`,
  `awareness` and `state` are still read; the roll wins.
- **A character can say so itself:** `"leave": "to the stables"`, `"sleep": true` in its reply. The narrator sees it;
  if its roll call says otherwise it is asked about it next round, and if nothing was recorded at all, what the
  character set out to do stands.
- **Nearby:** called only when made to act, spotlighted or called out to by name; gets what was said only when the
  narrator marks `"hears": true`, and a brief only when given one. Its own message says it is not in the room. The
  narrator's message lists who is nearby and where, and who is elsewhere.
- **Everyone is told** when their place changed ("You are no longer with the others (in the stables)."; "You have
  come in: you are with the others now").
- **By hand:** the card has Here / Nearby / Away and, for someone not here, where in a few words (`PATCH …/minds/:oid`
  with `place` and/or `whereabouts`; the character and the narrator are told; an empty one leaves it to the narrator).
  Nearby and whereabouts show in advanced mode only: the player may not know who is behind the door.

### 5.1h A reason to act, and passing (settled with the owner)

The play test: characters almost never didn't act, and each got its own paragraph even from another room.

- **Reasons of their own** (besides being spoken to, mentioned, spotlighted, new, or forced): another character spoke
  to them last round; they are in a conversation with the player (they spoke to the player last round); the
  player's words or actions touch a topic of their agenda or of a thought of importance 8+ (by tag; the player's own
  #handle doesn't count).
- **Nobody has one:** one of those present gets the moment ("a quiet moment", random order), so someone can take the
  initiative in a scene the player only watches.
- **`"pass": true`**: the character stays out of it. No words, no action; its thoughts, state and variables still
  count. The prompt says that being passive is normal, and the focus lines for *part* and *background* offer it.
- The others cost no call. The narrator gets them in one line each, with "no need to mention them".

### 5.2 Settled while building M4

- **The player's words, once.** A called character hears the player's words in its round message ("Right
  now"), so its brief's *Heard* list leaves them out; characters not called get them in the *Heard* list.
- **The opening round.** The first round of a story with an empty message carries an out-of-character note
  asking the narrator to set the scene and bring in the first characters (`cast.enter`, with briefs). The client
  sends that empty message automatically when a story with no turns is opened.
- **Narrator changes are computed from the start of the round** (the state the narrator saw); a character's own
  change to the same key that round is logged as *overridden*.
- **Names and handles in the block** are resolved leniently: `#handle`, the character's name, or a slug of the
  name; `#player` / `player` mean the player character. Unknown holders are recorded in the turn's
  `blockProblems`, never fatal.
- **Turn meta** keeps the gate's choices and reasons, every declaration (with errors and parse problems), the
  parsed block, where it came from (`narrator` / `distributor` / `fallback`), and change counts.
- **Scene items** are stored on the scene (`items_json`, migration 009); the narrator's `scene.location` and
  `scene.items` create roster objects for names it hasn't introduced.

### 5.2b One scene (settled with the owner)

The play test read as one storyteller paragraph followed by a mismatched paragraph per character, each talking as if
alone. The characters declare in parallel, so somebody has to make a scene of it: the narrator.

- **What characters bring is material:** `say`, `intent`, plus `want` (what they are after and how they come across)
  and `keep` (the one line that must stay word for word: a vow, a threat). The narrator may shorten, reword, split,
  move, postpone or drop lines, keeping voice, meaning and intent.
- **Weight:** each acting character carries one, from its focus (the centre / close to it / supporting / a brief touch
  or nothing). It is advice: nobody is owed a mention, a line or a paragraph.
- **The narrator writes the small things itself:** glances, gestures, a muttered word, an obvious short answer, for
  characters who didn't act too.
- **Limits:** no big decisions, promises, confessions or changes of heart for a character; nobody uses what they don't
  know; never the player's words or actions.
- **Memory follows the text.** `"said": [{ "who", "to", "text" }]` lists the dialogue as it stands in the prose. A
  line counts only if the prose bears it out; a declared line that is in the prose but missing from the list is added;
  the player is never quoted by it. That is what everyone hears, what the director and the gate read next round
  (`meta.said`), and the speaker is told when it differs: "What you actually said: …", "What you meant to say went
  unsaid: …", "You said: …". With no list at all the lines stand as declared.
- A `keep` line missing from the prose: the narrator is told next round.

### 5.3 The record check

A narrator busy with prose forgets parts of the block, and what it forgets goes stale. After the block is read, the
app looks for gaps: someone here or nearby without a roll-call entry, a world variable without a value (doc 11
§4.10), dialogue without `said`. Any gap: **one light call** (the distributor's role and tier, prompt `minds-record`)
reads the prose and fills in only that; nothing missing, no call. The narrator is reminded next round. If the call
fails, the round goes on: §5.1g's and §5.2b's fallbacks apply. Turn meta: `recordGaps`.

## 6. The player's input

One input box, three lanes, parsed mechanically:

| Lane | Syntax | Who sees it |
|---|---|---|
| **Say** | text inside double quotes `"…"` | Narrator; present characters (heard immediately, §2 proposal) |
| **Do** | everything else | Narrator only. Characters learn the outcome from their brief. |
| **OOC** | text inside double parentheses `((…))` | Narrator only, as an out-of-character note ("make it rain", "skip to evening") |

Making it obvious:

- the empty box's placeholder reads `"Say this" · do that · ((note to narrator))`;
- a live preview under the box splits the text as it will be read: **heard:** … / **doing:** … / **to narrator:**
  …, so a stray quote can't leak an intention;
- a small **?** next to the box opens the syntax entry of the help panel (§11.1).

Empty input = "continue / wait".

**Order (settled after a play test).** The lanes used to be joined: every quoted part became one line of speech and
every action one list, so the narrator always wrote the player's words first and the actions after, whatever
order they were typed in. The input is now also kept as ordered **beats**: `I set a coin on the counter. "A room,
please." I watch her hands. "And a meal."` → 1 does · 2 says · 3 does · 4 says.

- The narrator's round message lists the player's beats numbered, in order; its prompt says to keep that order in
  the prose, interleave words and actions, and let each beat land on what the one before changed (a character
  may cut in between).
- Characters hear the player's lines as separate utterances, in order, with `…` where something happened between
  them (`#tall-stranger: "A room, please." … "And a meal."`). They still don't see the player's actions before
  they declare: an action is an attempt until the narrator resolves it, and a stealthy one must stay unseen.
- The joined `say` / `do` stay for everything that reads them (the director, name learning, older turns).
- A character's reply may use `beats` too (§9.1), so its words and actions keep their order.

## 7. Dialogue mode (manual)

**Entering.** The user taps a present character's chip → "Talk". The UI switches to chat bubbles. The round
loop pauses.

**Each exchange.**

1. The player's line (speech, plus an optional short gesture outside quotes) is appended to the partner's thread.
2. One call to the partner (its tier), reply `DialogueReply` (§9.2): `say`, `gesture` (small visible action, no
   outcome), optional `state` and thought operations.
3. The reply shows immediately as a bubble. Clock +1 minute per exchange.

No narrator, no referee, no other characters are called.

**Leaving** (any of these):

- the user taps "End conversation";
- the partner's reply sets `act` (it wants to do something consequential) — the app ends the dialogue and starts
  a normal round with that intent already declared;
- the player types an action with "Act" instead of "Say" — same thing, normal round with the player's `do`.

**Wrap-up.** One narrator call with the dialogue transcript appended to its thread. It returns short bridging
prose (optional, may be empty) and a block: briefs for **bystanders** (what they overheard or noticed), state
and variable changes, tags. The partner's own thread already holds the whole conversation, so it gets no brief
unless something happened around it.

**Settled while building M5** (`src/minds/dialogue.ts`, the wrap-up in `src/minds/round.ts`):

- **Each exchange is its own turn** (`meta.mode: 'dialogue'`, `meta.partner`, `meta.reply`), so rewind and edit work
  on single exchanges. The server keeps no dialogue state: the open conversation is the run of dialogue turns at
  the end of the story. The client sends `turn.submit` with `dialogue: { partner }`.
- **The partner's round message** carries its waiting briefs as usual, then `Right now:` with the player's line
  (`#kael Kael: "…" (gesture)`), and asks for the conversation format (§9.2). The reply is stored byte-exact in its
  thread; `state` and memory operations apply as in a round; the player reads `Marta: "…" (gesture)`.
- **Ending is just a normal message.** Any normal turn after open dialogue turns is the **wrap-up**
  (`meta.mode: 'wrapup'`): nobody is called; the narrator's round message gets the transcript and the instruction
  to bridge back, resolve what the player (and the partner, if it acted) now try, and brief every bystander. An
  empty message = "End conversation"; text sent with **Act** = the player's action. When the partner's reply has
  `act`, the client ends the conversation itself and sends the wrap-up; the act is the partner's declaration.
- **The player's line in dialogue** follows the input syntax (§6): speech in quotes, a gesture outside them, an
  OOC note in `((…))`. The OOC note reaches the narrator at the wrap-up (in the transcript), never the partner.
- **UI:** tap a character in the Present bar → confirm → a banner ("💬 Talking with Marta — only they hear you",
  End conversation, Act); Send becomes Say. An open conversation is restored after a reload.

**TODO (automatic dialogue mode):** detect a conversation (the player addresses one character with speech only,
twice in a row) and suggest entering dialogue mode; later, switch automatically. Not in v1.

## 8. Threads and context assembly (cache layout)

Every thread has the same shape, and each part is **append-only**:

```
[ system ]   frozen: rules, output contract, the agent's description, scenario variable definitions
[ recap  ]   present only after a compaction: "what you remember so far" + your sheet at that point
[ log    ]   round message, reply, round message, reply, …   (stored exactly as sent and received)
[ newest round message ]   the only uncached part of a request
```

Why this works with every provider: Anthropic's automatic caching and its explicit breakpoints, OpenAI's
automatic prefix cache, and DeepSeek's disk cache all reuse an **unchanged prefix**. DeepSeek creates cache units
at the end of each user input and each model output, so a thread that only appends hits at every boundary
(details in doc 12 §6). Nothing volatile (clock, dates, changing summaries) is placed before the log.

**Rules (enforced by tests):**

- Messages are stored as the exact strings sent and received; the builder never re-renders old messages.
- Rendering is deterministic: sorted keys, stable ordering, no timestamps in the system prompt.
- Adjacent same-role messages are merged by one fixed rule (newline join), the same every time.
- Edits that rewrite the system prompt or old log messages (description edits, editing a past brief in advanced
  mode) are allowed. They cost one cache miss and are marked in `thread_log`.
- **Building is read-only.** `buildCharacterCall` / `buildNarratorCall` (`src/minds/builders.ts`) only read, so the
  advanced-mode "next prompt" preview uses the same function as the round. `commitCall` then stores the round
  message **together with** its reply (a failed call stores nothing, so no dangling message can break the
  prefix), marks the pending items delivered and the shown thoughts recalled.
- **Which thoughts a round message shows** (settled while building M3): pinned thoughts not yet visible in the
  thread are shown once ("Always on your mind"), which covers seeded and user-added pins before any compaction;
  tagged thoughts follow doc 11 §5.4. "Already visible" means shown in a round message since the last
  compaction, or written by the owner in its own reply since then.

### 8.1 A character's thread

| Part | Content |
|---|---|
| System (frozen) | Character rules (stay in character; declare, never narrate outcomes; brevity; how to use thoughts and tags), the reply contract (§9.1), **its own description**, its appearance, the definitions of the variables it can see (meaning, range, how and when it may change them). |
| Recap (after compaction) | First-person summary of what it experienced before, its pinned thoughts, its tag vocabulary. |
| Round message | ① **Here:** location, present characters (handle + appearance), items in view; ② pending brief(s) since its last call, oldest first; ③ lines it heard, verbatim, with speakers; ④ **its sheet now**: state + visible variables (short, every round), plus "not applied" notes for any rejected or clamped change it proposed (doc 11 §4.6); ⑤ **recalled thoughts**: tagged thoughts evoked this round that it hasn't been shown since the last compaction (doc 11 §5.4); ⑥ the ask: "Declare what you say and what you try to do." |
| Reply | `CharacterReply` JSON as received. |

The character sees its own earlier `remember`/`forget` operations in its own replies, so pinned thoughts created
since the last compaction never need repeating; the recap restates the full pinned list after each compaction.

### 8.2 The narrator's thread

| Part | Content |
|---|---|
| System (frozen) | Narrator rules, prose style (genre, tone, verbosity), the story's style and rules (§8.5), the round-block contract (§9.3), the premise, scenario variable definitions with their rules, the narrator's secret setup notes. |
| Recap (after compaction) | "The story so far" + the roster (handles, one line each). |
| Round message | ① the player's declaration (say / do / OOC) and the player character's sheet; ② each present character's **full sheet** (description, appearance, state, all variables including hidden ones) + its declaration (say, intent, proposed state); ③ *(later, special cases)* referee outcomes (band guidance + complication; no numbers); ④ the clock; ⑤ the narrator's evoked notes and the tags currently in use; ⑥ the ask. |
| Reply | Prose + round block, as received. |

Full sheets every round cost a few hundred tokens per character. They are cached from the next round on, and
they keep the narrator from drifting on numbers. Optimization for later: send full sheets only on entry and after
compaction, and changes in between.

### 8.3 Stateless helpers

Referee, distributor, compactor, seeder and wrap-up don't keep threads. Each gets a small, fixed system prompt
(cached across calls) plus its inputs. They are logged in `thread_log` like every call.

### 8.4 Compaction

When a thread's log exceeds its threshold (settings: `characterLogTokens` default 8k, `narratorLogTokens`
default 32k), a Light-tier compactor folds the **oldest half** of the log into the recap:

- First person for a character ("what I experienced, what I said"). It may propose pinned thoughts for anything
  important, which the character confirms or revokes on its next call.
- Third person for the narrator.

The new recap replaces the old one (it is rewritten to include it), and the folded messages are flagged
`compacted`. Cost: one cache miss for that thread on its next call. A compaction is tied to the turn that
triggered it, so rewind undoes it (§12).

**Settled while building M6** (`src/minds/compaction.ts`):

- **When:** after a round (or a dialogue exchange) commits, each thread it touched is measured (live log tokens,
  estimated); one over its threshold gets a `minds_compact` job, at most one queued per thread. The player never
  waits for it.
- **What is folded:** whole rounds (a round message + its reply) from the oldest, until they hold half the log's
  tokens. The newest round always stays live, so a thread with one round is never folded.
- **The compactor** is a stateless helper (role `compactor`, Light tier by default) with one fixed system prompt
  (`minds-compactor`, editable in Settings) for every thread, so it caches across calls. It reads whose thread it
  is, the earlier recap (to fold in) and the folded rounds (the narrator's hidden blocks left out), and replies
  `{ "recap": "…", "pins": [{ "text", "tags" }] }`. Recap caps: 350 words (character), 900 (narrator).
- **The stored recap** is the compactor's text plus what must not be lost, rendered by the server: the owner's
  pinned thoughts, a character's tag vocabulary, the narrator's roster (handle, name, appearance). The restated
  pins are marked recalled at the compaction's turn, so round messages don't repeat them. Up to three `pins` a
  character's compactor proposes become pinned thoughts (source `compactor`), shown once on its next turn under
  "Always on your mind", where it keeps or forgets them.
- **Safety:** the fold applies in one transaction, and only if the folded rows are still the oldest live ones and
  the recap is still the one folded in; a job whose turn was rewound does nothing. A failing compactor leaves the
  thread as it was (the job retries, then fails).
- **Thresholds** are in Story options → Minds engine.

### 8.5 The story's style and rules (settled with the owner)

Free text for the narrator: how to write, and rules it must keep.

- **One default in Settings** (Storyteller style; `guidelines` in the runtime settings, empty out of the box). Every
  Minds story follows it, also when it changes later.
- **A story's own text** instead (`stories.settings.guidelines`): `null` follows the default, a text (an empty one
  too) replaces it. Story options switches between the two; its own text starts as a copy of the default. It can also
  be set when creating the story, so the opening round follows it.
- **In the narrator's system prompt** as its own section (`{{guidelines}}`), stated to win over tone and the prompt's own
  advice on style and storytelling, never over the round block's format. A customised narrator prompt without the
  placeholder gets it at the end. The round message's last lines remind the narrator of it when there is one: a long
  thread of earlier prose otherwise pulls harder than an instruction that changed.
- A change counts from the next round on and costs that thread one cache miss.
- **The narrator only.** Characters don't read it (it may hold things they shouldn't know), so it doesn't shape the
  lines of dialogue mode, which come straight from the character.

### 8.6 Secret notes

`minds.narratorNotes`, per story: plans, twists and hidden truths, in the narrator's system prompt only ("only you know
these"). Written in Story options or when creating the story; a change counts from the next round on. They are apart
from the notes the narrator writes itself (§9.3 `notes`).

## 9. Output contracts

All JSON is validated with Zod; server-side clamps are listed for each. On validation failure the existing
repair-retry applies once; after that, the fallbacks of §5 step 5 (narrator) or "unavailable" (character).

### 9.1 `CharacterReply` (normal round)

```json
{
  "say": "exact words spoken aloud, or \"\"",
  "to": "optional #handle of who they address",
  "intent": "what they try to do, ≤ 25 words, or \"\"",
  "state": "optional: their physical and emotional condition now, one sentence",
  "vars": [{ "key": "resolve", "set": 6, "why": "short reason" }, { "key": "trust", "to": "#agnes", "delta": -1 }],
  "review": [{ "id": "t4", "verdict": "change", "text": "the thought as it stands now", "importance": 6 }, { "id": "t7", "verdict": "done" }],
  "remember": [{ "kind": "opinion", "about": "#agnes", "importance": 7, "text": "one statement ≤ 40 words", "tags": ["caseworker"] }],
  "want": "what they are after and how they come across, ≤ 25 words"
}
```

Only when they apply: `"pass": true` (§5.1h), `"keep": "the line that must stay word for word"` (§5.2b), `"leave": "where
to"` and `"sleep": true` (§5.1g). `revise` and `forget` (the earlier form of `review`, doc 11 §5.12) are still read.

Optionally, `"beats": [{ "do": "draws her knife" }, { "say": "Get out." }]` instead of `say` and `intent` when the
order of words and actions matters (§6): the narrator reads them in that order; `say` and `intent` are derived from
them.

Clamps: `say` and `intent` by the round's focus tier (§5.1e; at most 240 and 50 words); `state` ≤ 25 words (one sentence); at most 5 `remember` per
reply, 10 changed and 10 dropped or done; `kind` defaults to `note`, `importance` to 5 (clamped to 1–10); at most 4
active agenda items (doc 11 §5.6–5.8). `vars` may only touch variables this character can see **and** may change (doc 11 §4.4);
anything else is rejected and logged, never fatal. Whispering (`to` + private) is a TODO.

### 9.2 `DialogueReply`

```json
{ "say": "…", "gesture": "small visible action, no outcome, ≤ 15 words", "state": "…",
  "remember": [], "forget": [], "act": "optional: a consequential intent → ends the dialogue" }
```

### 9.3 The narrator's round block

Written after the prose, fenced as ```` ```round ````, never shown to the player:

```json
{
  "briefs": { "#marta": "You see the stranger…", "#tom": "…" },
  "said": [{ "who": "#marta", "to": "#kael", "text": "Get out." }],
  "roll": { "#marta": { "place": "here", "awareness": "awake", "state": "Pale and shaking, but defiant." },
            "#tom": { "place": "nearby", "where": "behind the kitchen door", "awareness": "awake", "state": "same", "hears": true } },
  "spotlight": ["#marta"],
  "world": { "alarm": 2 },
  "vars": [ { "who": "#marta", "key": "health", "delta": -2, "why": "struck by the bottle" } ],
  "tags": ["tavern", "ledger", "violence"],
  "evoke": { "#marta": ["debt"] },
  "notes": { "remember": [{ "text": "Tom is the informant", "tags": ["#tom", "informant"] }], "forget": [] },
  "cast": { "enter": [{ "name": "Guard Captain Held", "appearance": "tall, scarred, city colours" }] },
  "objects": [{ "name": "silver locket", "type": "item", "line": "tarnished, engraved with an M" },
              { "name": "#ledger", "gone": true }],
  "scene": { "break": false, "title": null, "location": "#tavern", "items": ["#ledger", "#silver-locket"] },
  "minutes": 10
}
```

- `said`: §5.2b. `roll`: §5.1g. `world`: every world variable's value after the round (doc 11 §4.10).
- `briefs`: one per present character that perceived anything. Second person, ≤ `briefMaxWords` (default 70).
  What it saw, felt and suffered, and the outcomes that touch it. Others' spoken lines are added by the app
  (§5 step 6), so briefs don't need to quote them. A character the narrator omits gets "nothing notable
  changes" plus the heard lines.
- `roll[…].state` (or the older `state` field): the final state sentence; overrides the character's own proposal for
  the same round.
- `vars`: checked against each variable's rules; the narrator may change only variables whose `changedBy`
  includes `narrator`.
- `tags`: situation tags for this round. `evoke`: extra per-character tags. Both feed recall next round (doc 11 §5.4).
- `notes`: the narrator's own thoughts (owner = narrator; same store and recall as characters' thoughts).
- `cast.enter`: creates a roster object + sheet; a seeding job fleshes it out. `cast.exit` (still read) is
  the roll call's "away".
- `objects`: new roster items (handles assigned by the app), or existing ones by #handle to update their line;
  `"gone": true` when one is destroyed, taken away for good or no longer exists. `scene.items`: what is in view;
  feeds the "Here:" line and thought recall (doc 11 §6). See §5.1d.
- `vars` entries for relation variables carry `"to"` (doc 11 §4.9).
- `minutes`: in-game minutes this round spans; missing → default. (`time` is still read; it was renamed because a
  scenario may have a variable called time.)

### 9.4 Referee (later: special cases)

**Not in v1.** Planned for special cases, e.g. contested or high-stakes attempts that the narrator (via a block
field) or the user (via a button) flags for a roll. The code it builds on (`resolution.ts`, the adjudicator) stays
in the repository. Sketch:

Input: a list of `{actor, action, sheet excerpt}`, the location, and the round context in one paragraph. Output:

```json
{ "rulings": [ { "actor": "#player", "action": "…", "ruling": "trivial" },
               { "actor": "#marta", "action": "…", "ruling": "roll", "chance": 35,
                 "complication": "…", "factors": ["…"] } ] }
```

The existing adjudicator prompt (realism over drama, physics not morals) carries over, extended to many actions,
and reads numeric variables (skills, health) as factors.

## 10a. Revert, remove and edit (settled with the owner)

Before: ↻ regenerate and Edit (below Send) restored the state from before a turn, and the replaced reply was lost
for good (a regenerate that failed on an overloaded provider lost a good reply); × and ✎ only changed the
transcript, so the minds kept what was removed or edited.

- **One undo slot per story, usable once.** Before any destructive action (↻ on any reply, Edit, × on the last
  exchange, ✎ on the last reply) the app saves the full current state: everything a pre-turn snapshot holds, the
  thread messages, recaps and change-log rows the action would delete, the turn rows and their own snapshots.
  **↶ Revert** under the last message ("Bring back the previous reply", "Restore the removed exchange", "Undo the
  edit") restores it exactly. A new message, or another destructive action, replaces the slot; Revert empties it.
- **× on the last exchange** is a real undo of that turn (like Edit, without putting the text back in the box).
- **✎ on the last reply** brings everyone up to date: the turn is taken back to its start, a light AI call revises
  the hidden round block to match the edited prose (briefs, states, variables, newcomers, places), and the round
  is committed again with the characters' replies kept byte-exact. Everyone's brief and memory then follow the
  edit. Revert brings back the original.
- **✎ on the last player message** is edit and resend (Edit).
- **Older messages:** × and ✎ stay transcript-only (the minds keep what happened; cutting rounds out of the middle
  of their threads would corrupt them), and Revert can bring one back.
- **Background jobs** (seeding, compaction) started by a turn that was undone do nothing.

## 10b. The Back button (settled after a play test)

On Android, Back with a dialog or the side panel open used to leave the page behind them and keep the overlay open.
Each dialog, and the side panel on a narrow screen, now adds a history entry when it opens, so Back closes the top
overlay first (a dialog through its own Close or Cancel); closing it by hand takes the entry back out. Backing out
of a new story's "Who do you play?" form leaves the story waiting (the 🎭 chip opens the form again).
`client/dist/back.js`.

## 10c. Review each reply before it is applied (settled with the owner)

An advanced-mode option, per story: `minds.reviewReplies` (⚙ story options → Minds engine, shown only in advanced
mode). The client sends `review: true` with a turn (`turn.submit`, `turn.retry`) only while advanced mode is on in
that browser and the switch is on; the server holds a round only when both say so.

- **Where it stops:** after the narrator has written (the player has read the reply), before step 4 (the round
  block) and the commit. Nothing is written but the turn: status `review`, narration = the prose, and `meta.review`
  = the narrator's whole reply, the called characters' raw replies, the direction and the present order (enough to
  replay the round, as ✎ on the last reply does, §10a).
- **✓ Accept** (`POST /api/stories/:id/turns/:turnId/accept`, optional `narration` to save an edit in the same
  call): the turn is taken back to its start and the round replayed with those outputs (no director, character or
  narrator call). Unedited: the narrator's reply is used as it is (no revision). Edited (the narration differs from
  what the narrator wrote): the edited prose goes in, and a light model revises the round block to match; with no
  block the first time, the distributor writes one from the edited prose. Accepting gives the turn a new id.
- **While a reply waits:** a new message is refused ("accept the last reply first"). ✎ on the reply changes only its
  text (no Revert slot: nothing was applied); ✎ on the player message is edit-and-resend; × removes the exchange
  (nothing to restore) and puts the message back in the box; ↻ writes it again, waiting again if review is still
  on. The state survives a restart (it is in the turn row).
- **Not held:** dialogue-mode exchanges, and legacy engines. Background jobs (seeding, compaction, natures) are
  only queued at the commit, so none runs on an unaccepted reply.
- **If the accept fails** (a cancel; a failed revision is not a failure: the original block stands), the
  turn ends as a failed attempt; ↻ Retry writes it again.

## 10d. The record of every round (settled with the owner)

- **Every round's snapshot is kept** in a Minds story (legacy stories: the last 16), gzipped, so any round can be
  written again, returned to or branched from. Rounds whose snapshots were already pruned can't be restored.
- **Every round's values** go into the turn's meta (`record`: story time, place, every variable per holder, where and
  how everyone was, their states), as the round ended. A variable that didn't exist yet isn't there: N/A. It goes and
  comes back with its turn. **No AI ever sees it**, and the transcript the page loads leaves it out.
- `GET /api/stories/:id/history` (`src/minds/history.ts`) returns it as a table: what the player may see, or everything
  with `?advanced=1`. Rounds from before the record are rebuilt from the change log (values and states; who was present
  from the round's own notes) and marked.
- **UI:** Cast tab → 📈 History: pick the world, a character or a pair; one row per round, changes highlighted. A
  graph over rounds or story time is later (§14).
- Row numbers of messages and changes are never reused (migration `022-rowid-floors.sql`): snapshots rely on them.

## 10e. Branching (settled with the owner: a separate copy)

🌿 under a reply (or in the History table) copies the story as it stood right after that round and opens the copy;
the original isn't touched and the two share nothing.

- **The state after round N** is what round N+1's snapshot saved, or for the last round what stands now. No such
  snapshot (a round from before §10d): it can't be branched, and the button says so.
- **Copied** (`src/db/stores/branchStore.ts`, one transaction): the state, the turns and their snapshots up to N, the
  threads and the change log up to that moment, the scenario and settings as they are now. Every row gets a new id
  and every reference follows. Not copied: the Revert slot, queued jobs (a missing mind is seeded with the next
  round), the debug thread log.
- `POST /api/stories/:id/turns/:turnId/branch` → `{ id, title }`; the title is "… (branch, round N)".

## 10. Advanced mode and the POV filter

A global toggle in the header (persisted per installation). It replaces today's `debug.showThreads`.

**Visibility.**

| | Normal mode | Advanced mode |
|---|---|---|
| Story | Narrator prose; dialogue bubbles | + round blocks, referee rulings with numbers, cache stats per call |
| Player character | Description, appearance, state, its `public`/`self` variables | everything, editable |
| Other characters | Appearance; `public` variables | description, state, all variables (hidden ones marked), thoughts (active and revoked), briefs |
| World variables | `public` ones | all |
| Narrator | — | its notes, tags in use, its thread |

**Editing (advanced only):** descriptions, appearance, states, variable values (validated by type; logged as
`by: user`), thoughts (add, edit = revoke + add, revoke, pin), the narrator's notes, past briefs (costs one cache
miss), and variable definitions (the scenario editor).

**POV filter.** A selector above the transcript: `Player · Narrator · <each character>`.

- **Player:** the normal transcript.
- **Character X:** X's thread rendered as a story: the briefs it received, the lines it heard, its sheet per
  round, recalled thoughts, and its own replies (say / intent / thought operations). This is exactly what X's
  mind experienced, nothing more.
- **Narrator:** declarations, referee rulings, prose and blocks.

Each POV has two buttons:

- **Last prompt:** the exact request that was sent, from `thread_log`.
- **Next prompt:** a preview built by the **same builder function** the round will use, so preview and reality
  cannot diverge. A test pins this.

## 11. API and UI (as built in M7)

```
GET   /api/stories/:id/minds[?advanced=1]         → sheets of all characters + the world's values (filtered by mode)
POST  /api/stories/:id/minds                      { name, isPlayer?, pronouns?, appearance?, description?, state? }
PATCH /api/stories/:id/minds/:oid                 { name?, pronouns?, description?, appearance?, state?, tierId? }
GET   /api/stories/:id/variables/defs             → definitions
PUT   /api/stories/:id/variables/defs             { defs: [...] }   (scenario editor; validated, ordered)
POST  /api/stories/:id/variables/preview          { defs: [...] } → how a character and the narrator read them (not saved)
PATCH /api/stories/:id/variables/values           { changes: [{ holder, key, op?, value }] }   (advanced; logged by:user)
GET   /api/stories/:id/variables/changes          → the change log, with holder names
GET   /api/stories/:id/thoughts?owner=…&includeRevoked=1 → thoughts + tag vocabulary
POST  /api/stories/:id/thoughts                   { owner, text, tags, pin }   (advanced)
PATCH /api/thoughts/:tid                          { revoked?, pinned? }   (advanced)
GET   /api/stories/:id/pov/:oid                   → one mind's thread: recap, log, what waits for its next round
GET   /api/stories/:id/pov/:oid/prompt?which=last|next → exact prompt (advanced)
GET   /api/stories/:id/calls                      → the Threads view: one row per agent call
```

Dialogue mode needs no endpoints of its own: `turn.submit` carries `dialogue: { partner }` for an exchange and
`force: [ids]` for "act next round" (settled in M5). The WebSocket's existing `turn.status`, `turn.final` and
`minds.updated` cover the UI's needs.

UI pieces (`client/dist/minds.js`, `help.js`, wired in `app.js`):

- **Present bar:** tap a character → their **card** (what you perceive; everything in advanced mode) with
  **Talk**, **Act next round** (⚡ on the chip until the next round) and **Edit**; 🎭 is your own sheet, or the
  player-character form while there is none. 🔍 toggles **advanced mode** (per story, remembered in the browser).
- **Input preview** under the chat (Minds): how the message will be read (🗣 said · 🤚 tried · 📝 note), or the
  syntax when the box is empty.
- **Drawer tabs (Minds):** **Cast** (every sheet; in advanced mode also absent characters, the narrator's notes
  and the change log), **POV** (advanced: a mind's thread, its next and last prompt), Memory, and with Debug on
  Summaries and **Threads**.
- **Sheet editor** (advanced, and your own sheet always): name, pronouns, appearance, description, state, tier
  override, every value by type, thoughts (pin, forget, add).
- **Scenario editor** (Story options → Minds engine, or the Cast tab): templates, add / edit / reorder / delete,
  each field by type, and a live preview of what the AIs will read.
- **Story options** (⚙ Story): this story's settings, the Minds budgets and an **Expectations** group (doc 11
  §5.11), and **⚙ General settings**, which opens the Settings for every story; its pages then offer **← Back to
  the story** (remembered for the browser tab).
- **Save bars** stay at the bottom of a dialog section or settings page while it scrolls.
- **Help** (**?**) in every top bar (§11.1).

### 11.1 Help panel

A **?** button in the header opens a side panel of short, scannable entries: a few sentences and one example
each, grouped:

| Group | Entries |
|---|---|
| Playing | Input syntax (say / do / OOC, with examples) · what a round is · what the narrator decides vs what you decide · dice and chance (described, never numbers) |
| Characters | Dialogue mode (enter, exit, what bystanders notice) · the cast bar · forcing a character to act |
| Sheets | Description vs appearance · state · variables (types, visibility, who may change them) · thoughts and tags |
| Modes | Advanced mode · the POV filter · prompt viewer |
| Story setup | Scenario variables and templates · the player character · premise, tone, verbosity · style and rules · secret notes |
| Settings | Providers (DeepSeek, OpenRouter) · tiers and roles · free-model request limits · cache stats |

Rules:

- **Context links:** small **?** icons next to features (input box, Advanced toggle, scenario editor, tier rows)
  open the panel at the matching entry.
- **One source:** all entries live in one file, `client/dist/help.json` (`{ id, group, title, body, example }`),
  so text is edited in one place and the panel needs no code changes for new entries.
- **Definition of done:** a user-facing feature isn't finished until it has a help entry (CLAUDE.md conventions).
- **First run:** a dismissible one-line hint on the first story ("New here? Tap ? for how to play") remembered in
  browser storage.

### 11.2 Updates: the version check (settled after a play test)

The play test: after an update, features that were in it seemed missing (the player form's prefill). Two things
lag behind the files on disk: an open tab keeps running the scripts it loaded (pages switch inside one tab, so it
may run for days), and the server keeps the code it started with until it is restarted (a new page asking an old
server for a new endpoint got "not found", which the form ignored).

- `GET /api/system/version` → `{ commit, commitOnDisk, startedAt, client, restartNeeded }`
  (`src/util/version.ts`): at startup the server fingerprints its code (`src/`: paths, sizes, modification times)
  and reads the git commit from `.git` (no git binary needed); on request it fingerprints `src/` and
  `client/dist/` as they are now. `restartNeeded`: the code on disk is not what it runs.
- The page (`client/dist/version.js`) asks on load, every 3 minutes, when the tab becomes visible again and when
  the network comes back. A banner at the top says what to do:
  - **restart:** "PRPG was updated (to <commit>), but the server is still running the old code. Restart it (in
    Termux: Ctrl+C, then npm start), then reload this page." with Reload;
  - **reload:** "PRPG was updated. Reload the page to use the new version." when the client files changed since
    the page loaded, or the server now runs another commit.
  - × hides it until the next update. A server too old to answer shows nothing.
- The connection details (tap the dot) show the running commit and when the server started.
- The player form also keeps a copy of the last character typed on this device, used when the server has none to
  offer or doesn't answer (doc 11 §2.1).

## 12. Data model summary

Sheets, variables and thoughts are in doc 11 §7. Threads reuse the existing session tables:

- `agent_sessions` — role `narrator` | `character` (plus helper roles). For characters, `npc_object_id` = the
  character. New column `tier_id` (nullable override).
- `agent_messages` — **read back for the first time** (migration 008). New columns: `kind` (`log` | `pending` |
  `delivered` | `recap` | `recap_old`) and `compacted` (0/1); the existing `turn_id` ties a row to its round. The
  stored `content` is the exact string sent or received.
- `turns.meta` — declarations, round block, per-call timings, cache usage (later: referee rulings with numbers).
- `stories.settings` — `engine`; a `minds` block: `maxCharactersPerRound`, `briefMaxWords`, `characterLogTokens`,
  `narratorLogTokens`, `descriptionMaxWords`, `thoughtRecallTokens`, `pinnedTokens`, `maxActiveThoughts`,
  `narratorSeesThoughts`, `playerSpeechHeardImmediately`, `narratorNotes` (the narrator's secret setup notes).

**Snapshots/rewind.** The payload gains character sheets, variable values, the variable change log watermark,
thoughts (status included), and the `compacted`/`kind` flags of messages (the rowid watermark alone can't undo a
compaction's flag updates). Old snapshots without these fields restore as today.

## 13. Build order

Each milestone is committed on its own and keeps the existing engines working.

| # | Milestone | Done when |
|---|---|---|
| M1 ✅ | **Providers and tiers** (doc 12, built): multiple named connections with DeepSeek + OpenRouter presets, tiers (3 default + custom), role → tier mapping, settings migration, DeepSeek/OpenRouter specifics (thinking/reasoning switches, JSON modes, sticky sessions), cache and request-count capture. | Settings migration test proves old role bindings map losslessly. Driver tests cover DeepSeek and OpenRouter usage fields, reasoning off, whitespace-only JSON. |
| M1b | *(low priority, any time later)* **Claude via the official SDK** (doc 12 §5.1). | Request body has no temperature or prefill; cache markers present. |
| M2 ✅ | **Sheets data layer** (built) (doc 11): engine setting, sheets, variable definitions/values/change log, thoughts, snapshot coverage. | Store tests; rewind restores sheets, variables and thoughts; rule validation tests (who may change what). |
| M3 ✅ | **Thread builders** (built): system/recap/log/round-message assembly, deterministic rendering, recall selection, preview = real. | **Prefix test:** for two consecutive rounds, the earlier request is a byte-exact prefix of the later one. Preview test. |
| M4 ✅ | **Normal round** (built): parse input, gate, character calls, narrator + block, validation, distributor fallback, commit, distribution. | Replay-driver pipeline tests: briefs land in the right threads only; a hidden variable never appears in its holder's prompt; a failed character call degrades gracefully; a broken block falls back. |
| M5 ✅ | **Dialogue mode** (manual) + wrap-up (built). | Tests: exchanges call only the partner; `act` ends the dialogue into a round; bystanders get briefs at wrap-up. |
| M6 ✅ | **Compaction** for character and narrator threads (built). | Tests: threshold triggers; recap replaces folded messages; rewind undoes it. |
| M7 ✅ | **UI** (built): scenario editor, sheets, input preview, dialogue view, advanced mode, POV selector, prompt viewer, **help panel** with an entry for every feature above. | Manual smoke on desktop and phone width; http tests for every new endpoint; every feature has a help entry. |
| M8 ✅ | **Retire the old engines** (built; the owner chose "retire, delete later"): new stories use Minds only (the API forces it); a Minds story can't switch back; classic and NPC story mode keep running the stories that use them, marked *legacy*, with their own options only for those stories; a legacy story can switch to Minds (the transcript stays, the minds start fresh). Docs updated. **The dice/adjudication code stays.** | A new story is Minds; a Minds story refuses a legacy engine (400); legacy stories still play. |
| M9 | **Delete the legacy engines** once the owner has played Minds enough: the classic pipeline, NPC story mode, scribes, memory maintenance, the overseer and context planner. **Keep the dice/adjudication code.** `v1-backup` keeps everything. | Owner's go-ahead; the suite and typecheck stay green. |

## 14. TODO (explicitly later)

- **Graphs** over the record of every round (§10d), by round or by story time.
- **Alternatives within one story:** 🌿 makes a separate copy (§10e); keeping the attempts ↻ replaces, to switch between
  in place, is later.
- Converting a legacy story to Minds properly (characters → sheets, memory facts → descriptions and thoughts, the
  transcript → a narrator recap); today a switch keeps the transcript and the minds start fresh.
- The character interviewer for Minds: draft the player's sheet in ≤ 3 questions (doc 11 §2.1); today the player
  fills a form or the narrator decides.

- A sheet view on the cast chips (M7); today the chips show appearance and visible values as a tooltip.
- Show a character its tag vocabulary when it changes (doc 11 §5.3); today only the narrator gets the tags in use.
- Tell a character when the user revokes one of its thoughts in advanced mode (it stays visible in older log messages).
- Referee + dice for special cases (§9.4), reusing `resolution.ts` and the adjudicator.
- Automatic dialogue mode (detect, then suggest, then switch).
- The compactor proposing thought merges for a character at `maxActiveThoughts` (doc 11 §5); today it only
  proposes up to three pins.
- Whispering: private `say` with `to` for characters; a whisper selector for the player.
- Derived variables and triggers (e.g. "health reaches 0 → the narrator is told the character is down").
- Off-screen life for absent characters ("what were you doing meanwhile?").
- Saving and loading scenarios (variable sets, cast) as templates.
- Sending full sheets to the narrator only on change (token optimization, §8.2).
- Migrating NPC Story Mode stories (personality → description, notes → thoughts).

## 15. Open questions

None right now. Settled after review:

- the input syntax, with a help panel;
- characters hear the player's words in the same round; the narrator is blind to thoughts by default;
- the backup: branch `v1-backup`; the old engines leave `main` later;
- dice: kept in the code, out of the v1 round, back later for special cases;
- Claude moves to the official SDK at low priority.
