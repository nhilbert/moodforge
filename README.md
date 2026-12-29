# moodforge

Browser app for tabletop RPG music and atmosphere: an LLM plans scenes from adventure text, ElevenLabs generates
matching music, ambience and sound effects, and a reusable library keeps generation to what is new.

Status: the browser audio engine and live screen, the library server (finds matching sounds in the shared library and
generates only what is missing with ElevenLabs), and the prep view with the LLM planner (reads the adventure, plans
places with music, ambience and sounds, shows each line next to its source passage). Design: [docs/domain-model.md](docs/domain-model.md), [docs/architecture.md](docs/architecture.md).

This repository contains code and documentation only. It never contains generated or imported audio.

## Run it

Needs Node 22.13 or later (the server uses Node's built-in SQLite), ffmpeg for loudness measurement
(`sudo apt install ffmpeg` in WSL; optional, without it the browser measures on download), and desktop Chrome or Edge.

```sh
npm install
cp .env.example .env # then put your ElevenLabs key in .env, see below
npm run server       # library server on http://127.0.0.1:8787 (second terminal)
npm run dev          # browser app on http://localhost:5173
```

The browser app also runs without the server; the ✦ Generate buttons then stay hidden.

### Setting up .env

`.env` is a plain text file with one `NAME=value` per line, in the repository root (next to `package.json`). It is
git-ignored, so keys stay on your machine. `.env.example` lists every setting with a comment; copy it and fill in:

```
ELEVENLABS_API_KEY=sk_...                # ElevenLabs → Developers → API keys
ANTHROPIC_API_KEY=sk-ant-...             # planner; console.anthropic.com → API keys
BUDGET_CREDITS_MONTH=60000               # monthly ceiling; the app can only set it lower. 0 = none
PLANNER_BUDGET_USD_MONTH=20              # monthly ceiling for the planner's model, in US dollars. 0 = none
```

Claude Code may show a note that it does not use `ANTHROPIC_API_KEY` for its own login; that is expected.
Restart `npm run server` after changing `.env`. The server never prints keys. An `apps/server/.env` works too and is
read first; values already set in the shell win over both files. A limit that is missing is named in a warning at start.

First start opens the **prep view**:

1. **Adventure**: drop the PDF (or Markdown, or paste text), describe how it should sound, choose vocals, library
   reuse and "only what the text describes". **Read and plan** sends the text once to the planner (Claude Opus 5.5 by
   default, effort medium; what it will probably cost is shown before, the true cost afterwards). **Stop** ends a run.
   **Plan again** keeps your edits and says what changed, and the plan before can be brought back.
2. **Plan**: places on the left, the plan of the selected place in the middle (music per state, ambience backgrounds
   with parts and conditions, sounds), your text on the right with every quoted passage marked. Click a line to edit
   its English description, listen, generate it alone or remove it. Click its status to move it between *Generate*
   (made before play) and *On demand* (description only, costs nothing).
   **Prepare only this place** generates and stores one place (plus the fallback fight and success music it needs):
   the cheap way to test with real ElevenLabs credits.
3. **Ready to play**: **Generate N missing** (credit estimate first), files are copied into this browser, then
   **Open live screen**. **Play what is ready** opens it with the places stored so far.

**Plan again** keeps the ids of everything that stays, your edited descriptions and statuses, and generated files.

The **Scenes** tab builds and edits scenes by hand: start from a type, a copy or empty, then add music, ambience
parts and sounds from your library (this browser and the server library), your own files, or by generating.
Scenes built by hand are kept on the server like an adventure's, from their first scene on, and are in step with your
other devices. **Open other scenes…** in the Scenes tab opens such a set again, or starts a new one.

**Switching scenes loses nothing.** The live screen holds one adventure or set at a time. Before another one takes its
place (**Open live screen**, **Play what is ready**, **Open other scenes…**, the test-tone demo), what the current one
has not sent yet goes to the server, so it comes back as you left it when you open it again. Only when that cannot be
done (the server is not reachable, or the scenes play test tones) are you asked, and **Keep** leaves everything as it
is: changes made while the server is away are sent as soon as it is back.

**Your own music by drag and drop.** Drag audio files (or a whole folder) from your computer onto a scene's
Normal, Fight or Success music, onto an open "add" panel, or anywhere on the **Library** page. Dropped or picked
with the file button, every file is checked before it is stored, so the same piece is not kept twice:

- The same content as a file the library has (this browser or the server library, whatever its name): nothing
  is stored or uploaded again; the copy that is there is used, with its name and labels.
- The same name and length as a library file but other content (another format, changed tags): you are asked
  whether to keep it as a further copy or use what you have.
- A file that is already in the list you dropped it on is not put there a second time.

New files go into this browser at once and into the server library in the background, so your other devices get
them. Dropping 40 files or more asks first.

Scenes of an adventure are kept in step across your devices: what you change on the laptop (music, ambience parts,
sound keys, names) shows up on the phone and the other way round, merged so that nothing added on either side is lost.
Files a device does not have yet are fetched in the background or when they are first needed. An own file that cannot be
sent (over 200 MB, for example) is named, stays on its device and holds up nothing else. **Settings** can free the files
the open scenes do not use from a device; the server library keeps them. **Open live screen**
adds what is new in the plan to the scenes and leaves your changes alone.

An adventure can be renamed: the pencil next to its name on the **Adventure** tab, or the **Adventure** field on the
**Scenes** tab. The name is kept on the server, so your other devices show it with their next sync (at the latest a
minute later, or when the app comes to the front). Renamed without a connection, it is sent when the server is back.
Planning again keeps the name.

**Settings**, **Adventures on the server**, lists every adventure and hand-built set. The server keeps the last 20 versions of
its scenes: **Earlier versions** goes back to one, on all devices (the present scenes stay in the list). **Delete…**
removes the adventure with its text for good; its sounds stay in the library, and backups hold it until they expire
([docs/s3-setup.md](docs/s3-setup.md#deleting-an-adventure)).

**Settings** also holds the server address and token, shows which keys the server has, the monthly budget and the
defaults for new adventures, and has the test-tone demo (three scenes rendered in the browser, about 20 MB):
**Build test-tone demo**, then **Play**, **Start session**.

Try the whole flow without spending credits: `npm run dry-run -w @moodforge/server` instead of `npm run server` uses a
fake generator (sine tones, own data folder `apps/server/data-dry-run`). With `PLANNER=recorded
PLANNER_RECORDING=<file>` it also replays a saved planner answer instead of calling Claude (the server keeps the last
20 answers in `planner-answers` in its data folder).

Keys on the live screen: `1`–`8` sounds, `N` `F` `S` normal / fight / success, `K` skip, `A` ambience tab,
`Space` next scene, `Esc` silence (twice: hard stop). After a hard stop nothing sounds until **Resume**; what you choose
meanwhile plays then.

What you switch or turn up in the ambience card lasts for the session, across reloads. After 12 hours without sound (or
with **New session** on the start screen) scenes begin with their own values again.

## Online play

Players hear the session in their browser while everyone talks on Discord (or any voice chat). On the live screen,
the tower button in the top bar opens **Online play**: **Go online**, then **Copy** the link and post it in Discord.
Players open it, enter a name if they like, and press **Listen**. The sheet shows who is listening.

- What players hear is the mix after **Silence** and before **Main**: Main is only your own volume (wear
  headphones), Silence mutes the players too, and **Players' volume** in the sheet sets the stream's level.
- The link stays the same from session to session, so it can sit pinned in the Discord channel. **New link…** makes
  a new one and shuts out the old. **Go offline** ends the stream; players' pages wait and reconnect by themselves
  when you go online again.
- Going online on a second device takes the stream over; the first one shows that another device is sending.
- If the connection breaks for longer, every tab says that players hear nothing, and the page reconnects by itself, but
  never against another device that sends by then.
- Players need headphones too: Discord's echo cancelling does not know about the browser tab, so music from their
  speakers would reach their microphone and come back to everyone.

The audio runs through a LiveKit server next to the library server (128 kbit/s stereo, about 0.3 s behind you, in step
with Discord's voices). The library server only hands out passes: yours can only send, players' can only
listen, and only while you are online. Setup on the VPS: `~/apps-server/README.md`, "moodforge", "Online play".
Locally it needs a LiveKit server and `LIVEKIT_URL` / `LIVEKIT_KEYS` in `.env` (see `.env.example`); without them
the button does not show.

## Library server

`apps/server` (Node + TypeScript, SQLite index, files behind an object-storage interface):

- **Match before generate** (rules from the [asset-reuse research](https://claude.ai/artifact/QcpJbePiTQxwrSMcv9yDBq)).
  Sound effects and ambience carry one category from a UCS-derived list of about 60 (`GET /api/vocabulary`);
  a library sound is only offered for a request of the same category, so "sword unsheathed" no longer gets
  "sword clash". Music carries moods from a fixed list of ten plus an intensity. "No birds" in a description
  rules out sounds with birds. The best three matches are offered (with ▶ to listen); only a near-certain
  match (score ≥ 0.8) is reused without asking. Every accept, reject and generate is logged (`GET /api/decisions`)
  to calibrate the thresholds later, and an accepted request text becomes an alias of the asset.
- **Wear-out.** The browser reports which files played in which session (`POST /api/plays`, with the scene sync). Music heard in more
  than four sessions within 120 days counts as half a take, so a fresh take is generated beside it.
- **Lessons from the sample check.** Fight music becomes one 15 s crescendo opener plus three steady fight takes
  (the live screen plays the opener once, then the takes). Normal music: three takes. Music takes are 240 s by default
  (Settings, per state; about 6,400 credits per take at the default rate). Ambience beds: two looping 30 s takes that
  alternate. Success: two 30 s stingers.
- **Queue.** Jobs persist in SQLite. Queued jobs survive a restart; a take that was being made when the server
  stopped is not made again on its own (ElevenLabs may have charged it): it fails, is booked at its estimate, and
  can be asked for again. Only one server may use a data folder. Music runs at most two at a time (Creator plan), sound
  effects in their own lane. When ElevenLabs answers "too many requests", that lane waits as long as it asks (or 5 s to
  a minute) without using up tries, and gives up after 15 minutes. A waiting take is made from its plan line as it is
  then: changing the line's description changes it.
- **Nothing paid is lost.** A finished take is written to `DATA_DIR/spool` before it is stored. While storage, the
  database or the disk (less than 64 MB free) cannot take one, no new take is made; what is finished is stored as soon
  as it works again, also after a restart. Settings and `GET /api/settings` (`server.queue`) say why generation waits.
- **Cost.** Sound effects report their credits; music cost is estimated (`XI_MUSIC_CREDITS_PER_MIN`) and marked as an
  estimate. `GET /api/usage` sums the month, including takes that never arrived and may have been charged
  (`unclear`, booked at their estimate). The monthly
  cap is checked when a request comes in and again before each call to ElevenLabs, so queued jobs stop once it is
  reached. `BUDGET_CREDITS_MONTH` is a ceiling: the settings page can set a lower cap, not a higher one or none.
- **Stop.** Takes that wait in the queue can be cancelled (Prep: Stop next to the progress; removing a line cancels
  its waiting takes). Takes already being made finish: their credits are spent.
- **Paid calls are not retried blindly.** Only a rate limit (429) or a request that never reached ElevenLabs is
  retried on its own. After a timeout, a server error or a broken download the sound may have been made and
  charged, so the job fails with a note to check the usage at elevenlabs.io before asking again.
- **Planner cost.** Every answer of the planner's model is logged with its cost, also discarded ones and what was
  written before a run was stopped or broke off (then estimated). `PLANNER_BUDGET_USD_MONTH` refuses a call that does
  not fit into what is left of the month, counting what the calls still running can cost at most. Settings shows the
  month. A request that may have been charged is not repeated on its own; only one the API turned away (overload, rate
  limit) is, and an answer that is no plan is asked for once more. The last 20 answers are kept as they came in
  `planner-answers` in the data folder, so a paid answer is never lost.
- **More takes** of a plan line are made from the line as it is now (description, mood or category, today's length),
  one at a time per line.
- **Loudness.** Measured on ingest with the same BS.1770 code as the browser. Files are stored unchanged; playback
  levels them to -23 LUFS.
- **Storage.** `STORAGE=local` keeps files in `apps/server/data/objects` (git-ignored). `STORAGE=s3` keeps them in a
  private S3 bucket (eu-central-1) and backs up the index there; setup, key rights and moving existing files:
  [docs/s3-setup.md](docs/s3-setup.md). Either way the browser downloads through the server by signed, expiring links.
- **Backup of the index.** A minute after a change (ten at the latest while changes go on) and once a day, next to the
  audio files, with a copy per day. `npm run restore -w @moodforge/server -- --list` shows them; without `--list` it
  restores one (`--day=YYYY-MM-DD`) and moves the present index aside. `GET /api/health` says `backup_late` when none
  got through for a day; Settings says why. An update that changes the database's structure leaves a copy from before
  it (`moodforge.sqlite.structure-N`).

**Who may call.** With `MOODFORGE_TOKEN` set, whoever sends it, from any address or page. Without one the server only answers
on its own computer: calls addressed to `localhost` (or 127.0.0.1), from no page or from one opened there. So a server that
is reached over the network or through a reverse proxy needs a token. A short token works but is warned about at the start;
calls with a wrong one are noted in the log. `/api/listen/<code>` (players) and `/api/health` need none.

API (JSON; `Authorization: Bearer $MOODFORGE_TOKEN` when a token is set; the answers' types are in
`packages/domain/src/api.ts`):

| Call | Does |
| --- | --- |
| `GET /api/vocabulary` | Sound categories, music moods, intensities |
| `POST /api/match` | Top-3 matches per part and cost estimate, stores nothing; with `choices` the plan for that pick |
| `POST /api/requests` | Reuse or generate; `choices: {"fx": {"use": [ids]}}` (keys `fx`, `music`, `music:opener`, `music:bed`, `stinger`, `ambience_bed`, ...) is the GM's pick and gets logged; returns requests with status `queued` / `generating` / `ready` / `matched` / `failed` |
| `POST /api/plays`, `GET /api/decisions` | Play log from the browser (`{plays: [{sha256, session_id, at}]}`); reuse decisions |
| `GET /api/requests/:id`, `GET /api/groups/:id` | Status, jobs, finished assets (poll about once a second) |
| `POST /api/requests/:id/takes` | One more take |
| `GET /api/scenes/:adventure/versions`, `GET …/versions/:v`, `POST …/versions/:v/restore` | The last 20 saved versions of an adventure's scenes; restoring one saves it as the newest |
| `GET /api/assets`, `POST /api/assets?kind=…&filename=…` | Library list (`?kind=`, `?status=`; `?sha256=` lists the file with that content, or nothing); import your own file (raw body; a file the library has is not stored twice) |
| `GET /api/assets/:id/url` | Time-limited download URL |
| `GET /api/usage`, `GET /api/jobs` | Credits this month (and the planner's cost in dollars), job list |

Prep view (adventures):

| Call | Does |
| --- | --- |
| `POST /api/adventures?filename=…` | Upload PDF or text (raw body); extracts pages, drops running headers |
| `GET /api/adventures`, `GET/PATCH /api/adventures/:id` | List; plan with per-item credits, progress and assets; name and setting |
| `DELETE /api/adventures/:id` | Delete it with its text, plan, scenes and their versions; the library's sounds stay. Refused while it is being planned |
| `GET /api/adventures/:id/progress` | State of planning and of the ordered lines only: small, for polling |
| `POST /api/adventures/:id/plan` | Start the planner (background; poll the adventure) |
| `POST /api/adventures/:id/plan/cancel` | Stop a running planning; the plan there was stays |
| `POST /api/adventures/:id/plan/undo` | Back to the plan before the last planning, or forward again |
| `PATCH /api/adventures/:id/places/:place` | Mood, name, playlist; `{"removed":false}` puts back a place whose scene was removed |
| `PATCH /api/adventures/:id/items/:item` | Status, description, remove |
| `POST /api/adventures/:id/generate` | Generate the given items (`{"items":[…]}`) or everything needed; checks the budget first. Fight music named here that lacks only its opener (`opener_credits`) gets the opener alone |
| `POST /api/adventures/:id/items/:item/takes` | One more take (from the line as it is now; refused while one is being made) |
| `POST /api/adventures/:id/cancel`, `POST /api/groups/:id/cancel` | Cancel takes that wait in the queue |

The four calls that order sounds (`/api/requests`, `/api/requests/:id/takes`, `/api/adventures/:id/generate`,
`/api/adventures/:id/items/:item/takes`) take an optional `request_key` in their JSON body (8 to 64 letters, digits, `-`
or `_`; one per click). The same call with the same key again, after an answer that got lost, orders nothing new.

Example: `curl -s localhost:8787/api/requests -H 'content-type: application/json' -d '{"kind":"fx","description":"heavy wooden door slams"}'`

`npm run live-check -w @moodforge/server` makes one real 1 s sound effect (about 11 credits) through the whole
pipeline in a throwaway directory; add `-- --music` for a 10 s music clip as well.

## Layout

```
apps/web/          browser app: Vite + Preact + TypeScript
  src/audio/       engine.ts (Web Audio graph), limiter.ts, bufferCache.ts (decoded sounds within a memory budget),
                   mediaPool.ts (the <audio> elements music plays through), fade.ts, testtones.ts
  src/live/        controller.ts: taps -> transitions, LiveState, selection history; online.ts; keepAwake.ts (screen
                   stays on), askBeforeLeaving.ts (question before a reload)
  src/store/       IndexedDB metadata + OPFS audio files, demo builder, ownFiles.ts (own files, duplicate check)
  src/ui/          Nav (top bar), PrepScreen (Adventure tab), ScenesScreen (Scenes tab), SettingsScreen,
                   LiveScreen (Stage revision 4), Problem (error banner), FileDrop (drop places for own files),
                   HelpScreen (the ? in the top bar), Tour (the guided tour on the first start)
  src/help/        pages.tsx (the help text) and tour.tsx (the tour's steps): written in the screens' own
                   labels, so a changed label or behaviour is changed there too
  e2e/smoke.mjs    headless browser check of the engine through bus meters, the tour and help
  e2e/live.mjs     what goes wrong in play: missing files, a paused device, hard stop, clipping, reload
  e2e/served.mjs   the app on the real server: content policy, refusals, earlier versions, deleting
  e2e/online.mjs   online play end to end: the app goes online, players listen, through a real LiveKit
apps/server/        library server: API, generation queue, ElevenLabs adapter, storage (local, S3), adventures
  src/routes/      the API's calls, one table per area; src/http/: reading, answering, who may call
  src/planner/     LLM port: prompt + JSON schema, Anthropic adapter, recorded adapter
  src/store/       ObjectStore interface + local and S3 adapters
  test/            API tests against a fake generator (no network, no credits)
packages/domain/   shared types, balance triangle, selection scoring, transition defaults,
                   request expansion, matching, prompts, cost estimates, plan building with
                   stable ids and quote checks, plan -> live scenes (unit-tested)
```

## Checks

```sh
npm run check        # typecheck, unit tests (no network, no credits) and build: what CI runs on every push
npx playwright install chromium   # once, for the browser tests
npm run e2e          # after a build
npm run e2e:online   # after a build; also needs Docker (starts its own LiveKit and server)
```

`npm audit` lists findings in the build tools (through `@preact/preset-vite`); nothing of them runs in the app or on the
server, and CI checks what does (`npm audit --omit=dev`). Do not run `npm audit fix --force`: it "fixes" them by going back to an
old version of the preset. Dependabot proposes updates once a month.

The S3 backend is tested against a small S3 server inside the tests. To use a real one (MinIO):
`S3_TEST_ENDPOINT=http://127.0.0.1:9000 S3_TEST_KEY=... S3_TEST_SECRET=... npm test`.
