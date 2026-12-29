# moodforge domain model (draft)

Status: draft for review, 2026-12-01. Nothing here is implemented.

## Summary

moodforge separates three things that existing GM audio apps mix up:

1. **What the adventure needs** (Setting, Scene, Slot): written once in prep, mostly by the LLM planner.
2. **What audio exists** (Asset, in one shared Library): generated or imported, tagged, reused across adventures.
3. **What is playing now** (LiveState): scene, state, mood and layer levels, changed with single taps.

The link between 1 and 2 is a **Slot**: a rule that says "for this scene, in this state, play music like this". A slot is
not a fixed playlist. It holds pinned assets, a library query and a generation recipe, so it can be filled from the
library first and extended by generation when it runs dry. That is how playlists become endless without
pre-generating everything.

Research inputs: [foundations report](https://claude.ai/artifact/DVWYX1e14Vw7Lsgmn54MSn) (ElevenLabs API, cost,
hosting) and [GM apps report](https://claude.ai/artifact/X849f9izjvUtru6gM5RiDw) (recommendations D1 to D6, U1 to U6).
References like "D3" point to that second report.

## Three kinds of sound

Everything that plays belongs to exactly one of three layers. They differ in how they are generated, played and
controlled, so they are separate in the model, in the library and in the live UI.

| Layer | What it is | Example (tavern) | How it plays | Generated with |
| --- | --- | --- | --- | --- |
| **Music** | Composed tracks and stingers. Instrumental by default; vocals are an explicit attribute | Folk tune on fiddle and lute | Sequence of tracks from the slot, crossfaded; never stops on its own | ElevenLabs music (2 to 3 min tracks, 5 to 20 s stingers) |
| **Ambience** | The continuous sound of the place, running for as long as the scene lasts | Crowd murmur, clinking mugs, crackling fire | A soundscape of several elements playing at once (crowd, fire, rain), each switchable on and off; beds alternate takes with crossfades, spot elements fire at random intervals | ElevenLabs sound effects with `loop=true` (beds, up to 30 s), short SFX (spots) |
| **FX** | One-shot sounds the GM fires at a moment | Door slam, bell toll, bar brawl crash | Plays once on a tap, over everything else | ElevenLabs sound effects, 0.5 to 30 s |

Spot sounds belong to ambience, not to fx: the engine plays them by itself to keep the bed alive. FX only play when the
GM taps.

Ambience is not one stream. A scene's ambience is a **Soundscape**: a set of elements that play concurrently, each with
its own on/off and level. Live, the GM can switch single elements ("fire crackle off"), add an element from the library
("rain on"), or switch the whole soundscape to another one without changing the scene (stay in the Drowned Anchor's
music, but switch the ambience to "harbour at night"). This follows the element model of Syrinscape (element mix per
mood, per-element volume) and Ambient Mixer (8 channels with volume, mute and random play), both described in the GM
apps report.

## Glossary

| Term | Meaning |
| --- | --- |
| Layer | One of three output groups: **music**, **ambience**, **fx**. Their relative levels are set with one balance triangle plus a master volume. |
| State | Game situation inside a scene: **normal**, **fight**, **success**. Fixed set. |
| Mood | Tonal palette: light-hearted, mystery, horror, danger, epic, melancholic, ... Extensible list. |
| Slot | The rule that decides what plays on one layer for one (scene, state). |
| Asset | One audio file plus its metadata, in the library. |
| AssetRequest | A described need for an asset ("barking dog, large, 2-3 barks, outdoors"). May never be generated. |
| Proposal | An AssetRequest shown to the GM but not yet generated ("nearby" suggestion). |
| Soundscape | A named, reusable set of ambience elements, e.g. "Tavern, evening". |
| Ambience element | One concurrent ambience stream in a soundscape (crowd murmur, fire crackle), switchable live. Either `continuous` (a bed) or `occasional` (a spot pool). |
| UI terms | The live and prep screens call a soundscape an **ambience bed** and its elements **parts**. A scene can have several (one per sub-place). |
| Bed | A loopable ambience asset that runs continuously while its element is on. |
| Spot sound | A short ambience asset played at random intervals on top of the bed (a crow, a creaking beam). |
| Stinger | A short music cue (5 to 20 s) played over or instead of the music, e.g. on success. |

## Entity diagram

```mermaid
erDiagram
    PROFILE ||--o{ SETTING : owns
    PROFILE ||--|| PREFERENCES : has
    SETTING ||--o{ SOURCE_DOCUMENT : "planned from"
    SETTING ||--o{ SCENE : contains
    SETTING ||--o{ SLOT : "default slots"
    SETTING ||--o{ SESSION : "played in"
    SESSION }o--o{ SCENE : "includes (unordered)"
    SCENE ||--o{ SCENE_ROUTE : "leads to"
    SOURCE_DOCUMENT ||--o{ SOURCE_SECTION : "split into"
    SOURCE_SECTION }o--o| SCENE : "became"
    SCENE ||--o{ SLOT : "music per state"
    SCENE }o--o{ SOUNDSCAPE : "ambience per state"
    SOUNDSCAPE ||--|{ AMBIENCE_ELEMENT : "concurrent streams"
    AMBIENCE_ELEMENT }o--o{ ASSET : "takes"
    SCENE ||--o{ FX_PAD : "cart wall"
    SCENE ||--o{ ASSET_REQUEST : "proposals"
    SLOT ||--o{ SLOT_PIN : pins
    SLOT_PIN }o--|| ASSET : "refers to"
    SLOT ||--o| GENERATION_RECIPE : "extends via"
    FX_PAD }o--o| ASSET : plays
    FX_PAD }o--o| ASSET_REQUEST : "pending"
    ASSET_REQUEST }o--o| ASSET : "resolved to"
    ASSET_REQUEST ||--o{ GENERATION_JOB : "materialised by"
    GENERATION_JOB }o--o| ASSET : produces
    ASSET }o--o{ TAG : tagged
    ASSET }o--o| ASSET_FAMILY : "variant of"
    ASSET ||--o{ FEEDBACK : rated
    ASSET ||--o{ PLAY_EVENT : played
    SESSION ||--o{ PLAY_EVENT : logs
    SESSION ||--o{ FEEDBACK : collects
    SESSION ||--|| SESSION_MANIFEST : "prepared as"
    GENERATION_JOB ||--o| USAGE_RECORD : costs
```

Profile is a single user for now. It exists so that a second GM with their own ElevenLabs key can be added without a
schema change (see "Out of scope").

## Entities

Field lists are indicative, not final. IDs are ULIDs unless stated.

### Library (shared across all adventures)

**Asset**

| Field | Notes |
| --- | --- |
| `id` | ULID |
| `kind` | `music` \| `stinger` \| `ambience_bed` \| `ambience_spot` \| `fx`. The layer follows from the kind: music and stinger → music; bed and spot → ambience; fx → fx |
| `vocals` | Music and stinger only: `none` \| `wordless` (choir, chant, humming) \| `lyrics`. Default `none`. Generation sets `force_instrumental` when `none` |
| `source` | `generated` \| `imported` |
| `title`, `description` | Human-readable; description is the canonical "what does this sound like" text used for matching |
| `tags` | Faceted, see Tag |
| `duration_ms` | |
| `loop` | `null` or `{start_ms, end_ms, crossfade_ms}`. SFX generated with `loop=true` are loopable as a whole |
| `loudness_lufs` | Measured on ingest; playback gain normalises to a target so levels match across sources |
| `object_key` | `audio/<sha256>.<ext>` in object storage; content-addressed, so duplicates collapse |
| `sha256`, `format`, `bytes` | |
| `provenance` | For generated: provider, model id, prompt or composition plan, seed, params, job id. For imported: original filename, user note |
| `rights` | `elevenlabs:<plan at creation>` or `user-supplied`. Never public |
| `family_id` | Optional; links variants of one theme (normal and fight version of the same scene music, two takes of one prompt) |
| `status` | `active` \| `rejected` \| `archived`. Rejected assets stay for provenance but are never selected |
| `rating` | Derived from Feedback, see "Selection" |
| `created_at` | |

**Tag**: faceted, not free text only. Facets: `place` (tavern, forest, crypt, ship, city-street ...), `mood`, `state`,
`intensity` (1 to 5), `instrumentation` (strings, choir, solo-flute, synth-drone ...), `genre/era`, `element` (rain,
fire, wind, crowd, dog ...), plus free tags. The planner and the ingest step both write tags; the GM can edit them.

**AssetFamily**: groups variants. Used to keep normal and fight music of a scene recognisably related, and to avoid
playing two takes of the same prompt back to back.

**Feedback**: `asset_id`, `session_id`, `scene_id`, `state`, `mood`, `verdict` (`up` \| `down` \| `skip`),
`position_ms` (where in the track), `at`. A skip is recorded as weak negative feedback; thumbs down is strong.

**PlayEvent**: `asset_id`, `session_id`, `scene_id`, `layer`, `started_at`, `played_ms`. Drives anti-repetition.

Feedback and PlayEvent are stored and synced as typed entries of one append-only **SessionEvent** log (`id`,
`session_id`, `at`, `type`, `payload`). Scene changes, state changes, mood changes and soundscape switches go into the
same log. New event types can be added later without a new sync path.

### Preferences

**Preferences** (one per profile): default vocals policy (`none`; `wordless` or `lyrics` allowed per setting, slot or
mood, e.g. wordless choir for epic themes), preferred and banned elements ("no choir in horror"), default track
length (2 to 3 min, per the cost note in the foundations report), takes per request (default 1), crossfade defaults,
budget caps (per month and per session, in credits and USD), LLM provider and model, generation provider and model
ids (set explicitly; the API defaults are deprecated), language of the adventure text.

Preferences are injected into every planner prompt and every generation prompt. Banned elements are also applied as a
hard filter on library matching.

### Planning (per adventure)

**Setting**: one adventure or campaign world.

| Field | Notes |
| --- | --- |
| `name` | |
| `background` | Free text: world, era, tone. From the adventure text or written by the GM |
| `music_direction` | Style instruction text for music ("sparse folk instruments, no epic orchestra") |
| `vocals_default` | `none` \| `wordless` \| `lyrics`; overrides the Preferences default for this setting |
| `literal_only` | "Only what the text describes": the planner adds no ambience part or sound without a source passage. When off, it may add plausible items, each marked `guess` |
| `music_type` | Genre and instrumentation, as tags |
| `default_mood` | |
| `avoid` | Setting-specific bans, added to Preferences bans |
| default slots | One slot per (layer, state) used when a scene leaves that slot empty |

**SourceDocument**: uploaded adventure text (PDF, Markdown, plain text). Stored privately next to the library, never in
the repo: published adventures are copyrighted. Kept so the planner can be re-run. `language` records the text's
language (e.g. German); generation prompts are always written in English, so the planner translates.

**SourceSection**: a section of the document as the planner split it: `page_from`, `page_to`, `title`, `text` (the
full extracted text of the section, kept for every section, not only the quotes used for audio), `kind`
(`scene` \| `characters` \| `rules` \| `handout` \| `timeline` \| `other`), and the scene it became, if any. Sections
not turned into scenes are recorded, so the GM can see what the planner skipped.

**Scene**: a place or situation in the adventure.

| Field | Notes |
| --- | --- |
| `setting_id` | Scenes belong to a setting, not to a session (D6) |
| `name`, `summary` | Summary written by the planner from the source text, editable |
| `source_ref` | SourceRef (below) |
| `optional` | Scene may not happen at all (side location); prepared at lower priority |
| `planned_duration_min` | From the guide's time table if it has one; sets how much distinct music the slot needs before repeating (see "Endless playlists") |
| routes | SceneRoutes to other scenes |
| `default_mood` | Falls back to setting |
| `place_tags` | Used for library matching |
| music slots | Up to one per state: normal, fight, success |
| soundscapes | One or more, one per sub-place ("gate", "hall", "well"), exactly one marked default. Each may have a fight variant (crowd louder, extra "brawl" part). References, so one soundscape serves many scenes |
| fx pads | The scene's cart wall |
| proposals | AssetRequests suggested for this scene but not generated, grouped by kind (music, ambience element, fx) as the live screen shows them |

**Slot**: what music plays for one (scene or setting, state). Ambience uses Soundscapes instead (below).

| Field | Notes |
| --- | --- |
| `owner` | Scene or Setting |
| `state` | |
| `pins` | Ordered list of assets the GM chose. Always eligible |
| `query` | Tag query for further library matches, e.g. `place:crypt mood:horror state:normal -element:choir` |
| `recipe` | GenerationRecipe used to extend the slot when it runs dry, or `null` (then the slot only uses the library) |
| `mode` | `sequence` (play pins in order, then query) or `shuffle` |
| `auto_extend` | Whether background generation may add tracks during play (needs budget and network) |
| `track_count` | Distinct tracks to prepare. Default: `ceil(planned_duration_min / average track length)`, at least 2 |
| `vocals` | From the brief; falls back to setting `vocals_default` |
| `alternatives` | On-demand briefs for variants (e.g. a wordless choir version), not generated in prep |

The planner writes a slot (a "music brief") for fight or success only where the text has such a situation. Other
slots inherit the setting default, and prep and live screens show the slot as inherited.

**GenerationRecipe**: prompt template (or composition plan template for music), model id, length, `vocals` (maps to
`force_instrumental` when `none`),
variation strategy (new seed and a varied prompt line per extension), and the family to attach results to. The recipe
is what makes a playlist endless.

**Soundscape**: `name`, `owner` (library, so it is reusable across settings, or a setting), `place_tags`, `mood`,
ordered elements. Created by the planner per scene in prep, editable, and reusable: the tavern soundscape made for one
adventure is found by matching in the next one.

**AmbienceElement**: one concurrent stream in a soundscape.

| Field | Notes |
| --- | --- |
| `label` | What the GM sees: "Crowd", "Fire crackle", "Rain on windows" |
| `type` | `continuous` (loopable takes alternated with crossfades) \| `occasional` (short sounds at a random interval within `[min, max]` s) |
| `assets` | Pool of takes; two or more beds avoid an audible 30 s loop (D5) |
| `default_on` | Whether it starts with the soundscape ("initially on") |
| `condition` | Optional text from the source for when to switch it ("beast asleep: breathing on; awake: sniffing"). Shown to the GM, not evaluated |
| `gain_db` | Level within the soundscape |
| `interval_s`, `pan_range` | Occasional only: `[min, max]` seconds between sounds; random stereo position |
| `request` | Optional AssetRequest if the element is planned but not yet generated |

**FxPad**: label, icon/colour, launch mode (`trigger` \| `hold` \| `toggle`, from the foundations report section 2),
asset reference, or a pending AssetRequest while generation runs. Exactly eight pinned positions per scene, `key`
1 to 8, so each pad fires from the keyboard (U3; accepted live-screen mockup v4). Further sounds are reached via search
or on-demand generation and can replace a pinned position.

**AssetRequest**: a need, independent of whether it is met.

| Field | Notes |
| --- | --- |
| `kind`, `description`, `tags`, `duration_ms`, `loop` | What is needed |
| `origin` | `planner` \| `gm` \| `slot_extension` |
| `plan` | `library` (use an existing asset) \| `generate` (generate in prep) \| `on_demand` (description only; generated in play when tapped) |
| `prompt` | Generation prompt, English, editable by the GM |
| `source_ref` | SourceRef, or none |
| `guess` | True when no source passage supports the item. Not allowed when the setting is `literal_only` |
| `status` | `proposed` → `approved` → (`matched` \| `queued` → `generating` → `ready` \| `failed`) or `dismissed` |
| `match_candidates` | Library assets with scores, shown before generating |
| `asset_id` | Set when matched or ready |
| `estimated_cost` | Credits and USD, shown before approval |

**SourceRef**: `document_id`, `page`, `quote` (the passage the item comes from, in the source language). Every planned
item (scene, music brief, ambience part, sound) can carry one, so the GM can check why it is there.

**GenerationJob**: one call to a provider. `request_id`, provider, model, params, `status`, timings, error, cost.
Music jobs share a concurrency limit of 2 on self-serve ElevenLabs plans (foundations report section 3).

**UsageRecord**: credits and USD per job, aggregated per session and month against the budget caps.

### Play (per evening)

**Session**: one evening of play. `setting_id`, date, the set of scenes expected this evening (unordered; players
choose where to go), optional per-scene note ("ambush here"), status (`draft` \| `prepared` \| `live` \| `done`).
A session references scenes; it does not own them, so a tavern prepared for session 1 is the same tavern in session 4.

**SceneRoute**: `from_scene`, `to_scene`, optional label ("through the sewer"). Adventures are maps of places, not
sequences; the live screen offers the routes from the current scene as the likely next scenes instead of a
"Next scene" button.

**SessionManifest**: the list of asset ids, object keys and hashes the browser must hold locally for this session,
computed when the GM presses "Prepare session". Includes all slot pins and query matches of the session's scenes (optional ones included), all
elements of their soundscapes, all fx pads, setting default slots, and a reserve per slot (see "Endless playlists").

**LiveState** (runtime, persisted locally so a reload resumes): current scene, state, mood, `balance` (a point in the
music/ambience/fx triangle, stored as three barycentric weights summing to 1), `master` volume, per-layer mute, now-playing music, music queue, lock flag, and the ambience state:

- `soundscape_id`: the active soundscape. Follows the scene; the GM can switch it by hand (also to another scene's
  soundscape), and the next scene change always replaces it with the new scene's soundscape (Norman, 2026-12-01).
  No hold.
- `parts`: per element what the GM changed live (on/off, level), with the scene's value it was changed from. It belongs to
  the session: a reload keeps it; a new session starts with the scene's values. A session is over after 12 hours without
  sound (`SESSION_GAP_MS`), or when the GM presses "New session" on the start screen. An edit of the scene's own value
  (Scenes tab, another device) ends the live change of that value.
- `extra_elements`: elements added live from other soundscapes or the library ("rain on").

Each element is an independent audio stream in the engine; a typical scene runs two to four at once. Balance and master survive scene and mood changes
("recall-safe", foundations report section 2).

Layer gain = master × weight × group headroom. The mapping from weight to gain (linear or equal-power) is an
implementation detail to tune by ear; the live screen (mockup v4) shows only the triangle and the master slider.

## Rules

### Slot resolution (inheritance, D3)

When the engine needs music for (scene S, state X, mood M):

1. S's slot for (music, X), if it exists and yields a candidate for mood M.
2. The setting's default slot for (music, X), with mood M.
3. The library, by query `state:X mood:M` plus the setting's `music_type`, minus bans.
4. If nothing matches: for `fight` and `success`, fall back to the normal slot (raising intensity of the same track is
   not possible without stems) and show a "no fight music, generate?" proposal. For `normal`, play ambience only and
   show the proposal.

The prep UI marks inherited slots visibly, so the GM knows what will play (D3 counterargument).

### Selection and anti-repetition

Candidates are scored; the engine picks by weighted random among the top few, never strictly the best (which would
repeat).

```
score = tag_match            # 0..1, facet overlap with slot query + mood
      - recency_penalty      # 1.0 if played in this session in the last 30 min, 0.5 if in the last 3 tracks of any session
      - family_penalty       # 0.5 if the previous track was from the same family
excluded if: status != active, banned element, vocals not allowed for this slot, thumbs down in this slot
```

`rating` = (ups − 2·downs − 0.5·skips) / (plays + 3), clipped to −1..1. The weights are starting values to tune by ear,
not derived from data.

The rating is not part of the score. A rating below zero (skips, a thumbs-down in another slot) makes the track's wait count for
less, see below: the wait is multiplied by 2^(4·rating), 0.71 after one skip, 0.5 when a track was skipped three times
out of three, never less than 1/16. The track comes round later than its equals (after about 14 other tracks instead of
11 in a list of twelve), and it does come round. (Until 2026-12-02 the minus was in the score, where the smallest one
put a track behind all its equals for good: in a list longer than half an hour, a track skipped once was not played
again that evening.) A rating above zero makes the wait count for more: times 2^(3·rating), 1.7 after a thumbs-up. A
liked track comes round sooner and the others still get their turn. (Until 2026-12-29 it raised the score, and a dozen liked tracks
in a list of 24 kept the other twelve from playing at all.)

Most playlists are lists of equals (one mood, or no labels), so what happens between tracks with the same score decides
whether "shuffle" is one (`packages/domain/src/selection.ts`):

- Equals are ranked by how long they have waited (for a skipped track, by the part of its wait that counts): a track
  not heard yet in this session first, then the one heard longest ago; a draw decides the rest. The place of a track in its list plays no part. (Until 2026-12-02 equals kept
  their list order: an evening began with one of the first three tracks, and a list longer than about 30 minutes never
  reached its end, because its first tracks counted as fresh again.)
- "The top few" are at most three and at most half of what there is to choose from, so a track comes back only after
  most of the others. While the best candidate has not been heard yet, no track that was heard is in the draw: every
  track comes round before one repeats.
- In the draw a track's weight grows with the square of the number of tracks heard since it played. In a long list the
  few have waited about equally long and the draw is even; in a list of three (two to choose from, both kept) the
  track that waited longer is four times as likely, then nine times, so two tracks do not take turns while the third waits.

### Feedback

- Thumbs down: asset is excluded from this slot immediately, its rating drops, and if it was generated, the planner gets
  its prompt as a negative example for this setting next time.
- Thumbs up: rating rises; the prompt becomes a positive example for future recipes in this setting.
- Skip: weak negative, the track comes round later than its equals (above); the transition below runs.

No machine learning. Feedback acts through the score, the wait and through examples in LLM prompts. That is enough for one GM and
is inspectable.

### Endless playlists

In prep, a slot gets `track_count` distinct tracks, sized from the scene's planned duration so the scene can run its
expected length without a repeat. In play, a music slot keeps a queue of the next 2 tracks. When fewer than `reserve` unplayed-in-window candidates remain
(default 2):

1. Relax the query (drop the least important facet) and look in the library again.
2. If `auto_extend` and budget and network allow: create an AssetRequest with origin `slot_extension` from the recipe,
   generate in the background (about 8 to 10 s per minute of music per the foundations report), add the result to the
   slot.
3. Otherwise reuse the least recently played candidate.

The SessionManifest adds `reserve` extra library matches per slot, so offline play has variety without generation.

### Transitions

| Event | Music | Ambience | FX |
| --- | --- | --- | --- |
| Next track in slot | Crossfade 4 s | unchanged | unchanged |
| Skip | Fade out 2 s, gap 1 to 3 s, fade in 3 s | +3 dB during the gap, then back ("ambience bridge") | unchanged |
| State normal ↔ fight | Crossfade 2 s | Switch to the fight soundscape if the scene has one: shared elements keep playing, others fade in/out over 4 s | unchanged |
| Success | Crossfade 2 s to the stinger, which plays to its audible end, then crossfade back to normal; "Hold" stays. Without a success track: back after 12 s | unchanged | unchanged |
| Scene change | Fade out 3 s, then new scene music fades in 4 s | Crossfade to the new scene's soundscape over 6 s, also when the GM had switched it by hand | Playing fx finish |
| Element on/off | unchanged | That element fades in/out over 2 s; others unchanged | unchanged |
| Soundscape switched by hand | unchanged | Crossfade 4 s; lasts until the next scene change | unchanged |
| Mood change | Next track chosen with new mood; crossfade 4 s now (default) or at track end | Unchanged unless the slot has a mood-specific bed | unchanged |
| Silence (panic) | Press 1: fade all 2 s. Press 2: hard stop | same | same |

All durations are defaults to tune; no source gives preferred crossfade lengths ([BELEG?], GM apps report U1). There
is no beat-matched switching: generated tracks carry no tempo grid we can rely on.

Ambience never stops on a music event. That is what makes a skip sound like the scene breathing instead of a cut.

### Match before generate

Every AssetRequest, from the planner or typed live, first runs a library match (tag facets plus text similarity on
`description`). The GM sees matches with a "use this" button next to "generate new (~$0.xx, ~10 s)". In prep, approved
requests with a match above a threshold are auto-linked; the GM can override.

### FX on demand

Live, the GM types "barking dog". The request is matched against the library first (instant). If no match, one SFX
generation runs (generation time not published, [BELEG?]); the pad appears on the cart wall as "pending", then "ready".
The asset lands in the library with tags, so the next adventure finds it. Pre-planned fx are generated in prep.

## Key design choices

Each with the strongest counterargument, what would refute it, and what is not known.

**1. Scenes belong to a Setting; a Session is an unordered set of scenes linked by routes (D6).**
Norman's brief describes session > setting > scenes; this model inverts it to setting > scenes, with sessions pointing
in. The sample adventure (a 16-page German GM guide) is a map of places the players choose between, so the session
holds no order; routes between scenes replace a "next scene" list.
- Counterargument: an extra indirection; for a one-shot adventure, session and setting are the same thing. And some
  adventures are linear, where a fixed order would save a tap.
- Refuted if: scenes are almost never reused across sessions. Then collapse Session and Setting.
- Unknown: how Norman's campaigns reuse locations across evenings; whether linear adventures need an optional order.

**2. State (normal, fight, success) is a runtime axis of a scene with one slot per state (D1).**
- Counterargument: a scene × state matrix multiplies prep; inheritance from setting slots softens this but hides what
  plays.
- Refuted if: in play, fight music is the same generic setting track in most scenes. Then fight should be a setting
  slot only.
- Unknown: whether success is used as a stinger or a sustained state; modelled as stinger with optional "stay".

**3. Mood is a live selection parameter, not a separate scene or playlist (D2).**
Norman asked to modify mood live, so mood sits in LiveState and in every query.
- Counterargument: two axes (state and mood) are more to manage live than one playlist button.
- Refuted if: mood is never changed during play. Then it becomes a prep-time scene attribute and the live control goes.
- Unknown: how many moods per scene the library can cover without generating a mood × state × scene cube.

**4. A playlist is a Slot rule (pins + query + recipe), not a stored list.**
- Counterargument: less predictable than a fixed list; the GM cannot see exactly which five tracks will play.
- Refuted if: Norman mostly pins tracks by hand and never relies on query or recipe.
- Unknown: whether generated variants from one recipe sound like one score or like different songs (foundations
  report, recommendation 2).

**5. Proposals are AssetRequests without audio; generation needs approval or a slot's auto-extend flag.**
- Counterargument: on-demand generation is slow (about 10 s for music), so a needed track may not be ready in time.
- Refuted if: ElevenLabs streaming starts audio in 1 to 2 s, which would make live generation nearly instant
  ([BELEG?]).
- Unknown: actual SFX generation time.

**6. Ambience is a soundscape of independently switchable elements, decoupled from the scene (D5).**
Each element is a bed (alternating loopable takes) or a spot pool. SFX generation is capped at 30 s per call, so one bed
alone would repeat every 30 s; several elements and takes mask that.
- Counterargument: more generation calls (each element needs its own takes) and more to look at live. The live UI must
  keep the element list behind one click.
- Refuted if: in play Norman never toggles single elements and only switches whole soundscapes. Then elements become a
  prep-time detail and the live control is the soundscape list.
- Unknown: whether ElevenLabs SFX "loop" output is seamless in practice; how many concurrent streams a laptop browser
  plays without glitches (likely many, not measured).

## Extension point: adventure guidance

Norman's direction (2026-12-01): build the audio core first; a later version may show adventure guidance at the table
(the guide text for the current place, which characters are present, what can happen next, session progress). Nothing
for guidance is built now. These choices keep that path open:

| Later need | What the core model already provides |
| --- | --- |
| Guide text for the current place | Scene is a place or situation in the adventure, not an audio container; SourceSection keeps the full text of every section; SourceRef links items to pages and passages |
| Characters, rules, handouts | Recorded as SourceSections of kind `characters`, `rules`, `handout` with full text; a later Character entity can reference sections and scenes by id |
| What can happen next | SceneRoute already links scenes; `condition` texts on ambience parts are kept verbatim |
| Session progress and state | The SessionEvent log records scene, state and mood changes; flags such as "beast awake" become another event type |
| Offline at the table | SessionManifest can include scene and section text alongside audio |

Rules that protect this: IDs are stable ULIDs that never change on re-planning (re-running the planner updates
entities in place and marks removed ones, instead of recreating them); source text stays in the source language
(only generation prompts are English); the planner port gets new operations rather than a wider ScenePlan.

## Out of scope for this draft

- Listening agent (parked). The model leaves room: it would create AssetRequests and state-change proposals with
  origin `listener`.
- Multiple users. Profile exists as an entity; sharing generated audio between users is not allowed by the ElevenLabs
  terms anyway (foundations report section 4), so each user would bring their own key and library.
- Online play output (U6). The model does not depend on the output path.
- Ducking / talk button (decided against).
- Stems and vertical intensity layering.

## Open questions

- Vocals: when does music with voices help at the table, and when does it compete with speech? Wordless choir likely
  competes less than lyrics, but no source was found [BELEG?]. ElevenLabs Music Terms forbid prompts with substantial
  existing lyrics (s.2.1); whether generated original lyrics are usable is not checked. Candidate research task.

- Does Norman want success as a sustained state ("we won, celebrate") or only as a stinger?
- How many moods per setting are realistic? A short list per setting (3 to 5) would keep the library manageable.
- Should own imported music be eligible for auto-selection by query, or only when pinned?
- Should rejected generated assets be deleted from storage after some time to save space, or kept for provenance?
