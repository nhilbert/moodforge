// Anthropic adapter for the planner port. One streamed Messages request with adaptive thinking and
// server-side refusal fallback. The JSON schema travels in the system prompt, not as a structured-output
// format: the API rejects the plan schema there ("The compiled grammar is too large"). The answer is
// checked against the schema (checkRawPlan); invalid output is retried once, then reported
// (docs/architecture.md, "Rules for the LLM port").

import Anthropic from "@anthropic-ai/sdk";
import { checkRawPlan, type PlannerUsage, type RawPlan } from "@moodforge/domain";
import { SYSTEM_PROMPT, userMessage } from "./prompt";
import { cleanMusicPrompt, moodMessage, MOOD_SYSTEM, musicPromptMessage, MUSIC_PROMPT_SYSTEM, readMoods } from "./music-prompt";
import { PlannerError, type LlmPlanner, type LlmUsage, type MoodItem, type MusicPromptInput, type PlannerInput, type PlannerProgress, type PlannerResult } from "./types";

export interface AnthropicPlannerOptions {
  apiKey: string;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  baseURL?: string;
  maxTokens?: number;
  /** Called with the cost of every answer, also of answers that were discarded (budget, docs/architecture.md). */
  onUsage?: (u: LlmUsage) => void;
}

/** USD per million tokens (input, output), list prices of 2026-11. Used for the cost shown and for the monthly planner budget. */
const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25],
  "claude-sonnet-5-5": [2, 10],
  "claude-sonnet-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-fable-5-2": [8, 40],
};

/** A model without a price here is counted at the highest price listed, so the budget errs on the safe side. */
const PRICE_UNKNOWN: [number, number] = [8, 40];

/** Models that accept the server-side refusal fallback in its "default" form. */
const FALLBACK_DEFAULT = /^claude-(opus-5-5|opus-5|sonnet-5-5|fable-5)/;

export class AnthropicPlanner implements LlmPlanner {
  readonly provider = "anthropic";
  readonly model: string;
  private readonly client: Anthropic;

  constructor(private readonly o: AnthropicPlannerOptions) {
    this.model = o.model;
    // The key is passed explicitly so a cloud login of another tool is never picked up by accident.
    // The base URL is explicit too: ANTHROPIC_BASE_URL in the environment may belong to another tool.
    this.client = new Anthropic({ apiKey: o.apiKey, baseURL: o.baseURL ?? "https://api.anthropic.com", authToken: null });
  }

