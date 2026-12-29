# moodforge architecture

The system as it is. What is not built stands in one place, at the end. Terms, types and rules:
[domain-model.md](domain-model.md).

## Overview

1. The **browser app** on the GM's laptop or phone plays everything from local storage, so play works without a network.
2. The **library server** holds the API keys, runs the planner and the generation queue, and keeps the library's index and the scenes
   of every adventure.
3. **Object storage** holds the audio files and backups of the index: a local folder or S3.

```mermaid
flowchart LR
    subgraph Browser["Browser (laptop, phone)"]
        UI["Screens (ui/)"]
        LIVE["Live session (live/)"]
        ENG["Audio engine (audio/)"]
        LOC[("Local store (store/)<br/>IndexedDB: scenes, metadata, event log<br/>OPFS: audio files")]
        UI --> LIVE --> ENG
        UI --> LOC
        LIVE --> LOC
    end
    subgraph Server["Library server"]
        API["HTTP API (routes/)"]
        PLAN["Planner"]
        GEN["Generation queue"]
        SPOOL[("spool/<br/>paid takes not stored yet")]
        DB[("SQLite<br/>library, adventures, scenes,<br/>jobs, usage")]
        API --> PLAN
        API --> GEN
        API --> DB
        GEN --> SPOOL
        GEN --> DB
    end
    STORE[("Object storage: folder or S3<br/>audio/, backups/")]
    LOC <-->|"JSON, signed file links"| API
    API --> STORE
    GEN --> STORE
    PLAN --> CLAUDE["Claude API"]
    GEN --> XI["ElevenLabs API"]
```

## Repository

An npm workspace. `apps/web` and `apps/server` import `packages/domain` (pure rules and shared types, no IO) and never each other.
In the web app, `ui/` may import `store/` and `live/`, not the other way round. The README lists the folders.

## Browser app

### Audio engine

Plain Web Audio, in `apps/web/src/audio`. `engine.ts` is what the rest of the app uses; it puts together `output.ts` (buses, levels,
Silence, limiters, stream), `music.ts`, `ambience.ts` with `ambiencePart.ts`, `effects.ts` and `sounds.ts` (decoded files), and
notices when the device pauses the sound.

- One bus per layer, then Silence, then Main. A limiter stands before the speakers and before the players' stream: normal level
  passes unchanged, peaks stay below full scale.
- **Music** streams through a small pool of `<audio>` elements (`mediaPool.ts`), started silently by the tap on Start session and
  used again: Safari on the iPhone may refuse a new element without a tap.
- **Ambience** plays one stream per part. Continuous parts alternate their takes with crossfades; a take fades out only once the
  next is loaded. Occasional parts play short sounds at random intervals. While the device holds the sound nothing is started, so
  nothing piles up.
- **Decoded sounds** stay within a budget (`bufferCache.ts`: 160 MB on phones and small machines, else 480 MB). What plays and the
  current scene's sounds stay, the longest unused go first.

### Live session

`apps/web/src/live/controller.ts` is what the screens call and draw. It starts the session, changes the scene and answers for
Silence, the hard stop and interruptions. Its parts know it only as `LiveHost` (`host.ts`): `music.ts` with `selection.ts`, `ambience.ts`,
`pads.ts`, `sceneMusic.ts`, `sceneSaves.ts`, and `session.ts` (what a reload keeps).

Silence has two stages: fade out, then a hard stop. After that nothing sounds until the GM resumes; choices made meanwhile only
set what plays then.

### Local store

`apps/web/src/store`. IndexedDB (`db.ts`) holds asset metadata, the scenes and the event log; OPFS holds the audio files, with
IndexedDB as fallback. The app asks the browser for persistent storage.

- **One writer.** Stored scenes change only through `setupStore.ts`, which reads, changes and writes in one transaction and tells all
  listeners, other tabs too (`tabs.ts`).
- **Downloads** (`transfer.ts`) end when nothing arrives for 20 s and are checked by content hash. The reason of a failure is kept
  per file and shown.
- **Orders that cost credits** carry a `request_key` per click. Without an answer the key is sent again with the same order, so the
  server recognises the repeat.
- **Offline start.** The build writes a service worker (`sw.js`, from `vite.config.ts`) that keeps a copy of the app. Audio, `/api` and
  `/files` are not its business.

### Scenes in step across devices

Each browser edits its own copy. The server keeps one document per adventure, with files named by content hash.

