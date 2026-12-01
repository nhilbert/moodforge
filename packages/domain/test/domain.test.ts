import { describe, expect, it } from "vitest";
import {
  layerGain, gainToDisplay, LAYER_RANGE_DB,
  TRIANGLE, toPoint, toWeights, levels, faderToGain,
  pickNext, nextInSequence, emptyHistory, rating, score,
  nextSpotDelay, nextTake, everyText, newId,
} from "../src";

const seq = (...xs: number[]) => { let i = 0; return () => xs[i++ % xs.length]; };

describe("balance triangle", () => {
  it("round-trips weights through points", () => {
    const w: [number, number, number] = [0.5, 0.3, 0.2];
    const [x, y] = toPoint(w);
    const back = toWeights(x, y);
    back.forEach((v, i) => expect(v).toBeCloseTo(w[i], 6));
  });
  it("vertices give a single layer", () => {
    expect(toWeights(...TRIANGLE[0])).toEqual([1, 0, 0]);
    const amb = toWeights(...TRIANGLE[1]);
    expect(amb[1]).toBeCloseTo(1);
  });
  it("clamps points outside the triangle", () => {
    const w = toWeights(-500, 900);
    expect(w.every((v) => v >= 0)).toBe(true);
    expect(w.reduce((a, b) => a + b)).toBeCloseTo(1);
  });
  it("centre means all layers at full level", () => {
    expect(levels([1 / 3, 1 / 3, 1 / 3])).toEqual([1, 1, 1]);
    expect(levels([0.5, 0.25, 0.25])).toEqual([1, 0.5, 0.5]);
  });
  it("fader taper: 0 is silent, 1 is unity, monotone", () => {
    expect(faderToGain(0)).toBe(0);
    expect(faderToGain(1)).toBeCloseTo(1);
    expect(faderToGain(0.5)).toBeLessThan(faderToGain(0.6));
    expect(faderToGain(0.5)).toBeCloseTo(Math.pow(10, -24 / 20));
  });
});

describe("layer gain (gentle triangle)", () => {
  const db = (g: number) => 20 * Math.log10(g);
  it("full level is unity, zero is silent", () => {
    expect(layerGain(1)).toBeCloseTo(1);
    expect(layerGain(0)).toBe(0);
  });
  it("a layer at a third of the loudest is still clearly audible (> -15 dB)", () => {
    expect(db(layerGain(1 / 3))).toBeGreaterThan(-15);
  });
  it("puck halfway from centre to the music corner keeps both other layers within 12 dB", () => {
    // centre (1/3,1/3,1/3) to vertex (1,0,0), halfway: (2/3,1/6,1/6) -> rel 0.25
    const w = [2 / 3, 1 / 6, 1 / 6] as const;
    const rel = w.map((x) => x / Math.max(...w));
    expect(db(layerGain(rel[1]))).toBeGreaterThan(-LAYER_RANGE_DB);
  });
  it("is monotone", () => {
    for (let r = 0.01; r < 1; r += 0.01) expect(layerGain(r + 0.01)).toBeGreaterThan(layerGain(r));
  });
  it("display follows a 40 dB scale", () => {
    expect(gainToDisplay(1)).toBe(100);
    expect(gainToDisplay(0.1)).toBe(50);
    expect(gainToDisplay(0)).toBe(0);
  });
});

describe("selection", () => {
  const c = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("never repeats the current track when there is another", () => {
    const h = emptyHistory();
    for (let i = 0; i < 50; i++) expect(pickNext(c, "Mystery", h, 0, "a")?.id).not.toBe("a");
  });
  it("excludes thumbed-down tracks", () => {
    const h = emptyHistory();
    h.excluded.add("b"); h.excluded.add("c");
    expect(pickNext(c, "Mystery", h, 0, "a")?.id).toBe("a");
    h.excluded.add("a");
    expect(pickNext(c, "Mystery", h, 0, "a")).toBeUndefined();
  });
  it("prefers tracks not played recently", () => {
    const h = emptyHistory();
    const now = 60 * 60 * 1000;
    h.played.push({ id: "b", at: now - 60_000 });
    // rng=0 picks the top-ranked candidate
    expect(pickNext(c, "Mystery", h, now, "a", () => 0)?.id).toBe("c");
  });
  it("prefers mood matches", () => {
    const h = emptyHistory();
    const m = [{ id: "x", moods: ["Horror"] }, { id: "y", moods: ["Epic"] }];
    expect(score(m[0], "Horror", h, 0)).toBeGreaterThan(score(m[1], "Horror", h, 0));
  });
  it("rating follows the formula and is clipped", () => {
    expect(rating({ ups: 1, downs: 0, skips: 0, plays: 1 })).toBeCloseTo(0.25);
    expect(rating({ ups: 0, downs: 9, skips: 0, plays: 0 })).toBe(-1);
  });
  it("sequence mode wraps and skips excluded pins", () => {
    const h = emptyHistory();
    h.excluded.add("b");
    expect(nextInSequence(["a", "b", "c"], h, "a")).toBe("c");
    expect(nextInSequence(["a", "b", "c"], h, "c")).toBe("a");
  });
});

describe("ambience helpers", () => {
  it("spot delay stays in range", () => {
    expect(nextSpotDelay([4, 12], () => 0)).toBe(4);
    expect(nextSpotDelay([4, 12], () => 1)).toBe(12);
  });
  it("next take avoids the previous one", () => {
    expect(nextTake(["a", "b"], "a", seq(0, 0.9))).toBe("b");
    expect(nextTake(["a"], "a")).toBe("a");
  });
  it("formats intervals", () => {
    expect(everyText([4, 12])).toBe("every 4–12 s");
    expect(everyText([60, 180])).toBe("every 1–3 min");
  });
  it("ids are 26 chars and time-sortable", () => {
    expect(newId(1)).toHaveLength(26);
    expect(newId(1000) < newId(2000)).toBe(true);
  });
});
