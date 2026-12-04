// Subset of docs/domain-model.md needed by the browser audio core (build step 2).
// Field names follow the domain model; entities not needed yet (Setting, Slot recipes,
// AssetRequest, generation) are left out on purpose and added with their build step.

export type Layer = "music" | "ambience" | "fx";
export type GameState = "normal" | "fight" | "success";
export const GAME_STATES: readonly GameState[] = ["normal", "fight", "success"];

export type AssetKind = "music" | "stinger" | "ambience_bed" | "ambience_spot" | "fx";
export type Vocals = "none" | "wordless" | "lyrics";

export const layerOf = (kind: AssetKind): Layer =>
  kind === "music" || kind === "stinger" ? "music" : kind === "fx" ? "fx" : "ambience";

/** Mood palette; the keys are the fixed music mood list (categories.ts MUSIC_MOODS). */
export const DEFAULT_MOODS: Record<string, string> = {
  "Light-hearted": "#cc8f23",
  Calm: "#5b8f5a",
  Mystery: "#5168cf",
  Tense: "#7a5bb5",
  Danger: "#c9432c",
  Horror: "#8f2f4c",
  Melancholy: "#3a8586",
  Epic: "#a8772a",
  Triumphant: "#b8862f",
  Sacred: "#8c7b5a",
};

export interface Asset {
  id: string;
  kind: AssetKind;
  title: string;
  source: "generated" | "imported" | "test_tone";
  /** Canonical "what does this sound like" text; used for library matching. */
  description?: string;
  /** Faceted tags as "facet:value" (place:tavern, element:fire, state:fight) or free words. */
  tags?: string[];
  /** Loopable as a whole (ElevenLabs sound effects generated with loop=true). */
  loop?: boolean;
  /** Variants of one request or theme share a family; selection avoids playing two back to back. */
  family_id?: string;
  /** Sound effects and ambience: one id from SOUND_CATEGORIES; matching stays within it. */
  category?: string;
  /** Music: low, mid or high. */
  intensity?: "low" | "mid" | "high";
  /** Request texts this asset was accepted for; matching compares against them too. */
  aliases?: string[];
  /** Fight music: "opener" is the short crescendo start, "bed" the steady part after it. */
  role?: "opener" | "bed";
  vocals?: Vocals;
  moods?: string[];
  duration_ms?: number;
  /** Integrated loudness (ITU-R BS.1770), measured on import. Playback normalises to a target. */
  loudness_lufs?: number;
  /** Where the sound ends (ms); a file may run on in silence after it. Music only. */
  audible_end_ms?: number;
  /** Local file key (OPFS file name). Never a repository path. */
  file: string;
  format: string;
  bytes: number;
  status: "active" | "rejected" | "archived";
  created_at: string;
  /** Library server only: content hash and object storage key (audio/<sha256>.<ext>). */
  sha256?: string;
  object_key?: string;
  /** Browser only: the server library has this file and this browser does not yet; it is fetched when first needed. */
  remote?: boolean;
  /** Library server only: how the file came about (provider, model, prompt, params, job id). */
  provenance?: Record<string, unknown>;
}

export interface AmbienceElement {
  id: string;
  label: string;
  type: "continuous" | "occasional";
  /** Pool of takes. Two or more beds avoid an audible loop. */
  assets: string[];
  default_on: boolean;
  /** Level within the soundscape, 0..1 (UI slider). */
  level: number;
  /** Occasional only: seconds between sounds. */
  interval_s?: [number, number];
  /** Occasional only: random stereo position, 0..1 of full width. */
  pan_range?: number;
  /** Text from the adventure for when to switch the part ("beast awake: on"). Shown, not evaluated. */
  condition?: string;
}

export interface Soundscape {
  id: string;
  name: string;
  elements: AmbienceElement[];
}

export interface FxPad {
  key: number; // 1..8
  label: string;
  asset_id: string | null;
  /** Icon key (see apps/web icons); guessed from the label when empty. */
  icon?: string;
}

export interface MusicSlot {
  state: GameState;
  /** Pinned assets, always eligible. Query and recipe come with the library step. */
  pins: string[];
  mode: "sequence" | "shuffle";
  /** Fight only: short crescendo played once when the fight starts, then the pins take over. */
  opener?: string | null;
  /** Pins set aside with a thumbs-down: they stay in the list and do not play here until brought back. */
  aside?: string[];
}

export interface Scene {
  id: string;
  name: string;
  summary: string;
  default_mood: string;
  slots: MusicSlot[];
  soundscapes: Soundscape[]; // first = default
  pads: FxPad[];
  /** Scenes reachable from here (places, not a sequence); the live screen offers them first. */
  routes?: string[];
  /**
   * Files of the adventure plan that were already put into this scene. A file listed here is not
   * put in again when the scenes take over what is new in the plan, so what the GM removed stays out.
   */
  plan_seen?: string[];
}

export interface Session {
  id: string;
  name: string;
  scene_ids: string[];
}

export type Verdict = "up" | "down" | "skip";

export type SessionEvent =
  | { type: "feedback"; asset_id: string; scene_id: string; state: GameState; mood: string; verdict: Verdict; position_ms: number }
  | { type: "play"; asset_id: string; scene_id: string; layer: Layer; played_ms: number }
  | { type: "scene"; scene_id: string }
  | { type: "state"; state: GameState }
  | { type: "mood"; mood: string }
  | { type: "soundscape"; soundscape_id: string };

export interface LoggedEvent {
  id: string;
  session_id: string;
  at: number; // epoch ms
  event: SessionEvent;
}