1. `sceneSync.ts` merges three-way: this browser's scenes, the server's, and what both last agreed on
   (`packages/domain/src/sync.ts`; rules in the [domain model](domain-model.md#merging-scenes)).
2. A save names the version it builds on. If another device saved in between, the server answers 409 with its document, and the browser
   merges again.
3. The sync runs after every change, when the app comes to the front, and once a minute. Of several tabs, one syncs at a time.

Files move beside the sync. Scenes go out at once without the own files the server lacks (`portable.ts`); these are uploaded one
by one and join with the next sync, so one that cannot be sent holds up nothing else. Files this browser lacks are fetched in the
background or when first needed.

The adventure's name is not merged: the server holds the one name. Test-tone scenes are never synced.

**Versions.** The server keeps the last 20 versions of each document. Going back saves the old content as the newest version, which
the devices take over like any other change.

**From plan to scenes.** Opening the live screen syncs, builds scenes from the plan (`buildScenes`) and adds only what is new
(`mergeBuiltScenes`). A place whose scene the GM removed is marked in the plan when the scenes are saved, and stays out until it is
put back.

## Backend

One Node process, `apps/server/src`. `app.ts` wires it together; `http/` reads, answers and decides who may call; `routes/` lists the calls.

### Planner

Takes the text page by page (`extract.ts`), asks the model once, and turns the answer into a plan. Planning runs in the background and
can be stopped; it is given up after an hour, or when the API sends nothing for three minutes.

### Generation queue

`generation.ts`. A request is matched against the library; what is missing becomes jobs in SQLite, in one lane for music and one for
sound effects (two calls at a time each by default).

1. Before a call: is there budget, is the storage working, can the database be written, are 64 MB free? If not, the queue waits.
2. The finished take is written to `DATA_DIR/spool` before anything else happens to it (`spool.ts`).
3. It is hashed, stored as `audio/<sha256>.<ext>`, measured, entered into the index, and only then leaves the spool.

Takes still in the spool are stored when storage works again, also after a restart. If a stopping server cannot write to its own disk, it
puts them under `unsaved/` in object storage, and the next start picks them up.

Only a rate limit, or a request that never reached ElevenLabs, is retried. After anything else the take may have been charged:
it fails and is booked at its estimate. The same holds for a take cut off by a restart.

### Database

SQLite through Node's built-in module (`db.ts`), in `DATA_DIR/moodforge.sqlite`. It holds assets, requests, jobs, adventures with their
text and plans, scenes and their versions, reuse decisions, plays, settings and the planner's usage. Structure changes are counted;
missing ones run at the start, each in a transaction, after a copy of the file was made. A database from a newer version is refused.
A lock keeps a second server off the same data folder.

### Object storage

Interface in `store/types.ts`: `put`, `get`, `exists`, `delete`, `list`. Adapters: local folder and S3-compatible.

| Prefix | Content |
| --- | --- |
| `audio/` | `<sha256>.<ext>`: the same file is stored once |
| `backups/` | Copies of the index |
| `unsaved/` | Takes a stopping server could not keep on its disk |
| `check/` | Small test files |

Adventure texts are in the database, and so in its backups. The browser never talks to S3: it downloads from the server through links that
are signed and expire after an hour.

### Backup and restore

`backup.ts` copies the index to object storage a minute after a change (ten at the latest while changes go on) and once a day.
Every index has an installation id. `backups/moodforge-latest.sqlite` belongs to one installation; any other server keeps to
`backups/<id>/` and says so. A server without an index restores the latest copy at its first start, and stops if there is a backup it
cannot use or reach.

A restored index gets a new id, takes the shared copy over, and does not make the takes that were waiting. Steps, drill and expiry:
[s3-setup.md](s3-setup.md#restoring-the-index).

## Ports and adapters

| Port | Operations | Adapters |
| --- | --- | --- |
| `LlmPlanner` (`planner/types.ts`) | `plan`, `estimate`, `musicPrompt`, `musicMoods` | Anthropic, recorded answer |
| `AudioGenerator` (`elevenlabs.ts`) | `music`, `sfx` | ElevenLabs, fake (tests, dry run) |
| `ObjectStore` (`store/types.ts`) | see above | Local folder, S3 |

### Rules for the LLM port

- **The model proposes, code decides.** It never calls ElevenLabs and never decides cost. Matching, estimates, budget and ids are code.
- The JSON schema goes into the prompt as text, because the API refuses one of this size as a structured output; code checks the
  answer. An answer that is no plan is asked for once more with its problems named. Single unreadable lines are left out with a
  warning.
- Quotes are checked against the source text. When only what the text describes is wanted, guesses are dropped, and lines whose quote is
  not found stay on demand.
- Answers are paid for: each is counted at list price and the last 20 are kept in `DATA_DIR/planner-answers`. Only a call the API turned
  away (overload, rate limit) is repeated.
- `PLANNER_BUDGET_USD_MONTH` refuses a call that does not fit into the month, counting what running calls may still cost.

## Main flows

**Prepare an adventure**

```mermaid
sequenceDiagram
    actor GM
    participant B as Browser
    participant S as Server
    participant C as Claude
    participant X as ElevenLabs
    participant O as Object storage
    GM->>B: adventure text, how it should sound
    B->>S: upload (text goes into the database)
    GM->>B: plan
    B->>S: start planning
    S->>C: text, setting, keys of the previous plan
    C-->>S: plan as JSON
    S->>S: check quotes, give stable ids
    B->>S: poll progress, read plan with estimates
    GM->>B: edit lines, generate
    B->>S: order (request_key)
    S->>S: match library, check budget, queue the rest
    S->>X: one call per take
    X-->>S: audio
    S->>O: spool, then audio/<sha256>
    B->>S: poll progress, download files
    B->>B: build scenes, open live screen
```

**Play** uses local data only. Each change made in play that belongs to the scene (playlist, thumbs-down, sounds, added parts) is
stored and synced. A sound asked for in play is looked for in the library first and generated only when the GM orders it; that needs the
server.

**After play** the sync reports which files played in which session, for the wear-out of music.

## Security boundary

- **One token** (`MOODFORGE_TOKEN`), sent as a bearer header, for every `/api` call except `/api/health` and `/api/listen/<code>`. The token
  gives full access; there are no users or roles.
- **Without a token** the server answers only calls addressed to its own computer, from no page or from a page of that computer
  (`http/guard.ts`). It refuses to start when `HOST` is another address.
- **`/files/`** needs no token: the link itself is signed and expires.
- **Keys** stay in the server's environment. Settings shows only whether they are set. The credit ceiling from the environment
  cannot be raised in the app, and the planner's cannot be changed there at all.
- **TLS** is the reverse proxy's job. A sign-in there may stand before everything but the addresses of online play.
- **Pages** carry a Content-Security-Policy as `Report-Only`: breaches are reported in the console, nothing is blocked. Before it is
  enforced, `connect-src` has to allow for an app that is set to another server's address.
- **Private data**: adventure texts and the planner's answers are in the data folder, texts also in the backups. Neither they nor audio
  belong in the repository.

## Failure behaviour

Every error answer has a message for the GM and a code (`ApiErrorCode` in `packages/domain/src/api.ts`); the app chooses the way out by
code.

| Situation | Behaviour |
| --- | --- |
| No network, server down | The app starts from its kept copy, also when a gateway answers 5xx or nothing comes for 3 s. Play goes on from local files; changes are sent later; generating waits |
| Sign-in expired, wrong token | Shown as such; changes wait in the browser |
| A file is missing in play | Another track plays, and what plays goes on until one can take over. Files are fetched again by the sync |
| The device pauses the sound | Shown, with a tap to continue |
| A take fails | Shown at its line with the reason; other takes and existing files stay in use |
| Storage, database or disk of the server fails | No new paid calls; finished takes wait in the spool; the library stays readable where possible. Settings says why |
| Budget reached | New orders are refused with what is needed and left; waiting takes stop |
| Browser storage full | Said as such; no download is tried again until there is room. Settings can free what the open scenes do not use |
| A backup is late or not allowed | Settings says why; `GET /api/health` has `backup_late` |
| Stored data cannot be opened, a screen fails to draw | A page that says so; what plays goes on, and Silence stays within reach |

## Online play

```mermaid
flowchart LR
    ENG["GM's audio engine<br/>after Silence, before Main"] -->|"WebRTC, Opus, stereo"| LK["LiveKit server"]
    LK --> P["Players' pages /listen/code"]
    API["moodforge server"] -. "passes, closing the room" .-> LK
    ENG -. "/api/live (token)" .-> API
    P -. "/api/listen/code (no token)" .-> API
```

- **A relay, not peer to peer**: the GM uploads the mix once whatever the number of players, and players behind strict networks reach a
  public address. **WebRTC, not an HTTP stream**: a fraction of a second behind the GM, not several seconds.
- **Passes.** The server signs LiveKit access tokens (`apps/server/src/live.ts`): the GM's can only send, a player's only listen, both only for
  the room of the current code. The code stays the same until the GM asks for a new link. Going offline or a new link closes the room.
- **Addresses.** Players need `/listen/*`, `/api/listen/*` and LiveKit's signalling (`/rtc`) without a sign-in, and LiveKit's media ports
  (by default 7882/udp or 7881/tcp). The players' page is a build of its own (`apps/web/vite.listen.config.ts`) with nothing of the GM's app
  in it.
- **One sender.** The GM's identity is always `gm`, so a second device replaces the first. A reloaded page never takes the stream over by
  itself.
- **Lost connection.** When LiveKit's own reconnecting gives up, the page says on every tab that players hear nothing, and tries again
  with growing pauses up to a minute. Before each try it checks that the link is still live and no other device sends.

## Decisions

| Decision | Why | What would change it |
| --- | --- | --- |
| A server, not a browser-only app | Keys stay out of the browser; long generation runs survive a closed laptop; devices share one library | |
| SQLite as index, object storage for files only | Matching and budget need queries and transactions; one file is easy to back up | |
| OPFS for audio, IndexedDB for metadata | Play without a network from a plain web page | Files evicted in practice: wrap the app in Tauri |
| The model proposes, code decides | Cost and reuse stay predictable and testable | Matching keeps missing obvious reuse: let the model re-rank the best matches |
| Plain Web Audio, no Tone.js | Gain ramps and buffer playback are enough | |

## Not built

- Extending a playlist by generating during play, and proposals from the planner in play. The model is only asked in
  preparation, for one music prompt, and for mood tags.
- A second LLM provider.
- Several users.
- Online play: TURN on port 443 (for networks that block LiveKit's ports), recording, volume per player, a Discord bot.
- Showing the adventure's text at the table: see
  [Extension point](domain-model.md#extension-point-adventure-guidance).