  async plan(input: PlannerInput, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<PlannerResult> {
    let last = "";
    // The cost shown is that of every attempt: a discarded first answer was paid for too.
    const total = { input_tokens: 0, output_tokens: 0, usd: 0 as number | null };
    for (let attempt = 1; attempt <= 2; attempt++) {
      const { text, usage } = await this.call(input, onProgress, signal);
      total.input_tokens += usage.input_tokens;
      total.output_tokens += usage.output_tokens;
      total.usd = total.usd === null || usage.usd === null ? null : Math.round((total.usd + usage.usd) * 1000) / 1000;
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonPart(text));
      } catch {
        last = "the answer was not valid JSON";
        continue;
      }
      const problems = checkRawPlan(parsed);
      if (!problems.length) return { raw: parsed as RawPlan, usage: total };
      last = problems.slice(0, 3).join("; ");
    }
    throw new PlannerError(`The planner's answer could not be used (${last}). Try again.`);
  }

  /** One short request, low effort: a prompt of a few sentences needs no long thinking. */
  async musicPrompt(input: MusicPromptInput, signal?: AbortSignal): Promise<string> {
    let msg;
    try {
      msg = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: 2000,
          system: MUSIC_PROMPT_SYSTEM,
          messages: [{ role: "user", content: musicPromptMessage(input) }],
          output_config: { effort: "low" },
        },
        { signal },
      );
    } catch (e) {
      throw apiError(e);
    }
    this.report("music_prompt", msg.usage);
    if (msg.stop_reason === "refusal") throw new PlannerError("The model declined to write a prompt for this scene.");
    const text = cleanMusicPrompt(msg.content.map((b) => (b.type === "text" ? b.text : "")).join(""));
    if (!text) throw new PlannerError("The model wrote no prompt. Try again.");
    return text;
  }

  /** Tags tracks in batches of 80, one short low-effort request each. */
  async musicMoods(items: MoodItem[], signal?: AbortSignal): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (let i = 0; i < items.length; i += 80) {
      const batch = items.slice(i, i + 80);
      let msg;
      try {
        msg = await this.client.beta.messages.create(
          {
            model: this.model,
            max_tokens: 4000,
            system: MOOD_SYSTEM,
            messages: [{ role: "user", content: moodMessage(batch) }],
            output_config: { effort: "low" },
          },
          { signal },
        );
      } catch (e) {
        throw apiError(e);
      }
      this.report("moods", msg.usage);
      Object.assign(out, readMoods(msg.content.map((b) => (b.type === "text" ? b.text : "")).join(""), batch));
    }
    return out;
  }

  /** Set after the API refused the refusal-fallback parameter once; later calls go without it. */
  private noFallback = false;

  private async call(input: PlannerInput, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<{ text: string; usage: PlannerUsage }> {
    const withFallback = !this.noFallback && FALLBACK_DEFAULT.test(this.model);
    try {
      return await this.request(input, withFallback, onProgress, signal);
    } catch (e) {
      // The fallback beta is optional: if this account or model rejects it, plan without it.
      if (withFallback && e instanceof PlannerError && /fallback/i.test(e.message)) {
        this.noFallback = true;
        return this.request(input, false, onProgress, signal);
      }
      throw e;
    }
  }

  private async request(input: PlannerInput, withFallback: boolean, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<{ text: string; usage: PlannerUsage }> {
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: this.o.maxTokens ?? 64000,
        // The retry and a later replan resend the same system prompt and adventure text: cache them.
        cache_control: { type: "ephemeral" },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: userMessage(input) }],
        thinking: { type: "adaptive" },
        output_config: { effort: this.o.effort },
        ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      { signal },
    );
    let chars = 0;
    stream.on("text", (_delta, snapshot) => {
      chars = snapshot.length;
      onProgress?.({ chars, places: (snapshot.match(/"fight_reason"/g) ?? []).length });
    });
    let msg;
    try {
      msg = await stream.finalMessage();
    } catch (e) {
      throw apiError(e);
    }
    const cost = this.report("plan", msg.usage);
    if (msg.stop_reason === "refusal") throw new PlannerError("The model declined to plan this text.");
    if (msg.stop_reason === "max_tokens") throw new PlannerError("The plan was longer than the output limit. Split the adventure or raise PLANNER_MAX_TOKENS.");
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return { text, usage: { input_tokens: cost.input_tokens, output_tokens: cost.output_tokens, usd: PRICES[this.model] ? cost.usd : null } };
  }

  /** Reports the cost of one answer (onUsage) and returns it. */
  private report(purpose: LlmUsage["purpose"], u: { input_tokens?: number | null; output_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }): LlmUsage {
    const price = PRICES[this.model] ?? PRICE_UNKNOWN;
    const input_tokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    const output_tokens = u.output_tokens ?? 0;
    const cost: LlmUsage = { purpose, model: this.model, input_tokens, output_tokens, usd: Math.round(((input_tokens * price[0] + output_tokens * price[1]) / 1e6) * 1000) / 1000 };
    this.o.onUsage?.(cost);
    return cost;
  }
}

/** An SDK error as a PlannerError the game master can act on; anything else unchanged. */
function apiError(e: unknown): unknown {
  if (e instanceof Anthropic.AuthenticationError) return new PlannerError("Anthropic rejected the API key (ANTHROPIC_API_KEY).");
  if (e instanceof Anthropic.RateLimitError) return new PlannerError("Anthropic rate limit reached. Wait a minute and try again.");
  if (e instanceof Anthropic.BadRequestError) return new PlannerError(`Anthropic refused the request: ${e.message}`);
  if (e instanceof Anthropic.APIError) return new PlannerError(`Anthropic error ${e.status ?? ""}: ${e.message}`);
  return e;
}

/** The JSON object in an answer: tolerates a ```json fence or a stray sentence around it. */
export function jsonPart(text: string): string {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  return a >= 0 && b > a ? text.slice(a, b + 1) : text;
}
