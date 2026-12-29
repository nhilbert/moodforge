# moodforge: notes for coding agents

Music and atmosphere for tabletop role-playing. One game master, self-hosted server, laptop and phone; players only open
the listen page. README.md says how it is used, docs/architecture.md why it is built this way.

## Commands

- `npm run check`: typecheck, lint (forgotten promises, hooks), unit tests, build. **Done means this is green.** Vite does not check types, so a build alone proves little.
- `npm run e2e` (after a build): the real app in headless Chromium, six suites, partly side by side: `smoke`, `prepare` (text to session, second device), `served` (the built app on the real server), `live` (failures in play: missing files, paused device, hard stop, clipping), `offline`, `ui` (sheets, keyboard, Back, undo, window sizes). One alone: `node apps/web/e2e/live.mjs`. `npx playwright install chromium` once.
- `npm run e2e:online`: online play through a real LiveKit; needs Docker.
- `npm run dry-run -w @moodforge/server`: the server with a fake generator (sine tones), its own data folder.

## Rules

- Never call ElevenLabs or Anthropic from tests or while trying things out: every call costs money. Use the fakes in `apps/server/test/helpers.ts`, the dry run, or `PLANNER=recorded`.
- Never commit audio, adventure texts of others, or keys. This repository is public.
- A call that may have been charged is booked and never repeated on its own.
- Silence always works: nothing may make sound after a hard stop until the GM resumes.
- Show failures. A `catch` either handles the case or tells the GM what to do; a switch never shows "on" for something that is not playing.

## Where things live

- `packages/domain`: pure rules (plan, matching, selection, scene merge, loudness) and `api.ts`, the types of the API's answers for server and app. No IO, imports no app.
- `apps/server/src`: `routes/` (one file per area) on `http/`, queue (`generation.ts`), adventures, planner adapters, storage, SQLite (`db.ts`).
- `apps/web/src`: `audio/` engine, `live/` session, `store/` browser data and server client, `ui/` screens, `listen/` the players' page.
- New words in the interface follow docs/glossary.md; dialogs use `ui/Sheet.tsx` (Silence stays reachable), colours and sizes come from `ui/tokens.css`.
- web and server import `domain`, never each other. `ui/` may import `store/` and `live/`, not the other way round.
- The change of a rule and its test belong in one commit; moving code and changing what it does do not.
