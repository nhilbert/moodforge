// The LLM port for planning (docs/architecture.md, "Ports and adapters"). One adapter per
// provider; the rest of the server only sees RawPlan, so providers are swappable.

import type { AdventurePlan, AdventureSetting, GameState, PlannerUsage, RawPlan, Vocals } from "@moodforge/domain";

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

export interface LlmPlanner {
  readonly provider: string;
  readonly model: string;
  plan(input: PlannerInput, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<PlannerResult>;
  /** One English text-to-music prompt (genre, instruments, tempo, feeling) for a scene and state. */
  musicPrompt(input: MusicPromptInput, signal?: AbortSignal): Promise<string>;
  /** One mood from MUSIC_MOODS per track, judged from its prompt or title; keys absent when unsure. */
  musicMoods(items: MoodItem[], signal?: AbortSignal): Promise<Record<string, string>>;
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
