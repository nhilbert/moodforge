// The guided tour's steps (ui/Tour.tsx shows them). Targets are data-tour attributes on the screens; a step
// whose target is missing (a card not shown without the server, say) shows its card in the middle instead.

import type { TourStep } from "../ui/Tour";

export const TOUR: TourStep[] = [
  {
    title: "Welcome to moodforge",
    body: (
      <>
        <p>moodforge plays music, ambience and sounds at your table, matched to where the story is.</p>
        <p>This tour shows where things are, in nine short steps. <kbd>→</kbd> goes on, <kbd>Esc</kbd> ends it. It is in Help any time.</p>
      </>
    ),
  },
  {
    target: ".nav-tabs .tabs, .menu-btn",
    title: "Five tabs",
    body: <p>Play, Adventure, Scenes, Library and Settings. On a tablet or phone they are in the <b>☰</b> menu. The tour visits each one.</p>,
  },
  {
    screen: "prep",
    target: '[data-tour="prep"]',
    title: "Adventure: plan from your text",
    body: (
      <>
        <p>Give it the adventure's PDF or text. <b>Read and plan</b> turns it into places, each with music for normal play, fights and successes, ambience and sounds.</p>
        <p>You check the plan, generate what is missing, and the places become scenes. This needs the library server.</p>
      </>
    ),
  },
  {
    screen: "setup",
    target: '[data-tour="scenes"]',
    title: "Scenes: build by hand",
    body: (
      <>
        <p>A scene is one place: music for <b>Normal</b>, <b>Fight</b> and <b>Success</b>, ambience backgrounds, and up to eight sound keys.</p>
        <p>Start one from a type (Tavern, Cave, Forest…) and drop your own music files straight onto it.</p>
      </>
    ),
  },
  {
    screen: "library",
    target: '[data-tour="library"]',
    title: "Library: everything you have",
    body: <p>Every music file and sound, in this browser and on the server. Listen, label with moods, upload, add to a scene.</p>,
  },
  {
    screen: "settings",
    target: ['[data-tour="demo"]', '[data-tour="server"]'],
    title: "Settings: try it right away",
    body: (
      <>
        <p><b>Build test-tone demo</b> makes three scenes of synthetic tones: the quickest way to try the live screen, without files or costs.</p>
        <p>Here too: the server connection, the budget for generation, and crossfades.</p>
      </>
    ),
  },
  {
    screen: "live",
    target: ['.gate [data-tour="play"]', '[data-tour="play"]'],
    title: "Play: the session",
    body: (
      <>
        <p><b>Start session</b>, then switch places, go to <b>Fight</b> (<kbd>F</kbd>) or <b>Success</b> (<kbd>S</kbd>), fire sounds with <kbd>1</kbd>–<kbd>8</kbd>, balance music and ambience.</p>
        <p>Everything plays from this browser, so the table keeps sounding when the network drops.</p>
      </>
    ),
  },
  {
    target: ".nav .topright",
    title: "Top right",
    body: (
      <>
        <p>During a session: <b>Silence</b> (or <kbd>Esc</kbd>) fades everything out, and the tower sends the sound to players online.</p>
        <p>The <b>?</b> opens Help on the page about the tab you are on (also the <kbd>?</kbd> key). The dot shows whether the server answers.</p>
      </>
    ),
  },
  {
    title: "Ready",
    body: (
      <>
        <p>To start: build the test-tone demo in Settings, or drop an adventure on the Adventure tab.</p>
        <p>Help explains every tab in detail; <b>Take the tour</b> there shows this again.</p>
      </>
    ),
  },
];
