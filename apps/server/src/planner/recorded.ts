// Replays a recorded planner answer from a JSON file: for tests, and for trying the prep view
// without an API key (PLANNER=recorded, PLANNER_RECORDING=path/to/raw-plan.json).

import { readFileSync } from "node:fs";
import { readRawPlan, type RawPlan } from "@moodforge/domain";
import { fallbackMusicPrompt, guessMoods } from "./music-prompt";
import { jsonPart } from "./json";
import { PlannerError, type LlmPlanner, type MoodItem, type MoodResult, type MusicPromptInput, type PlannerInput, type PlannerProgress, type PlannerResult } from "./types";

export class RecordedPlanner implements LlmPlanner {
  readonly provider = "recorded";
  readonly model: string;
  calls: PlannerInput[] = [];

  constructor(private readonly source: string | RawPlan, private readonly delayMs = 0) {
    this.model = typeof source === "string" ? `file:${source.split(/[\\/]/).pop()}` : "inline";
  }

  async plan(input: PlannerInput, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<PlannerResult> {
    this.calls.push(input);
    // Read like a live answer, so a saved one (planner-answers in the data directory) can be replayed.
    const { plan: raw, problems, warnings } = readRawPlan(typeof this.source === "string" ? JSON.parse(jsonPart(readFileSync(this.source, "utf8"))) : structuredClone(this.source));
    if (!raw) throw new PlannerError(`Recording is not a plan: ${problems[0]}`);
    const steps = 4;
    for (let i = 1; i <= steps && this.delayMs; i++) {
      await new Promise<void>((r) => {
        const t = setTimeout(r, this.delayMs / steps);
        signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
      });
      if (signal?.aborted) throw new PlannerError("Planning was stopped.");
      onProgress?.({ chars: i * 1000, places: Math.round((raw.places.length * i) / steps) });
    }
    return { raw, warnings, usage: { input_tokens: 0, output_tokens: 0, usd: 0 } };
  }

  async musicPrompt(input: MusicPromptInput): Promise<string> {
    return fallbackMusicPrompt(input);
  }

  async musicMoods(items: MoodItem[]): Promise<MoodResult> {
    return { moods: guessMoods(items) };
  }
}
