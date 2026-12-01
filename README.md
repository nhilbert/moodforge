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
BUDGET_CREDITS_MONTH=60000               # optional cap; 0 = none
```

Claude Code may show a note that it does not use `ANTHROPIC_API_KEY` for its own login; that is expected.
Restart `npm run server` after changing `.env`. The server never prints keys. An `apps/server/.env` works too and is
read first; values already set in the shell win over both files.

First start opens the **prep view**:

1. **Adventure**: drop the PDF (or Markdown, or paste text), describe how it should sound, choose vocals, library
   reuse and "only what the text describes". **Read and plan** sends the text once to the planner (Claude Opus 5.5 by
   default, effort medium; the cost of the run is shown afterwards).
2. **Plan**: places on the left, the plan of the selected place in the middle (music per state, ambience backgrounds
   with parts and conditions, sounds), your text on the right with every quoted passage marked. Click a line to edit
   its English description, listen, generate it alone or remove it. Click its status to move it between *Generate*
   (made before play) and *On demand* (description only, costs nothing).
   **Prepare only this place** generates and stores one place (plus the fallback fight and success music it needs):
   the cheap way to test with real ElevenLabs credits.
3. **Ready to play**: **Generate N missing** (credit estimate first), files are copied into this browser, then
   **Open live screen**. **Play what is ready** opens it with the places stored so far.

**Plan again** keeps the ids of everything that stays, your edited descriptions and statuses, and generated files.

The **manual setup** (link at the top right) stays for building scenes from your own files, and has the test-tone
demo (three scenes rendered in the browser, about 20 MB): **Build test-tone demo**, then **Live screen**,
**Start session**.

Try the whole flow without spending credits: `npm run dry-run -w @moodforge/server` instead of `npm run server` uses a
fake generator (sine tones, own data folder `apps/server/data-dry-run`). With `PLANNER=recorded
PLANNER_RECORDING=<file>` it also replays a saved planner answer instead of calling Claude.

Keys on the live screen: `1`–`8` sounds, `N` `F` `S` normal / fight / success, `K` skip, `A` ambience tab,
`Space` next scene, `Esc` silence (twice: hard stop).

## Library server

`apps/server` (Node + TypeScript, SQLite index, files behind an object-storage interface):

- **Match before generate.** Each request (kind, English description, tags, takes) is matched against the library
  by tags and description. Matches above a threshold are reused; only missing takes are generated.
- **Lessons from the sample check.** Fight music becomes one 15 s crescendo opener plus three steady 60 s fight takes
  (the live screen plays the opener once, then the takes). Normal music: three 60 s takes. Ambience beds: two looping
  30 s takes that alternate. Success: two short stingers.
- **Queue.** Jobs persist in SQLite and survive a restart. Music runs at most two at a time (Creator plan), sound
  effects in their own lane. Rate limits and provider errors are retried.
- **Cost.** Sound effects report their credits; music cost is estimated (`XI_MUSIC_CREDITS_PER_MIN`) and marked as an
  estimate. `GET /api/usage` sums the month; `BUDGET_CREDITS_MONTH` refuses requests that would pass the cap.
- **Loudness.** Measured on ingest with the same BS.1770 code as the browser. Files are stored unchanged; playback
  levels them to -23 LUFS.
- **Storage.** `STORAGE=local` keeps files in `apps/server/data/objects` (git-ignored) and serves them by signed,
  expiring URLs. `STORAGE=s3` uses the same interface for AWS S3 (eu-central-1) at deployment.

API (JSON; `Authorization: Bearer $MOODFORGE_TOKEN` when a token is set):

| Call | Does |
| --- | --- |
| `POST /api/match` | Matches and cost estimate, stores nothing |
| `POST /api/requests` | Reuse or generate; returns requests with status `queued` / `generating` / `ready` / `matched` / `failed` |
| `GET /api/requests/:id`, `GET /api/groups/:id` | Status, jobs, finished assets (poll about once a second) |
| `POST /api/requests/:id/takes` | One more take |
| `GET /api/assets`, `POST /api/assets?kind=…&filename=…` | Library list; import your own file (raw body) |
| `GET /api/assets/:id/url` | Time-limited download URL |
| `GET /api/usage`, `GET /api/jobs` | Credits this month, job list |

Prep view (adventures):

| Call | Does |
| --- | --- |
| `POST /api/adventures?filename=…` | Upload PDF or text (raw body); extracts pages, drops running headers |
| `GET /api/adventures`, `GET/PATCH /api/adventures/:id` | List; plan with per-item credits, progress and assets; name and setting |
| `POST /api/adventures/:id/plan` | Start the planner (background; poll the adventure) |
| `PATCH /api/adventures/:id/items/:item` | Status, description, remove |
| `POST /api/adventures/:id/generate` | Generate the given items (`{"items":[…]}`) or everything needed; checks the budget first |
| `POST /api/adventures/:id/items/:item/takes` | One more take |

Example: `curl -s localhost:8787/api/requests -H 'content-type: application/json' -d '{"kind":"fx","description":"heavy wooden door slams"}'`

`npm run live-check -w @moodforge/server` makes one real 1 s sound effect (about 11 credits) through the whole
pipeline in a throwaway directory; add `-- --music` for a 10 s music clip as well.

## Layout

```
apps/web/          browser app: Vite + Preact + TypeScript
  src/audio/       engine.ts (Web Audio graph), fade.ts, testtones.ts
  src/live/        controller.ts: taps -> transitions, LiveState, selection history
  src/store/       IndexedDB metadata + OPFS audio files, demo builder
  src/ui/          PrepScreen (prep view v1), LiveScreen (Stage revision 4), SetupScreen (manual)
  e2e/smoke.mjs    headless browser check of the engine through bus meters
apps/server/        library server: API, generation queue, ElevenLabs adapter, storage (local, S3), adventures
  src/planner/     LLM port: prompt + JSON schema, Anthropic adapter, recorded adapter
  src/store/       ObjectStore interface + local and S3 adapters
  test/            API tests against a fake generator (no network, no credits)
packages/domain/   shared types, balance triangle, selection scoring, transition defaults,
                   request expansion, matching, prompts, cost estimates, plan building with
                   stable ids and quote checks, plan -> live scenes (unit-tested)
```

## Checks

```sh
npm test             # domain and server tests (vitest; no network, no credits)
npm run typecheck
npm run build && npm run e2e   # needs Playwright with Chromium installed
```
