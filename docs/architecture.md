# moodforge architecture outline (draft)

Status: draft for review, 2026-12-01. Companion to [domain-model.md](domain-model.md).

## Summary

Three parts:

1. **Browser app** on the GM's laptop (desktop Chrome or Edge, installed as PWA), output over a Bluetooth speaker. It
   plays everything from local storage, so live play works without network.
2. **Small backend** on the existing Hetzner VPS. It holds the API keys, runs the planner and generation jobs, and keeps
   the library index.
3. **Object storage** (S3 API) for audio files and source documents. Decided: AWS S3 in Frankfurt (`eu-central-1`)
   (Norman, 2026-12-01; no Hetzner bucket exists). Hetzner Object Storage or a local MinIO would work the same, because all access goes through one
   storage interface.

Decided (2026-12-01): backend reachable at `moodforge.nhilbert.de` (subdomain of Norman's domain, pointing to the VPS);
ElevenLabs plan Creator; browser app, Bluetooth speaker, no Cast, no Railway, no ducking button, listening agent
parked, generated audio never in the public repo.

## Components

```mermaid
flowchart LR
    subgraph Laptop["Laptop (browser PWA)"]
        UI["Prep UI / Live UI"]
        ENG["Audio engine<br/>(Web Audio: 3 layer buses,<br/>2 music decks, ambience element streams,<br/>fx voices)"]
        LOC[("Local store<br/>IndexedDB: metadata, LiveState, queued feedback<br/>OPFS: prepared audio")]
        UI --> ENG
        ENG --> LOC
        UI --> LOC
    end
    SPK(["Bluetooth speaker"])
    ENG --> SPK

    subgraph VPS["Hetzner VPS"]
        API["API service<br/>(auth, library, sessions)"]
        PLAN["Planner<br/>(LLM port)"]
        GEN["Generation worker<br/>(job queue, music concurrency 2)"]
        DB[("SQLite<br/>library index, settings,<br/>scenes, jobs, usage")]
        API --> DB
        API --> PLAN
        API --> GEN
        GEN --> DB
    end

    S3[("Object storage (S3 API)<br/>audio/sha256.ext<br/>sources/...<br/>backups/db-*.sqlite")]
    LLM["Claude or OpenAI API"]
    XI["ElevenLabs API<br/>music + sound effects"]

    UI <-->|HTTPS JSON| API
    LOC <-->|presigned GET| S3
    GEN -- "PUT" --> S3
    API -- "presigned URLs" --> S3
    PLAN --> LLM
    GEN --> XI
```

### Browser app

- **Two modes** (foundations report section 2): Prep mode holds all editing, generation and approval. Live mode shows
  only scene, state, mood, ambience panel, fx pads (keys 1 to 8), the balance triangle and master volume, skip, thumbs, per-kind suggestions, and Silence. No file pickers live.
- **Audio engine** on the Web Audio API. One gain bus per layer (music, ambience, fx) into a master bus.
  - `audio/engine.ts` is what the rest of the app uses; it puts together `output.ts` (buses, levels, Silence, limiters,
    stream), `music.ts` (tracks), `ambience.ts` with `ambiencePart.ts` (backgrounds and their parts), `effects.ts`
    (single sounds) and `sounds.ts` (decoded files), and notices when the device pauses the sound. Each player ends
    its own sounds in its `hardStop`.
  - Before the speakers and before the players' stream stands a limiter (`audio/limiter.ts`): normal level passes
    unchanged, peaks never leave above full scale. The stream keeps about 2 dB free for the encoder. The normalisation
    turns a sound up only until its loudest sample reaches full scale.
  - Music: a small pool of `<audio>` elements, started silently by the tap on Start session and used again for every
    track (two for a crossfade, two more for quick skips): Safari on the iPhone may refuse a new element without a tap.
    A refused start (`NotAllowedError`) shows "Continue"; only a file that cannot be played counts against the track.
  - Ambience: one stream per active soundscape element (typically two to four at once), each with its own gain node so
    it can be switched on and off live. Bed elements alternate loopable takes with crossfades; spot elements play short
    sounds at random intervals with random gain and pan. A take fades out only once the next one is loaded; without
    one it repeats. While the device holds the sound (call, lock) nothing is started, so nothing piles up.
  - Decoded sounds are kept within a budget (`audio/bufferCache.ts`: 160 MB on phones, tablets and small machines, else
    480 MB), longest unused first out. The running and fading backgrounds and the current pads stay.
  - FX: decoded into memory at session start so a tap plays immediately (apart from Bluetooth delay, about 0.25 to
    0.5 s per the foundations report section 10).
  - Library choice: Tone.js was recommended in the foundations report for scheduling and crossfades. Plain Web Audio
    covers gain ramps and buffer playback with less to learn; Tone.js earns its place only if the ambience scheduler
    gets complex. Decide at implementation.
- **Live session** (`live/controller.ts`): what the screens call and draw. It starts the session, changes the scene and
  answers for Silence, the hard stop and interruptions. Its parts know it only as `LiveHost` (`live/host.ts`), so none
  imports it back: `music.ts` (changes of track, states) with `selection.ts` (what plays next), `ambience.ts`, `pads.ts`,
  `sceneMusic.ts` (thumbs, order, takes), `sceneSaves.ts` (storing changes) and `session.ts` (what a reload keeps).
- **Local store**: IndexedDB for metadata, LiveState and offline-queued feedback and play events; OPFS (Origin Private
  File System) for audio files of prepared sessions. `navigator.storage.persist()` on first start, result visible in
  settings.
- **Scenes in step across devices** (2026-12-01): each browser keeps and edits its own copy of the scenes, so play
  never waits for the network; the server keeps one scenes document per adventure (`GET`/`PUT /api/scenes/:adventure`,
  files named by content hash, a save names the version it builds on and is refused with 409 when another device saved
  in between; the last 20 versions are kept and can be brought back). A sync (`apps/web/src/store/sceneSync.ts`) merges three-way against what browser and server last agreed
  on (`packages/domain/src/sync.ts`): what one side changed is taken from it; where both changed the same part, added
  items stay from both and single values take this device's; with no common base nothing is deleted. A file this browser
  has no entry for is never sent as a deletion. Own files go to the server beside the sync, not in it (2026-12-29): the
  scenes are sent without the ones the server lacks (`store/portable.ts`), keep them here, and name them with the sync
  after the upload; one that cannot be sent is shown with ways out and holds up nothing else. Files a browser
  lacks are listed at once (`Asset.remote`) and fetched in the background or the moment they are needed. It runs after
  every change, when the app comes to the front, and once a minute. "Open live screen" no longer rebuilds scenes that
  exist: it syncs, then adds only what is new in the plan (`mergeBuiltScenes`, `Scene.plan_seen`). A scene
  removed by the GM takes its place out of the plan: the server sees it when the scenes are saved and marks the place
  (`PlanPlace.removed_by_gm`), so neither opening the live screen on any device nor planning again brings it back, until
  the GM puts it back in the prep view. Scenes that belong to
  no adventure, and the test-tone demo, stay in their browser.
  The adventure's name (2026-12-02) is kept in step too, but not merged: the server holds the one name
  (`PATCH /api/adventures/:id`), and `GET /api/scenes/:adventure` hands it out with the scenes, so a sync shows it. A
  rename goes to the server at once; made without a connection it is marked in the stored setup (`Setup.name_unsent`)
  and the next sync sends it before it takes the server's name. A name that only differs from the server's is never
  sent: it may be the old one on a device that has not synced since another renamed.
- **One writer** (2026-12-29): the stored scenes are changed only through `apps/web/src/store/setupStore.ts`, which reads,
  changes and writes in one IndexedDB transaction and tells every listener, other tabs too (`store/tabs.ts`). Of several
  tabs one syncs at a time (Web Locks). A new database version gets its own step in `migrate` (`store/db.ts`).
- **Downloads** (`store/transfer.ts`): one function for all, ended when nothing arrives for 20 s, checked by content hash.
  The reason of a failure (offline, full, not found, damaged, sign-in) is kept per file and shown.
- **Orders that cost credits** carry a `request_key` per click (`store/server.ts`). Without an answer the key is kept for
  an hour and sent again with the same order, so the server can tell the repeat.
- **Prepare session**: downloads the SessionManifest's files via presigned URLs and shows "42/42 files local".
  Precache, not runtime cache, because media byte-range requests bypass runtime caching (foundations report
  section 9).
- **Start session** tap unlocks audio (autoplay policy).

### Backend (VPS)

One service, one process, TypeScript on Node so domain types are shared with the browser. Behind a reverse proxy with
TLS (e.g. Caddy). Single user: a long random token or passkey, no user management. Without a token the server answers
only its own computer (`Host` and `Origin` are checked, `apps/server/src/http/guard.ts`), because any page open in the
browser there could call it.

The pages carry a Content-Security-Policy, for now as `Report-Only`: breaches show in the browser's console and in
`e2e/served.mjs`, nothing is blocked. Before it is enforced, `connect-src` has to allow for an app that is set to another
server's address (Settings), which breaks it today.

- **API**: CRUD for settings, scenes, slots, sessions, preferences; library search; manifest computation; presigned
  URLs; feedback and play-event sync.
- **Planner**: wraps the LLM port (below). Runs adventure planning and live proposal requests.
- **Generation worker**: a persistent job queue in SQLite. Music jobs limited to 2 concurrent (ElevenLabs self-serve
  limit); SFX jobs separately. On completion: measure duration and loudness, compute sha256, upload to object storage,
  insert Asset, link to the AssetRequest, record usage. Jobs survive a closed laptop, which matters for long prep
  batches.
- **Budget guard**: rejects or pauses jobs that would exceed the per-session or per-month cap from Preferences.
- **Backups**: copy of the SQLite file to object storage after changes and daily. Each installation has an id and only
  the owner writes the shared copy (`apps/server/src/backup.ts`, [s3-setup.md](s3-setup.md#restoring-the-index)).

### Object storage

- Private bucket. Keys: `audio/<sha256>.<ext>` (content-addressed, so the same file imported twice is stored once),
  `sources/<setting-id>/<file>` for adventure texts, `backups/`.
- Access only through presigned URLs with short expiry. No public read.
- Storage interface in code: `put`, `get`, `presignGet`, `delete`, `list`. Adapters: S3-compatible (covers Hetzner,
  AWS, MinIO). Switching provider is a config change plus a bucket copy.

## Ports and adapters

The domain code depends on four interfaces. Each provider is one adapter.

| Port | Operations | Adapters (first) |
| --- | --- | --- |
| `LlmPlanner` | `planAdventure(source, setting, prefs) → ScenePlan`; `proposeNearby(scene, liveContext) → AssetRequest[]`; `writeGenerationPrompt(request, setting, examples) → ProviderPrompt`; `suggestTags(asset) → Tag[]` | Anthropic, OpenAI |
| `AudioGenerator` | `generateMusic(prompt \| plan, lengthMs, opts) → audio`; `generateSfx(text, durationS, loop, opts) → audio`; `estimateCost(request)` | ElevenLabs (model ids set explicitly) |
| `ObjectStore` | see above | S3-compatible |
| `Importer` | `import(file, userTags) → Asset` | Local upload (MP3, WAV, OGG, FLAC) |

Rules for the LLM port:

- Output is JSON validated against a schema (ScenePlan, AssetRequest). Invalid output is retried once, with
  its problems named, then shown as an error. No free-text parsing. A plan with single unreadable lines is used without
  them, with a warning (`readRawPlan`): the answer is paid for. Every answer is kept in the data folder.
- The LLM never calls ElevenLabs and never decides cost. It proposes AssetRequests; deterministic code matches the
  library, estimates cost, applies budget and waits for approval.
- A ScenePlan carries the document's sections (including the ones not turned into scenes), scenes with routes,
  sub-place soundscapes, music briefs, ambience parts and sounds. Every item has a `plan` value (library, generate,
  on-demand), an English prompt, and a source reference with page and quoted passage, or `guess: true`. Code checks
  that quotes occur in the source text and, when the setting is `literal_only`, drops `guess` items and keeps items
  whose quote is not in the text on demand, with a warning.
- Prompts include Preferences (bans, style) and liked/disliked prompt examples from Feedback for the setting.
- Provider and model are a Preferences setting. Keys live only on the VPS.

## Main flows

### 1. Prepare an adventure

```mermaid
sequenceDiagram
    actor GM
    participant UI as Browser (Prep)
    participant API as Backend
    participant LLM as LLM provider
    participant XI as ElevenLabs
    participant S3 as Object storage

    GM->>UI: upload adventure text, pick setting options
    UI->>API: create Setting + SourceDocument
    API->>S3: store source
    API->>LLM: planAdventure(text, setting, prefs)
    LLM-->>API: ScenePlan (scenes, slots, fx, proposals, AssetRequests)
    API->>API: match each AssetRequest against library
    API-->>UI: plan with matches and cost estimate
    GM->>UI: edit scenes, approve requests (or use matches)
    UI->>API: approve
    loop job queue (music max 2 at a time)
        API->>XI: generate
        XI-->>API: audio
        API->>S3: put audio/sha256
        API->>API: Asset + tags, link to slot or pad
    end
    API-->>UI: progress, assets ready for review
    GM->>UI: listen, thumbs, regenerate single items
```

### 2. Prepare a session (before the evening)

GM picks the scenes expected this evening (unordered, optional scenes included), presses **Prepare session**. Backend computes the SessionManifest
(pins, query matches plus reserve, fx pads, setting defaults). Browser downloads missing files into OPFS and verifies
hashes. Ready when every file is local.

### 3. Live play

All live controls act on local data only:

- **Scene** (pick any; routes from the current scene are offered first): resolve slots (domain model, "Slot resolution"), run the scene transition.
- **State** normal / fight / success: switch music slot with the state transition; success plays the stinger and
  returns.
- **Mood**: change the mood parameter; the next pick uses it; crossfade now by default.
- **Skip**: ambience bridge transition, Feedback `skip`.
- **Ambience**: open the soundscape panel (one click); switch elements on/off, add an element, or switch the whole
  soundscape independently of the scene (until the next scene change).
- **Thumbs up / down** on the playing track: Feedback, stored locally, synced when online. Down also skips.
- **FX pad**: play from memory.
- **Silence**: two-stage panic. After the second stage nothing sounds until Resume: scene, state, mood and part changes
  only set what plays then, a sound pad answers "Stopped: Resume to hear".
- **Leaving the page**: `beforeunload` asks while a session sounds or this page is online.

Network-dependent actions, shown greyed out when offline:

- **FX on demand**: text field → library match (local first, then backend) → else generate → pad shows pending, then
  ready. The browser downloads the new file and adds it to the session's local set.
- **Nearby proposals**: backend asks the planner for requests around the current scene; shown as a list with cost;
  nothing generates until tapped.
- **Endless extension**: when a slot's reserve runs low and `auto_extend` is on, the browser asks the backend to
  generate the next track in the background.

### 4. After the session

Browser uploads queued feedback and play events. Library ratings update. Session status `done`.

## Online play

Decided 2026-12-07: players at an online table hear the session in a browser tab while the voices run on Discord.
For 3 to 6 players (at most 10), desktop browsers. Users' guide: README, "Online play".

```mermaid
flowchart LR
    ENG["GM's audio engine<br/>silence ─ stream gain ─ MediaStreamDestination"] -->|"WebRTC, Opus 128 kbit/s stereo<br/>UDP 7882 or TCP 7881"| LK["LiveKit (container next to moodforge)"]
    LK --> P1["Player page /listen/code"]
    LK --> P2["Player page …"]
    API["moodforge server"] -. "passes (JWT), DeleteRoom" .-> LK
    ENG -. "POST /api/live (token)" .-> API
    P1 -. "POST /api/listen/code (no token)" .-> API
```

- **Through the VPS, not peer to peer.** The mix exists only in the GM's browser, so it leaves from there either way.
  A relay sends it up once (about 130 kbit/s whatever the number of players), and players always reach a server with
  a public address; peer to peer would need one upload per player and a TURN relay for players behind strict NAT
  anyway. LiveKit (open source, one container) is that relay, so no media code lives in this repository.
- **WebRTC, not an HTTP stream.** About 0.3 s behind the GM, roughly in step with Discord's voices; an Icecast or HLS
  stream runs 3 to 10 s behind, so a door slam would come long after the GM says it.
- **Where the mix leaves the engine.** After Silence, before Main (`AudioEngine.streamTrack`): Main is the GM's
  headphones, Silence reaches the players, the stream has its own level. The track is marked `contentHint = "music"`
  and published with DTX and RED off, so quiet passages are not cut and no speech tuning applies.
- **Passes.** The moodforge server signs LiveKit access tokens (HS256 with LiveKit's secret, `apps/server/src/live.ts`):
  the GM's can only publish, a player's can only subscribe, both for the room of the current code. The GM's sheet still lists the players: LiveKit tells every participant who is in the room, whatever it may subscribe to (about a second after a player joins). A code is 12
  characters (about 59 bits) without look-alikes. It stays the same until the GM asks for a new link (a pinned link in
  the Discord channel keeps working); going offline or a new link ends the room through LiveKit's `DeleteRoom`.
- **What is public.** `/listen/*` (a build of its own, `apps/web/vite.listen.config.ts`, so nothing of the GM's app),
  `/api/listen/<code>` and LiveKit's `/rtc` signalling skip the sign-in in Caddy. Everything else keeps both the
  sign-in and the bearer token.
- **One sender.** The GM's identity is always `gm`; LiveKit drops the older connection when a second device goes
  online. A reloaded page never takes the stream over by itself (the phone opening the app must not cut the laptop
  off): it shows "online on another device" and offers "Send from here".
- **Lost connection.** When LiveKit's own reconnecting gives up, the state is "lost": a note on every tab, and new tries
  after 2, 5, 10, 20, 30, then every 60 s, and as soon as the network is back. Before each try the page looks whether the
  stream is still on with the same link and, with a listen-only pass, whether another `gm` is in the room; then it stays
  off or shows "online on another device". A connection ended by another device or by Go offline is never retried.
- **Loading the client.** LiveKit's client is loaded with the running session (when online play is set up), because after
  an update an open page can no longer load its version; a failure to load says so.
- **Not built:** TURN on 443 (port 443/udp is Caddy's HTTP/3; add it if a player's network blocks both 7881 and
  7882), recording, per-player volume control by the GM, a Discord bot (players would need no tab, but voice-channel
  quality and more server work).

## Offline and failure behaviour

| Situation | Behaviour |
| --- | --- |
| No network at the table | The app starts from its kept copy (`sw.js`), also when a gateway answers 5xx or nothing comes for 3 s; a sign-in goes through. Live play works from local files. Generation, proposals and sync wait. Slots reuse least recently played candidates |
| Prepared file missing (evicted) | Above "Start session" stands how many sounds are on the device, with a button that fetches the others. The sync also fetches them again. If `persist()` is denied or eviction happens in practice, wrap the same app in Tauri (foundations report section 9) |
| Generation fails or is slow | Pad or slot stays "pending" with retry; play continues with what exists |
| Storage, database or disk of the server fails | No new paid calls; finished takes stay in `DATA_DIR/spool` and are stored once it works again; the library stays readable |
| Budget cap reached | Generation buttons disabled with a note; library-only play continues |
| Backend down | Same as no network |
| Sign-in expired, wrong token | States of their own in the top bar; changes wait in the browser |
| Browser storage full | Said as such; no download is tried again until there is room. Settings can free what the open scenes do not use |
| Stored data cannot be opened, a screen fails to draw | A page that says so, with ways out; what plays goes on and Silence stays within reach |

## Extension: adventure guidance

Not built now. The domain model's section "Extension point: adventure guidance" lists what keeps it possible. In the
architecture it would add a planner operation (e.g. `extractGuidance(sections) → …`), new tables in the same SQLite
database, a text panel in the live UI, and text entries in the SessionManifest. No component needs replacing.

## Repository layout (proposal)

```
moodforge/
  apps/web/          browser PWA (UI + audio engine)
  apps/server/       backend (API, planner, worker)
  packages/domain/   shared types, slot resolution, selection scoring, transitions (pure, unit-tested)
  packages/adapters/ llm-anthropic, llm-openai, gen-elevenlabs, store-s3
  docs/
```

`.gitignore` excludes all audio formats and any local library folders. No generated audio, no source documents, no keys
in the repo. Keys come from environment variables on the VPS.

## Key design choices

**A. A thin backend on the VPS, not a browser-only app.**
- Counterargument: browser-only is less work for one user. The browser could call the LLM and ElevenLabs directly with
  keys in local storage and write to S3 with stored credentials. No server to run.
- Refuted if: Norman never runs prep batches long enough that closing the laptop matters, and is fine with keys in the
  browser. Then drop the backend and keep the ports, so it can return.
- Unknown: whether ElevenLabs allows browser calls (CORS) for music and SFX endpoints [BELEG?].

**B. SQLite on the VPS as library index, S3 only for files.**
- Counterargument: two stores to keep consistent; an S3-only design (JSON index file in the bucket) has one.
- Refuted if: the library stays small (a few hundred assets) and matching is simple enough to run in the browser on a
  JSON index.
- Unknown: library size after a year of play.

**C. OPFS for prepared audio, IndexedDB for metadata.**
- Counterargument: browser storage can be evicted; a native app cannot lose files.
- Refuted if: `persist()` is granted on Norman's laptop and a prepared session survives two weeks untouched. If not,
  Tauri wrapper.
- Unknown: Norman's laptop OS and browser.

**D. LLM proposes, code decides.**
- Counterargument: a capable model could do the library matching itself from a list, with less code.
- Refuted if: deterministic matching repeatedly misses obvious reuse that the LLM would have found. Then add an LLM
  re-ranking step over the top matches, still behind the budget guard.
- Unknown: how good tag-plus-text matching is on generated descriptions.

**E. TypeScript across browser and backend.**
- Counterargument: the official ElevenLabs Python SDK is more widely used (3,200 vs 456 stars, foundations report
  section 7); Python is also strong for audio analysis (loudness).
- Refuted if: loudness measurement or audio processing on the server needs libraries only available in Python.
- Unknown: whether ffmpeg via a Node wrapper is enough for loudness and duration (likely, not verified).

## Build order (proposal)

1. Domain package: types, slot resolution, scoring, transitions, with unit tests. No network.
2. Browser audio engine with imported test files: three layers, crossfade, skip with ambience bridge, fx pads. This is
   the part that decides whether the app feels right.
3. Backend with ObjectStore and Importer; Prepare session.
4. ElevenLabs adapter and job queue; match before generate.
5. LLM planner.
6. Endless extension, nearby proposals, feedback loop.

Status 2026-12-01: steps 1 and 2 merged; steps 3 and 4 built together as `apps/server` (runs locally first; local
file storage behind the ObjectStore interface, S3 adapter ready for deployment). Fight music follows the listening
test: a short crescendo opener, then steady fight takes.

Status 2026-12-01 (later): step 5 built as the prep view plus `apps/server/src/planner` (Anthropic adapter with
structured JSON output, a recorded adapter for tests and free trials). Only `planAdventure` exists so far; the
other LlmPlanner operations come with step 6. The plan keeps the full text of every section (SourceSection) for the
guidance extension. Re-planning keeps ids by the planner's keys, then by name; files stay with a line only while it is
the same kind of sound (`carryOver`), and the plan before is kept for one step back.

Steps 1 and 2 need no API keys and no cost, and can be tested at the table with Norman's own music.

## Open questions

- Laptop OS and browser (decides how much the eviction risk matters).
- Creator plan limits: 2 concurrent music requests; included music minutes are 147 or 62 depending on which ElevenLabs
  page applies (foundations report section 5). The first month of use will show which.

Answered 2026-12-01: domain `moodforge.nhilbert.de`; storage on AWS S3, region Frankfurt (`eu-central-1`); ElevenLabs plan
Creator.
