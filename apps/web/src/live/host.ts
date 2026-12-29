// What the parts of the live session (music, ambience, pads, ...) use of the controller that holds them.
// They know this interface, not the controller, so each can be tested with a small stand-in.

import type { Scene, SessionEvent } from "@moodforge/domain";
import type { AudioEngine } from "../audio/engine";
import type { Library } from "../store/library";
import type { LiveState, Transient } from "./state";

/** What the controller uses of the engine; tests put a fake in its place. */
export type LiveEngine = Pick<AudioEngine,
  | "on" | "resume" | "recover" | "preload" | "setPads" | "setLayerGains" | "setMaster" | "streamTrack" | "setStreamLevel"
  | "nowPlaying" | "playMusic" | "seekMusic" | "bridge" | "soundscape" | "setSoundscape" | "syncSoundscape" | "setElement" | "setElementLevel"
  | "partMissing" | "spotNextAt" | "playFx" | "fadeAll" | "unfade" | "hardStop" | "rms">;

export interface LiveHost {
  readonly s: LiveState;
  readonly t: Transient;
  readonly lib: Library;
  /** There from the first Start session on. */
  readonly engine: LiveEngine | null;
  now(): number;
  scene(id: string | null): Scene | null;
  /** The scene that is chosen. */
  readonly current: Scene | null;
  /** After a hard stop nothing may sound until Resume: changes only set what plays then. */
  readonly stopped: boolean;
  /** A session runs and was not stopped. */
  readonly sounding: boolean;
  start(): Promise<void>;
  /** Redraws; `persist` (the default) also stores the live state. */
  changed(persist?: boolean): void;
  toast(text: string, kind?: "info" | "error"): void;
  /** A message about a change; while everything is stopped it says that the change waits for Resume. */
  say(text: string): void;
  log(event: SessionEvent): void;
  /** Crossfade length in seconds. */
  fade(kind: "track" | "state"): number;
}
