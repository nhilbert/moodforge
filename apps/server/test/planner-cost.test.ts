// The arithmetic behind the planner's budget, and the copies of its answers.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerFiles } from "../src/planner/answers";
import { costOf, estimatePlan, maxOutputOf, priceKnown } from "../src/planner/cost";

const M = 1_000_000;

describe("costOf", () => {
  it("counts input, output and both sides of the cache at their own price", () => {
    expect(costOf("claude-opus-5-5", { input_tokens: M, output_tokens: M })).toEqual({ input_tokens: M, output_tokens: M, usd: 24 });
    expect(costOf("claude-opus-5-5", { cache_creation_input_tokens: M }).usd).toBe(5); // 1.25 × $4
    expect(costOf("claude-opus-5-5", { cache_creation_input_tokens: M, cache_creation: { ephemeral_1h_input_tokens: M } }).usd).toBe(8); // 2 × $4
    expect(costOf("claude-opus-5-5", { cache_read_input_tokens: M }).usd).toBe(0.2);
    expect(costOf("claude-sonnet-4-6", { cache_read_input_tokens: M }).usd).toBe(0.3);
    expect(costOf("claude-opus-5-5", {}).usd).toBe(0);
  });
  it("counts a long prompt to Haiku 5.5 at the higher price", () => {
    expect(costOf("claude-haiku-5-5", { input_tokens: 100_000, output_tokens: 10_000 }).usd).toBe(0.015);
    expect(costOf("claude-haiku-5-5", { input_tokens: 60_000, cache_creation_input_tokens: 60_000, output_tokens: 10_000 }).usd).toBe(0.0925);
  });
  it("adds up every attempt of an answer with its own model's price", () => {
    const u = { input_tokens: 1000, output_tokens: 1000, iterations: [
      { type: "message", model: null, input_tokens: M, output_tokens: 0 }, { type: "fallback_message", model: "claude-opus-4-8", input_tokens: M, output_tokens: M },
    ] };
    expect(costOf("claude-opus-5-5", u)).toEqual({ input_tokens: 2 * M, output_tokens: M, usd: 34 });
  });
  it("knows a dated name, and counts an unknown model at the highest price", () => {
    expect(costOf("claude-haiku-4-5-20251001", { output_tokens: M }).usd).toBe(5);
    expect(priceKnown("claude-future-9")).toBe(false);
    expect(costOf("claude-future-9", { input_tokens: M, output_tokens: M }).usd).toBe(60);
    expect(maxOutputOf("claude-haiku-4-5")).toBe(64_000);
  });
  it("loses nothing of small answers", () => {
    expect(costOf("claude-haiku-5-5", { input_tokens: 300, output_tokens: 40 }).usd).toBe(0.00005);
  });
});

describe("estimatePlan", () => {
  it("gives a range within the most an answer can cost, around the last plan when there is one", () => {
    const e = estimatePlan("claude-opus-5-5", 50_000, 128_000);
    expect(e.low).toBeLessThan(e.high);
    expect(e.high).toBeLessThan(e.max);
    expect(e.max).toBeCloseTo(0.25 + 2.56);
    const again = estimatePlan("claude-opus-5-5", 50_000, 128_000, { input_tokens: 1, output_tokens: 20_000, usd: 1 });
    expect(again.low).toBeCloseTo(0.25 + 0.28);
    expect(again.high).toBeCloseTo(0.25 + 0.6);
    expect(estimatePlan("claude-opus-5-5", M, 10_000).high).toBe(estimatePlan("claude-opus-5-5", M, 10_000).max);
  });
});

describe("answerFiles", () => {
  it("keeps the last answers as they came, and never stops a plan", () => {
    const dir = mkdtempSync(join(tmpdir(), "moodforge-answers-"));
    try {
      const save = answerFiles(join(dir, "planner-answers"));
      let at = "";
      for (let i = 0; i < 25; i++) at = save(`answer ${i}`)!;
      expect(readFileSync(join(dir, at), "utf8")).toBe("answer 24");
      expect(readdirSync(join(dir, "planner-answers"))).toHaveLength(20);
      const said: string[] = [];
      expect(answerFiles(join(dir, at, "no-folder"), (m) => said.push(m))("x")).toBeUndefined();
      expect(said).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
