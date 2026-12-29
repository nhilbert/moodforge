// The LLM port for planning (docs/architecture.md, "Ports and adapters"). One adapter per
// provider; the rest of the server only sees RawPlan, so providers are swappable.

import type { AdventurePlan, AdventureSetting, GameState, PlannerUsage, RawPlan, Vocals } from "@moodforge/domain";
import type { PlanCost } from "./cost";

export interface PlannerInput {
  title: string;
  /** Extracted text, one entry per page (1-based page = index + 1). */
  pages: string[];
  setting: AdventureSetting;
  /** Previous plan, so the planner can reuse its keys for the same places and items. */
  previous?: AdventurePlan;
}

export interface PlannerProgress {
  /** Characters of answer written so far. */
  chars: number;
  /** Places the answer has started so far. */
  places: number;
}

export interface PlannerResult {
  raw: RawPlan;
  /** What of the answer could not be read and was left out. */
  warnings?: string[];
  usage?: PlannerUsage;
}

/** What the model knows when it writes one music prompt for a hand-built scene. */
export interface MusicPromptInput {
  /** Scene name and summary: the place, which the prompt must turn into sound, not repeat. */
  scene: string;
  summary: string;
  state: GameState;
  kind: "music" | "stinger";
  mood?: string;
  intensity?: string;
  vocals?: Vocals;
  /** The game master's own words so far (wishes, or a draft to improve); may be empty. */
  draft?: string;
}

/** A track to tag: its key in the answer and the text it is judged by (prompt, else title). */
export interface MoodItem {
  key: string;
  text: string;
}

/** The moods found; `problem` says why some of the tracks were not judged. */
export interface MoodResult {
  moods: Record<string, string>;
  problem?: string;
}

/** Asked before every further paid call of a run; a text says why it must not be made. */
export type MayGoOn = () => string | undefined;

export interface LlmPlanner {
  readonly provider: string;
  readonly model: string;
  plan(input: PlannerInput, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal, mayGoOn?: MayGoOn): Promise<PlannerResult>;
  /** What planning a text of so many characters will probably cost; `known` is false when the model's price is not (then counted at the highest). */
  estimate?(chars: number, previous?: AdventurePlan): PlanCost & { known: boolean };
  /** The most one short call (music prompt, one batch of moods) can cost, in US dollars. */
  readonly smallCallUsd?: number;
  /** One English text-to-music prompt (genre, instruments, tempo, feeling) for a scene and state. */
  musicPrompt(input: MusicPromptInput, signal?: AbortSignal): Promise<string>;
  /** One mood from MUSIC_MOODS per track, judged from its prompt or title; keys absent when unsure. */
  musicMoods(items: MoodItem[], signal?: AbortSignal, mayGoOn?: MayGoOn): Promise<MoodResult>;
}

export class PlannerError extends Error {}

/** The cost of one answer from the model, reported for every answer (also those that were discarded). */
export interface LlmUsage {
  purpose: "plan" | "music_prompt" | "moods";
  model: string;
  input_tokens: number;
  output_tokens: number;
  usd: number;
}
