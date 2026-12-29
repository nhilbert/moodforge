import { describe, expect, it } from "vitest";
import { cappedGain, ceilingCurve, MAIN_CEILING, STREAM_CEILING } from "../src/audio/limiter";
import { DECODED_BUDGET, decodedBudget } from "../src/audio/bufferCache";

describe("limiter", () => {
  it("leaves normal level alone and never lets a peak above the ceiling", () => {
    for (const ceiling of [MAIN_CEILING, STREAM_CEILING]) {
      const curve = ceilingCurve(ceiling), at = (x: number) => curve[Math.round(((x / 4 + 1) / 2) * (curve.length - 1))];
      for (const x of [-0.5, -0.125, 0, 0.25, 0.5]) expect(at(x)).toBeCloseTo(x, 6);
      expect(Math.max(...curve)).toBeLessThanOrEqual(ceiling + 1e-6);
      for (let i = 1; i < curve.length; i++) expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
    }
  });
  it("the normalisation turns a sound up only until its peak reaches full scale", () => {
    expect(cappedGain(1.66, 0.9)).toBeCloseTo(1.11, 2);
    expect(cappedGain(1.66, 0.2)).toBe(1.66);
    expect(cappedGain(0.5, 1)).toBe(0.5); // turned down: as measured
    expect(cappedGain(1, 1)).toBe(1);
  });
});

it("phones and small machines get the small memory budget", () => {
  expect(decodedBudget(8, true)).toBe(DECODED_BUDGET.small);
  expect(decodedBudget(4, false)).toBe(DECODED_BUDGET.small);
  expect(decodedBudget(8, false)).toBe(DECODED_BUDGET.large);
  expect(decodedBudget(undefined, false)).toBe(DECODED_BUDGET.large);
});
