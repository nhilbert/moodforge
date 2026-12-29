// What the live session holds: LiveState is stored in this browser, Transient lives as long as the page.

import { T, type AmbienceElement, type GameState, type Weights } from "@moodforge/domain";

export interface LiveState {
  sceneId: string | null;
  state: GameState;
  mood: string;
  weights: Weights;
  mode: "tri" | "xf";
  xf: number; // music(0) .. ambience(1), slider mode
  fxFixed: number; // sounds level in slider mode (before the three faders)
  /** Slider mode: music, ambience and sounds levels, one vertical fader each (0..1). */
  faders?: Weights;
  /** Crossfade lengths in seconds (settings page): from one track to the next, and on a state change. */
  fades?: { track: number; state: number };
  main: number;
  soundscapeId: string | null;
  /** Scene whose soundscape is playing; differs from sceneId after a manual switch to another place's bed. */
  scapeSceneId: string | null;
  /** Switches and levels of ambience parts changed in this session (see `PartChange`). */
  parts: Record<string, PartChange>;
  /** When the session last had sound (epoch ms): tells a reload from a new session. */
  activeAt?: number;
  extra: AmbienceElement[];
  rated: Record<string, 1 | -1>;
}

/**
 * What the GM changed live on an ambience part, with the scene's value it was changed from. It belongs
 * to the session: a reload keeps it, a new session (SESSION_GAP_MS) starts with the scene's values.
 * Once the scene's own value is edited (Scenes tab, another device), that one counts.
 */
export interface PartChange { on?: boolean; level?: number; onFrom: boolean; levelFrom: number }

/** A session without sound for this long is over: the next Start or Resume begins a new one. */
export const SESSION_GAP_MS = 12 * 3600_000;

export interface Transient {
  started: boolean;
  /** When Start session was pressed (ms): the session clock in the top bar counts from here, on every tab. */
  startedAt: number | null;
  nowPlaying: string | null;
  position: number;
  duration: number;
  returnAt: number | null; // success auto-return, epoch ms
  hold: boolean;
  silenced: 0 | 1 | 2;
  transition: { text: string; until: number } | null;
  toast: { text: string; until: number } | null;
  /** The last thing that went wrong: stays longer, does not make way for ordinary messages, and can be closed. */
  error: { text: string; until: number } | null;
  pinged: Record<string, number>; // element id -> epoch ms of last spot
  flash: { key: number; at: number } | null;
  /** Progress of a new music take being generated from the live screen. */
  takeStatus?: string | null;
  /** A mood picked in play that none of the music for this scene and state is tagged with. */
  moodGap?: { sceneId: string; state: GameState; mood: string } | null;
  /** The device paused the sound (phone lock, call, media key); a tap brings it back. */
  interrupted?: boolean;
}

/** Sounds 1 to 8 have keys; further sounds in a scene's list are played by click. */
export { PAD_KEYS } from "@moodforge/domain";

/** What the screen says when something is chosen while everything is stopped. */
export const STOPPED_HINT = "Stopped: Resume to hear";

/** How long a message shows: longer texts take longer to read, and an error must be seen by a GM who looks at the table. */
export const toastMs = (text: string, error = false): number =>
  error ? Math.max(8000, text.length * 90) : Math.min(6000, Math.max(1800, 900 + text.length * 45));

export const FADE_DEFAULTS = { track: 8, state: T.stateCrossfade };
export const FADE_RANGE = { track: [1, 20], state: [0.5, 10] } as const;

/** The scene, state and background something was asked for in (results that arrive later go there). */
export interface Target { sceneId: string; state: GameState; scapeSceneId: string; soundscapeId: string }

/** Where something asked for now belongs: scene, state and running background at this moment. */
export const targetOf = (s: LiveState): Target =>
  ({ sceneId: s.sceneId ?? "", state: s.state, scapeSceneId: s.scapeSceneId ?? s.sceneId ?? "", soundscapeId: s.soundscapeId ?? "" });
