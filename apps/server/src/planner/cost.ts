// What the planner's model costs: list prices, limits per model, the cost of an answer from its
// usage, and an estimate before the call. Pure, so the budget's arithmetic is tested on its own.

import type { PlannerUsage } from "@moodforge/domain";

interface ModelInfo {
  /** USD per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
  /** Most tokens one answer can have. */
  maxOutput: number;
  /** Prices for prompts above so many tokens. */
  above?: { tokens: number; input: number; output: number; cacheRead: number };
}

const model = (input: number, output: number, cacheRead = input / 10, maxOutput = 128_000): ModelInfo => ({ input, output, cacheRead, maxOutput });

/** List prices as of 2026-12, https://platform.claude.com/docs/en/about-claude/pricing. */
const MODELS: Record<string, ModelInfo> = {
  "claude-fable-5-2": model(8, 40, 0.2),
  "claude-mythos-5-2": model(8, 40, 0.2),
  "claude-fable-5-1": model(10, 50, 0.25),
  "claude-mythos-5-1": model(10, 50, 0.25),
  "claude-fable-5": model(10, 50),
  "claude-mythos-5": model(10, 50),
  "claude-opus-5-6": model(4, 20, 0.2),
  "claude-opus-5-5": model(4, 20, 0.2),
  "claude-opus-5": model(5, 25),
  "claude-opus-4-8": model(5, 25),
  "claude-opus-4-7": model(5, 25),
  "claude-opus-4-6": model(5, 25),
  "claude-sonnet-5-6": model(2, 10, 0.1),
  "claude-sonnet-5-5": model(2, 10, 0.1),
  "claude-sonnet-5": model(2, 10),
  "claude-sonnet-4-6": model(3, 15),
  "claude-haiku-5-5": { ...model(0.1, 0.5), above: { tokens: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 } },
  "claude-haiku-4-5": model(1, 5, 0.1, 64_000),
};

/** A model that is not listed counts at the highest price, so the budget errs on the safe side. */
const UNKNOWN = model(10, 50, 1);

/** The entry of a model, also when its name carries a date ("claude-haiku-4-5-20251001"). */
const info = (name: string): ModelInfo | undefined => MODELS[name] ?? MODELS[name.replace(/-\d{8}$/, "")];

export const priceKnown = (name: string): boolean => !!info(name);
export const maxOutputOf = (name: string): number => (info(name) ?? UNKNOWN).maxOutput;

/** The token counts of an answer or of one attempt in it, as the Messages API names them. */
export interface Tokens {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
}
export interface Usage extends Tokens {
  /** With a refusal fallback: every attempt with the model that made it. The counts above are then the last one's only. */
  iterations?: (Tokens & { model?: string | null })[] | null;
}

function costOfOne(name: string, u: Tokens): { input: number; output: number; usd: number } {
  const m = info(name) ?? UNKNOWN;
  const plain = u.input_tokens ?? 0, read = u.cache_read_input_tokens ?? 0, write = u.cache_creation_input_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  const input = plain + read + write;
  const p = m.above && input > m.above.tokens ? m.above : m;
  // Writing to the cache costs 1.25 times the input price, or twice when kept for an hour.
  const hour = Math.min(write, u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const usd = (plain * p.input + read * p.cacheRead + (write - hour) * p.input * 1.25 + hour * p.input * 2 + output * p.output) / 1e6;
  return { input, output, usd };
}

/** Tokens and US dollars of one answer, every attempt in it counted at its own model's price. Rounded to a millionth, so many small answers add up. */
export function costOf(name: string, u: Usage): { input_tokens: number; output_tokens: number; usd: number } {
  const parts = u.iterations?.length ? u.iterations.map((i) => costOfOne(i.model || name, i)) : [costOfOne(name, u)];
  const sum = (k: "input" | "output" | "usd") => parts.reduce((s, p) => s + p[k], 0);
  return { input_tokens: sum("input"), output_tokens: sum("output"), usd: Math.round(sum("usd") * 1e6) / 1e6 };
}

/** Tokens of a text, on the high side: German text has about three characters per token. */
export const tokensOf = (chars: number): number => Math.ceil(chars / 3);

/** What a plan will probably cost, in US dollars. */
export interface PlanCost {
  low: number;
  high: number;
  /** The most one answer can cost: it writes up to the output limit. */
  max: number;
}

/**
 * Cost of a plan before it is made. How much the model writes (thinking included) is known only
 * afterwards, so this is a range: around the last plan's length when there was one, else from the
 * length of the text.
 */
export function estimatePlan(name: string, inputTokens: number, maxTokens: number, last?: PlannerUsage): PlanCost {
  const out = (n: number) => Math.min(maxTokens, Math.round(n));
  const [low, high] = last?.output_tokens
    ? [out(last.output_tokens * 0.7), out(last.output_tokens * 1.5)]
    : [out(Math.max(4000, inputTokens * 0.25)), out(Math.max(16_000, inputTokens * 1.5))];
  const usd = (output_tokens: number) => costOf(name, { cache_creation_input_tokens: inputTokens, output_tokens }).usd;
  return { low: usd(low), high: usd(high), max: usd(maxTokens) };
}
