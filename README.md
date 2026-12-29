# moodforge

Browser app for tabletop RPG music and atmosphere: an LLM plans scenes from the adventure's text, ElevenLabs generates
the music, ambience and sound effects that are missing, and a library keeps everything for reuse.

One game master, a self-hosted server, a laptop and a phone. Players hear it at the table or, in online play, on a page of
their own.

- [docs/architecture.md](docs/architecture.md): parts, data flow, failures, security
- [docs/domain-model.md](docs/domain-model.md): types and rules
- [docs/glossary.md](docs/glossary.md): the words the app uses
- [docs/s3-setup.md](docs/s3-setup.md): storage in S3, backup and restore

This repository contains code and documentation only, never generated or imported audio.

## Run it

Needs Node 22.13 or later (the version used in CI is in `.nvmrc`), and Chrome or Edge on the laptop. ffmpeg is optional: with it
the server measures loudness, without it the browser does (`sudo apt install ffmpeg`).

```sh
npm install
cp .env.example .env # then fill in the keys, see below
npm run server       # library server on http://127.0.0.1:8787
npm run dev          # in a second terminal: browser app on http://localhost:5173
```

The browser app also runs without the server, with your own files and without generating.

To try the whole flow without spending anything, run `npm run dry-run -w @moodforge/server` in place of `npm run server`. It
generates sine tones and keeps its data in `apps/server/data-dry-run`. The planner still calls Claude when a key is set; with
`PLANNER=recorded PLANNER_RECORDING=<file>` it replays a saved answer instead.

### Configuration

`.env` in the repository root (or `apps/server/.env`, which wins; values set in the shell win over both) holds one
`NAME=value` per line and is git-ignored. [.env.example](.env.example) explains every setting. The ones to look at first:

| Variable | Meaning |
| --- | --- |
| `ELEVENLABS_API_KEY` | Generation. Without it the server is a library only |
| `ANTHROPIC_API_KEY` | The planner. Without it, scenes are built by hand |
| `BUDGET_CREDITS_MONTH` | Monthly ceiling in ElevenLabs credits; Settings can only set it lower. Unset or 0: none |
| `PLANNER_BUDGET_USD_MONTH` | Monthly ceiling for the planner's model in US dollars. Unset or 0: none |
| `MOODFORGE_TOKEN` | Needed as soon as the server is reached from another device or through a reverse proxy |
| `STORAGE` | `local` (default) or `s3` |

Restart the server after a change. At the start it warns about missing limits and a short token; it never prints keys.

Rarely needed and not in `.env.example`: `ELEVENLABS_BASE_URL`, `PLANNER_BASE_URL` (other API addresses), `FFMPEG_PATH`,
`MOODFORGE_SERVER` (where `npm run dev` finds the server), `DRY_RUN_DATA_DIR` and `DRY_RUN_DELAY_MS` (dry run).

### On a server

The `Dockerfile` builds one image with the server and the app. It needs a volume at `/data`, `MOODFORGE_TOKEN`, the settings
above, and a reverse proxy with HTTPS: away from `localhost`, browsers only offer the storage the app needs on secure pages. Set
`stop_grace_period: 30s` for the service, since stopping takes up to about 12 seconds. Only one server may use a data folder.

## Updating an existing installation

What to know when updating from a version whose Settings do not show a line about the backup:

- **Stopping takes longer.** Set `stop_grace_period: 30s` in the compose file, or Docker kills the server after 10 seconds,
  before its last backup is through. Nothing is lost then, but the backup waits for the next start.
- **A server without a token only answers its own computer**, at `localhost` or `127.0.0.1`. Behind a reverse proxy, also one on the
  same machine, set `MOODFORGE_TOKEN` and enter it in Settings on each device.
- **A token shorter than 24 characters** still works, with a warning at every start. Make a new one with `openssl rand -base64 32`.
- **The first start changes the database's structure.** It first writes a copy next to it in the data folder
  (`moodforge.sqlite.structure-0`), so there must be free space for a second database. Delete the copy once you do not
  need the way back.
