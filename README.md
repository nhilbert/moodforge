# moodforge

Browser app for tabletop RPG music and atmosphere: an LLM plans scenes from adventure text, ElevenLabs generates
matching music, ambience and sound effects, and a reusable library keeps generation to what is new.

Status: build step 2 of [docs/architecture.md](docs/architecture.md) (browser audio engine and live screen) is in.
It plays local files only: your own imports or test tones synthesised in the browser. No server, no ElevenLabs, no
LLM yet. Design: [docs/domain-model.md](docs/domain-model.md), [docs/architecture.md](docs/architecture.md).

This repository contains code and documentation only. It never contains generated or imported audio.

## Run it

Needs Node 20 or later and desktop Chrome or Edge.

```sh
npm install
npm run dev          # http://localhost:5173
```

First start opens **Setup**. Either press **Build test-tone demo** (three scenes rendered in the browser, about
20 MB stored locally) or add your own scenes and files. Then **Live screen**, **Start session**.

Keys on the live screen: `1`–`8` sounds, `N` `F` `S` normal / fight / success, `K` skip, `A` ambience tab,
`Space` next scene, `Esc` silence (twice: hard stop).

## Layout

```
apps/web/          browser app: Vite + Preact + TypeScript
  src/audio/       engine.ts (Web Audio graph), fade.ts, testtones.ts
  src/live/        controller.ts: taps -> transitions, LiveState, selection history
  src/store/       IndexedDB metadata + OPFS audio files, demo builder
  src/ui/          LiveScreen (Stage revision 4), SetupScreen
  e2e/smoke.mjs    headless browser check of the engine through bus meters
packages/domain/   shared types, balance triangle, selection scoring, transition defaults (unit-tested)
```

## Checks

```sh
npm test             # domain unit tests (vitest)
npm run typecheck
npm run build && npm run e2e   # needs Playwright with Chromium installed
```
