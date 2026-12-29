// What the parts of the audio engine and its users share. No code, so nothing here can close an import cycle.

import type { AmbienceElement } from "@moodforge/domain";

export interface AssetSource {
  /** Blob of a locally stored asset. */
  blob(assetId: string): Promise<Blob | undefined>;
  /** Loudness normalisation gain for the asset (1 = unchanged). */
  trim(assetId: string): number;
  /** Where the sound of a music file ends, in seconds, when it ends before the file does. */
  end?(assetId: string): number | undefined;
}

export type EngineEvent =
  | { type: "track-ending"; assetId: string }
  | { type: "track-ended"; assetId: string }
  /** The track cannot play: its file did not come (`missing`) or is no sound this browser can play (`broken`). Sent once per attempt. */
  | { type: "track-error"; assetId: string; reason: "missing" | "broken" }
  | { type: "spot"; elementId: string }
  /** The browser or device paused the sound (phone lock, call, media key, audio device change). */
  | { type: "interrupted" }
  /** Sound runs again after an interruption, also when the browser went on by itself. */
  | { type: "recovered" }
  | { type: "tick" };

/** One part of a background as it should be: whether it is on, and its level (0..1). */
export interface Part { el: AmbienceElement; on: boolean; level: number }
