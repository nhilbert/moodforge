import { describe, expect, it } from "vitest";
import {
  expandRequest, generationPrompt, planRequest, matchAssets, textSimilarity, estimateTakeCredits,
  type Asset,
} from "../src";

const asset = (p: Partial<Asset>): Asset => ({
  id: p.id ?? "A", kind: "fx", title: "x", source: "generated", file: "x.mp3", format: "mp3", bytes: 1,
  status: "active", created_at: "2026-12-01T00:00:00Z", ...p,
});

describe("expandRequest", () => {
  it("splits fight music into one opener and several bed takes", () => {
    const [op, bed] = expandRequest({ kind: "music", state: "fight", description: "Fight in a collapsing mine" });
    expect(op).toMatchObject({ kind: "music", role: "opener", takes: 1, duration_s: 15, vocals: "none" });
    expect(bed).toMatchObject({ kind: "music", role: "bed", takes: 3, duration_s: 60 });
    expect(bed.tags).toContain("state:fight");
  });
  it("turns success into stingers and keeps normal music as shorter takes", () => {
    expect(expandRequest({ kind: "music", state: "success", description: "Victory" })[0]).toMatchObject({ kind: "stinger", takes: 2 });
    expect(expandRequest({ kind: "music", description: "Mine" })[0]).toMatchObject({ kind: "music", takes: 3, duration_s: 60 });
  });
  it("ambience beds always loop and stay within the 30 s limit", () => {
    const [b] = expandRequest({ kind: "ambience_bed", description: "rain", duration_s: 90 });
    expect(b).toMatchObject({ loop: true, duration_s: 30, takes: 2 });
  });
  it("clamps takes", () => {
    expect(expandRequest({ kind: "fx", description: "door", takes: 50 })[0].takes).toBe(6);
  });
});

describe("generationPrompt", () => {
  it("asks the fight bed to stay steady and varies later takes", () => {
    const [, bed] = expandRequest({ kind: "music", state: "fight", description: "Fight in a mine" });
    const p0 = generationPrompt(bed, 0), p1 = generationPrompt(bed, 1);
    expect(p0).toMatch(/No build-up, no crescendo/);
    expect(p1).not.toBe(p0);
  });
  it("adds wordless choir guidance and exclusions", () => {
    const [s] = expandRequest({ kind: "music", description: "Dark hall", vocals: "wordless", exclude: ["instrumentation:drums"] });
    const p = generationPrompt(s);
    expect(p).toMatch(/no intelligible words/);
    expect(p).toMatch(/No drums\./);
  });
});

describe("matching", () => {
  const lib = [
    asset({ id: "dog", description: "large dog barking twice outdoors", tags: ["element:dog"], duration_ms: 2500 }),
    asset({ id: "door", description: "heavy wooden door slams shut", tags: ["element:door"], duration_ms: 2500 }),
    asset({ id: "bed", kind: "ambience_bed", description: "rain on wooden shutters", loop: true }),
    asset({ id: "bed-noloop", kind: "ambience_bed", description: "rain on wooden shutters" }),
    asset({ id: "gone", description: "large dog barking", status: "rejected" }),
  ];

  it("finds the obvious match and reuses it instead of generating", () => {
    const [spec] = expandRequest({ kind: "fx", description: "a big dog barks", tags: ["element:dog"] });
    const plan = planRequest(spec, lib);
    expect(plan.matches[0].asset.id).toBe("dog");
    expect(plan.reuse).toEqual(["dog"]);
    expect(plan.generate).toBe(0);
    expect(plan.estimated_credits).toBe(0);
  });
  it("never offers rejected assets or non-looping beds", () => {
    const [spec] = expandRequest({ kind: "ambience_bed", description: "rain on shutters" });
    expect(matchAssets(spec, lib).map((m) => m.asset.id)).toEqual(["bed"]);
    const [fx] = expandRequest({ kind: "fx", description: "large dog barking" });
    expect(matchAssets(fx, lib).map((m) => m.asset.id)).not.toContain("gone");
  });
  it("generates the missing takes and estimates their cost", () => {
    const [spec] = expandRequest({ kind: "ambience_bed", description: "rain on shutters" });
    const plan = planRequest(spec, lib);
    expect(plan.reuse).toEqual(["bed"]);
    expect(plan.generate).toBe(1);
    expect(plan.estimated_credits).toBe(estimateTakeCredits(spec));
  });
  it("respects policies", () => {
    const [gen] = expandRequest({ kind: "fx", description: "a big dog barks", policy: "generate" });
    expect(planRequest(gen, lib)).toMatchObject({ reuse: [], generate: 1 });
    const [only] = expandRequest({ kind: "fx", description: "wolf howl", policy: "match_only" });
    expect(planRequest(only, lib)).toMatchObject({ reuse: [], generate: 0 });
  });
  it("keeps fight openers and beds apart and requires the state tag", () => {
    const music = [
      asset({ id: "op", kind: "music", role: "opener", description: "mine fight", tags: ["state:fight"], vocals: "none" }),
      asset({ id: "fb", kind: "music", role: "bed", description: "mine fight", tags: ["state:fight"], vocals: "none" }),
      asset({ id: "calm", kind: "music", description: "mine fight", vocals: "none" }),
    ];
    const [op, bed] = expandRequest({ kind: "music", state: "fight", description: "mine fight" });
    expect(matchAssets(op, music).map((m) => m.asset.id)).toEqual(["op"]);
    expect(matchAssets(bed, music).map((m) => m.asset.id)).toEqual(["fb"]);
  });
  it("text similarity ignores stop words and plural endings", () => {
    expect(textSimilarity("the dogs bark", "a dog barks")).toBe(1);
    expect(textSimilarity("rain", "fire")).toBe(0);
  });
});
