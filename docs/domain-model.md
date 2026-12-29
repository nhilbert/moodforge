# moodforge domain model

Terms, types and rules as they are in `packages/domain/src` and used by the app. Every section describes what is implemented, except
the last two: [Not built](#not-built) and [Extension point](#extension-point-adventure-guidance).

## Summary

Three things are kept apart:

1. **What the adventure needs**: the plan (`AdventurePlan`), written by the planner and edited by the GM.
2. **What audio exists**: assets in one library, generated or imported, reused across adventures.
3. **What plays**: scenes built from the plan or by hand, and the live state on top of them.

## Three layers

| Layer | What it is | How it plays | Generated as |
| --- | --- | --- | --- |
| **Music** | Tracks and stingers, instrumental by default | One after another, crossfaded | ElevenLabs music, 10 to 300 s |
| **Ambience** | The sound of a place, made of parts | Several parts at once, each with its own switch and level | Sound effects up to 30 s; continuous parts as loops |
| **FX** | Single sounds | Once per tap, over everything else | Sound effects, 0.5 to 30 s |

Short sounds that play by themselves (a drip, a crow) belong to ambience, not to fx: fx only play when the GM taps.

## Glossary

| Term | Meaning |
| --- | --- |
| State | `normal`, `fight` or `success`. A fixed set |
| Mood | One of ten fixed moods (`MUSIC_MOODS`), also used to choose music |
| Place | An entry of the plan; it becomes a **scene** |
| Line | A `PlanItem`: one music brief, ambience part or sound of a place |
| Soundscape | A named set of ambience parts. The screens call it background; a scene can have several, one per sub-place |
| Part | An `AmbienceElement`: one stream of a soundscape, `continuous` or `occasional` |
| Take | One of several files for the same line |
| Opener | A short crescendo that plays once when a fight starts |
| Stinger | A short music cue, used for success |
| Pad | A sound of a scene; positions 1 to 8 have keys |

## Types

IDs are ULID-like strings (`newId`) and stay the same when an adventure is planned again.

### Library

**Asset** (`types.ts`): one audio file and what is known about it.

| Field | Notes |
| --- | --- |
| `kind` | `music`, `stinger`, `ambience_bed`, `ambience_spot`, `fx`; the layer follows from it (`layerOf`) |
| `source` | `generated`, `imported`, `test_tone` |
| `title`, `description`, `aliases` | The description says what it sounds like; aliases are request texts it was accepted for. Both are used for matching |
| `category` | Ambience and fx: one id from `SOUND_CATEGORIES`, about 60, cut down from the Universal Category System |
| `moods`, `intensity`, `vocals` | Music: moods, `low` / `mid` / `high`, `none` / `wordless` / `lyrics` |
| `role` | Fight music: `opener` or `bed` |
| `tags` | `facet:value` or free words |
| `loop` | Loops as a whole |
| `family_id` | Takes of one request share it |
| `duration_ms`, `loudness_lufs`, `audible_end_ms` | Measured. Playback levels to -23 LUFS; music hands over where its sound ends |
| `sha256`, `object_key` | Content hash; the same content is stored once |
| `file`, `format`, `bytes`, `remote` | The file; `remote`: known to this browser but not downloaded yet |
| `status` | `active`, `rejected`, `archived`; only active ones play or match |
| `provenance` | Provider, model, prompt and parameters, or the original file name |

### Plan

`plan.ts`. An `AdventurePlan` belongs to one adventure on the server, next to its text and its setting.

- **AdventureSetting**: `name`, `sound` (style direction), `vocals_default`, `literal_only` (no guesses), `reuse_library`.
- **PlanSection**: a section of the source with title, pages, `kind` (`place`, `characters`, `rules`, `handout`, `timeline`, `overview`,
  `other`), full text and, if it became one, its place. Nothing the planner skipped is dropped silently.
- **PlanPlace**: name, summary, pages, `mood`, `planned_minutes`, `optional`, `fight` (planned or not, and why), `routes` to other places,
  `soundscapes`, `items`, and `music` (what the GM changed in its playlists).
- **PlanItem**: a line. `prompt` is the English description used for matching and generating. `status` is `library`, `generate` (made
  before play) or `on_demand` (described only, costs nothing). `source` is a **SourceRef** with page, quote and whether the quote was found
  in the text; `guess` marks a line without a passage. `asset_ids` are the files that fill it.
- **defaults**: fight and success music for places without their own.

What the GM changed is marked (`edited`, `removed_by_gm`, `label_by_gm`, `name_by_gm`, `mood_by_gm`, `manual`), so planning again
keeps it.

### Requests

`generation.ts`, `api.ts`. An **AssetRequestInput** says what is needed. `expandRequest` turns it into one or more **RequestSpec**: fight
music becomes an opener and a bed, success music a stinger. The server stores a **RequestView** per spec, with matches, files, estimate
and one **JobView** per take.

- Request: `matched`, `proposed` (nothing found, nothing ordered), `queued`, `generating`, `ready`, `failed`
- Job: `queued`, `running`, `storing` (made, not stored yet), `done`, `failed`

Takes and lengths without other wishes (`REQUEST_DEFAULTS`; Settings changes the music lengths):

| Kind | Takes | Length |
| --- | --- | --- |
| Normal music | 3 | 240 s |
| Fight | 1 opener, 3 beds | 15 s, 240 s |
| Success | 2 | 30 s |
| Ambience, continuous | 2 | 30 s |
| Ambience, occasional | 3 | 3 s |
| FX | 1 | chosen by the model |

### Scenes

`types.ts`. This is what plays, what is stored in the browser and what is synced.

- **Scene**: name, summary, `default_mood`, `slots`, `soundscapes` (the first is the default), `pads`, `routes`, and `plan_seen` (files of
  the plan that were put in once, so what the GM removed stays out).
- **MusicSlot**: the playlist for one state. `pins` are the tracks, `mode` is `shuffle` or `sequence`, `opener` is the fight opener, `aside`
  are the tracks set aside with a thumbs-down.
- **Soundscape**: name and `elements`.
- **AmbienceElement**: `label`, `type`, `assets` (takes), `default_on`, `level` (0 to 1), for occasional parts `interval_s` and `pan_range`, and
  `condition`, a text such as "beast awake: on" that is shown and not evaluated.
- **FxPad**: `key` (position), `label`, `asset_id`, `icon`. A scene can have more than eight; the others are played by click.

### Live state

`LiveState` in `apps/web/src/live/state.ts`, kept in the browser so that a reload resumes: scene, state, mood, levels, crossfade lengths,
the running soundscape and the changes to its parts.

- **Levels**: the balance triangle holds three weights that sum to 1 (`balance.ts`); the loudest layer plays at full level and the
  others below it. Sliders are the other mode. Main comes after both.
- **Parts**: what the GM switches or turns up belongs to the session, not to the scene. It survives a reload and ends after 12 hours
  without sound or with a new session. An edit of the scene's own value ends it too.

**LoggedEvent** (`SessionEvent`): an append-only log in the browser of plays, feedback and changes of scene, state, mood and
soundscape. Only plays are used so far, for the wear-out of music.

## Rules

### Which music plays

1. The scene's slot for the state, if a track in it can play.
2. Otherwise the scene's normal music.

A plan's default fight and success music is put into the scenes when they are built. If any track carries the chosen mood, only
those play (`moodFit`); otherwise all do, and the app offers to make some. Tracks already in this browser come before ones still to
be downloaded.

### Selection and anti-repetition

`selection.ts`, for slots that shuffle. A slot in `sequence` plays in order.

```
score = mood match          # 1 fits, 0.5 untagged, 0 does not fit
      - recency             # 1 if played in the last 30 min, 0.5 if among the last 3 tracks
      - family              # 0.5 if the track before was from the same family (the app does not pass the family yet)
excluded: set aside in this slot
```

- Equals are ranked by how long they have waited; a track not heard yet comes first, then a draw decides.
- The next track is drawn from the best few: at most three, and at most half of what there is. While the best has not been heard yet, no
  track that was heard is in the draw, so every track comes round before one repeats.
- In the draw the weight grows with the square of the wait.

**Feedback** changes how much the wait counts, not the score, so a skipped track comes round later and a liked one sooner, and the
others still get their turn: `rating = (ups - 2·downs - 0.5·skips) / (plays + 3)`, clipped to -1..1; the wait is multiplied by
2^(4·rating) below zero and 2^(3·rating) above. A thumbs-down also sets the track aside in this slot, stored with the scene, until
it is brought back. Ratings and what was heard are remembered as long as the page stays open.

### Transitions

Lengths in seconds from `transitions.ts`. The two marked with * can be changed in Settings. All are to be tuned by ear.

| Event | Music | Ambience |
| --- | --- | --- |
| Next track | Crossfade 8* | |
| Skip | Out 2, gap 1 to 3, in 3 | 3 dB louder during the gap |
| Change of state | Crossfade 2* | |
| Fight with an opener | The opener starts at once and hands over 2 before its sound ends | |
| Success | Stinger, then back to normal when its sound ends, or after 12 without one; Hold keeps it | |
| Scene change | Out 3, then in 4 | Crossfade 6 to the new scene's default soundscape, also after a manual switch |
| Mood change | Crossfade 4, unless the running track fits | |
| Part on or off | | That part fades over 2 |
| Soundscape switched by hand | | Crossfade 4, until the next scene change |
| Silence | First press: all fade out over 2. Second press: hard stop | same |

Ambience never stops on a music event, so a skip does not sound like a cut. Fx play to their end except at a hard stop.

### Match before generate

`eligible` rules out assets that cannot fit: another kind, category or vocals, a missing mood, an intensity two steps away, a negation in
one text that the other has ("no birds"), fight or success music for another state, a length off by more than a factor of two for fx.

`matchScore` ranks the rest by the overlap of words with the description and aliases, and by tags. The same category alone is worth 0.3.

- From 0.5 a match is offered as a good one, from 0.8 it is reused without asking (`AUTO_REUSE_THRESHOLD`). The best three are shown.
- Music that played in more than four sessions within 120 days counts as half a take, so a new one is made beside it.
- Decisions are logged on the server, to calibrate the thresholds later.

### FX on demand

In play, a description is looked for in the library first. If the GM orders it, one take is generated, goes into the library and onto the scene
it was asked for in, also when another scene plays by then.

### Planning again

`buildPlan` pairs the new places and lines with the previous ones by the planner's keys, then by name. What is paired keeps its id, its
files (while it is the same kind of sound) and the GM's changes (`carryOver`). What the planner no longer proposes is kept, marked
removed. `restorePlan` goes back to the plan before, with files and edits made since.

### Merging scenes

`mergeScenes` in `sync.ts` compares both sides with what they last agreed on.

- What only one side changed is taken from it.
- Where both changed the same thing, items added on either side stay, and single values take this device's.
- Something deleted on one side is gone only if the other left it unchanged.
- Without a common base nothing is deleted.

## Design choices

- **State is an axis of the scene, mood a filter.** Each scene has one playlist per state; the mood is changed in play without
  switching playlists.
- **Scenes are places, not a sequence.** Players choose where to go, so routes mark likely next scenes and there is no fixed order.
- **Ambience is made of parts.** A generated sound effect is at most 30 s long; several parts and takes hide the repetition and can be
  switched one by one.
- **No machine learning.** Feedback acts through simple, visible rules.
- **No ducking and no stems.** Both were decided against.

## Not built

- **Playlists as rules**: slots with a library query and a recipe that extends them by generating in play. A slot is a list of tracks.
- **Preparing an evening**: a session with chosen scenes and a list of files to hold. The browser fetches what the open scenes use.
- **Feedback for the planner** or for prompts: thumbs only act on the choice of tracks.
- **Bans and preferences** beyond the setting's style text and vocals.
- **A fight variant of a soundscape**, and any change of ambience with the state.
- **Proposals from the planner in play.** What is offered comes from the scenes, the plan and the library.
- **The family penalty in play**: the rule exists, the app does not pass `family_id`.
- **Several users.**

## Extension point: adventure guidance

Not built. A later version may show the adventure's text for the current place, its characters and what can happen next. What keeps
this possible:

- A scene is a place of the adventure, not an audio container; `PlanSection` keeps the full text, and `SourceRef` links lines to pages.
- Characters, rules and handouts are recorded as sections of their own kind.
- Routes link places, and conditions on parts are kept as written.
- Ids survive planning again.
- Source text stays in its language; only prompts are English.
