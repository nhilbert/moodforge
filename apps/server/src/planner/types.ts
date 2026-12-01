// The LLM port for planning (docs/architecture.md, "Ports and adapters"). One adapter per
// provider; the rest of the server only sees RawPlan, so providers are swappable.

import type { AdventurePlan, AdventureSetting, PlannerUsage, RawPlan } from "@moodforge/domain";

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

export interface LlmPlanner {
  readonly provider: string;
  readonly model: string;
  plan(input: PlannerInput, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<PlannerResult>;
}

export class PlannerError extends Error {}