- **Backups moved.** Daily copies now go to `backups/<installation id>/`; `backups/moodforge-latest.sqlite` stays and belongs to one
  installation. If Settings says that it belongs to another one, see
  [One bucket, one library](docs/s3-setup.md#one-bucket-one-library). Lifecycle rules in the bucket need the new
  prefix: [How long backups are kept](docs/s3-setup.md#how-long-backups-are-kept).
- **The new budget defaults are only in `.env.example`** (60000 credits, 20 US dollars). An existing `.env` keeps what it says;
  without the two variables, or with 0, there is no limit from the environment.

## Using it

The help in the app (**?**) explains each screen. In short:

1. **Adventure**: add a PDF, Markdown or pasted text and say how it should sound. The planner reads it once; the probable cost is
   shown before, the real one afterwards. The plan lists places with music, ambience and sounds, each with the passage it comes
   from. Edit, remove or listen to a line, or set it to be made only on demand. Then generate what is missing, for one place
   or for all, with the estimate shown first.
2. **Scenes**: change the scenes made from a plan, or build your own from the library, own files and generated sounds.
3. **Play**: scene, state (normal, fight, success), mood, ambience parts, sounds and levels. Files are copied into the browser
   first, so play works without a network.

**Planning again** keeps your edits, the files and what you removed, and the plan before can be brought back.

**Own files** can be dropped onto a scene's music or the library. The same content is never stored twice; the same name and length
with other content is asked about. Files over 200 MB stay on the device they were added on.

**Several devices** keep the scenes of an adventure, and of scenes built by hand, in step through the server. Changes from both
sides are merged; changes made offline are sent later. **Play** holds one adventure at a time, and what it has not sent
yet goes to the server before another takes its place.

**Settings** also has the monthly cap, take lengths, free space in this browser, a test-tone demo, and the adventures on the
server: go back to one of the last 20 versions of their scenes, or delete them for good
([what remains where](docs/s3-setup.md#deleting-an-adventure)).

**Keys in play**: `1` to `8` sounds, `N` `F` `S` normal, fight, success, `K` skip, `A` ambience, `Space` next scene, `Esc` silence, twice
for a hard stop. After a hard stop nothing sounds until you resume.

## Online play

Players hear the session in their browser while everyone talks on Discord or another voice chat. Go online from **Play**, copy the link and post it; players open it and press **Listen**.

- Players hear the mix after Silence and before Main: Main is only your own volume, Silence mutes them too, and the stream has a
  level of its own.
- The link stays the same from session to session until you ask for a new one, which shuts out the old.
- Going online on a second device takes the stream over. After a lost connection the page reconnects by itself, but never
  against another device that sends by then.
- Everyone needs headphones: voice chat does not filter out the browser tab, so music from speakers comes back through the
  microphones.

It needs a LiveKit server and `LIVEKIT_URL` and `LIVEKIT_KEYS` in `.env`; without them it stays hidden. What the reverse proxy has to
let through: [docs/architecture.md](docs/architecture.md#online-play).

## Library server

`apps/server`: Node and TypeScript, an SQLite index, files behind an object-storage interface.

- **Match before generate.** A request is first compared with the library; only a near-certain match is reused without asking,
  others are offered ([rules](docs/domain-model.md#match-before-generate)).
- **Queue.** Orders survive a restart. A take that was being made when the server stopped is not made again on its own. When
  ElevenLabs answers "too many requests", the queue waits, at most 15 minutes. Waiting takes can be cancelled.
- **Paid calls are never repeated blindly.** After a timeout or a server error the take may have been charged: it fails, is booked
  at its estimate, and you decide. A finished take is kept in the data folder until storage and index have it.
- **Cost.** Sound effects report their credits; music is estimated (`XI_MUSIC_CREDITS_PER_MIN`). The cap is checked when a request
  comes in and before each call. The planner is counted in dollars, including answers that were discarded or stopped.
- **Planner answers.** The last 20 are kept in `planner-answers` in the data folder.
- **Backup.** The index is copied to the storage a minute after a change and at least once a day. Restore:
  `npm run restore -w @moodforge/server -- --list`, then `-- --day=YYYY-MM-DD`
  ([docs/s3-setup.md](docs/s3-setup.md#restoring-the-index)).

### API

JSON, with `Authorization: Bearer <token>` when the server has a token. `/api/health` and the players' `/api/listen/<code>` need none.
The calls are listed in `apps/server/src/routes`, one table per file; the types of the answers are in
`packages/domain/src/api.ts`.

| File | Calls |
| --- | --- |
| `adventures.ts` | `/api/adventures…`: upload, plan, edit, generate, delete |
| `requests.ts` | `/api/match`, `/api/requests…`, `/api/groups…`, `/api/jobs`, `/api/decisions`: ask for sounds and follow the queue |
| `library.ts` | `/api/assets…`, `/api/vocabulary`, `/api/plays`, `/api/music-prompt`, `/api/library/tag-moods` |
| `scenes.ts` | `/api/scenes/:id…`: the scenes of an adventure and their versions |
| `settings.ts` | `/api/settings`, `/api/usage` |
| `live.ts` | `/api/live`, `/api/live/stop`: online play |

Calls that order sounds take an optional `request_key` (8 to 64 letters, digits, `-` or `_`; one per click): the same call with
the same key orders nothing new. Errors are `{"error": "...", "code": "..."}`.

Example: `curl -s localhost:8787/api/requests -H 'content-type: application/json' -d '{"kind":"fx","description":"heavy wooden door slams"}'`.
With an ElevenLabs key this spends credits when nothing in the library matches.

## Layout

```
apps/web/          browser app: Vite, Preact, TypeScript
  src/audio/       sound engine (Web Audio)
  src/live/        the running session, online play
  src/store/       data in the browser, client for the server, sync
  src/ui/          screens
  src/help/        help text and guided tour
  src/listen/      the players' page, a build of its own
  test/  e2e/      unit tests, browser tests
apps/server/       library server
  src/routes/      API calls; src/http/: reading, answering, who may call
  src/planner/     LLM port with an Anthropic and a recorded adapter
  src/store/       object storage: local and S3
  scripts/         backup, restore, dry run, S3 check and migration
  test/            tests against fakes: no network, no credits
packages/domain/   shared types and pure rules
```

## Checks

```sh
npm run check                     # types, unit tests, build
npx playwright install chromium   # once, for the browser tests
npm run e2e                       # after a build
npm run e2e:online                # after a build; needs Docker (starts its own LiveKit and server)
```

CI runs `check` and `e2e` on every push. One browser suite alone: `node apps/web/e2e/live.mjs`. None of these costs credits.
`npm run live-check -w @moodforge/server` does: it makes one real sound effect (about 11 credits), and with `-- --music` a short
music clip.

The S3 tests use a small server of their own. For a real one such as MinIO, set `S3_TEST_ENDPOINT`, `S3_TEST_KEY`, `S3_TEST_SECRET` and, if the
bucket is not called `moodforge-test`, `S3_TEST_BUCKET`.

`npm audit` lists findings in build tools that run neither in the app nor on the server; CI checks what does
(`npm audit --omit=dev`). Do not run `npm audit fix --force`, which goes back to an old version of the Preact preset.
