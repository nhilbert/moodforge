import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AmbienceElement, Soundscape } from "@moodforge/domain";
import type { EngineEvent, Part } from "../src/audio/engine";
import { FakeAudio, fakeEngine } from "./fakeAudio";

// One draw for everything random (where a take begins, which take is next, when a spot comes).
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0.3); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const wait = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);

const bed = (id: string, ...assets: string[]): AmbienceElement => ({ id, label: id, type: "continuous", assets, default_on: true, level: 0.6 });
const spot = (id: string, ...assets: string[]): AmbienceElement => ({ id, label: id, type: "occasional", assets, default_on: true, level: 0.6, interval_s: [4, 6] });
const scape = (id: string, ...elements: AmbienceElement[]): Soundscape => ({ id, name: id, elements });

describe("continuous parts", () => {
  it("go on with another take, or the same one, when the next take cannot be loaded", async () => {
    const { ctx, engine } = fakeEngine({ a: 30 }); // b is missing
    await engine.resume();
    void engine.setSoundscape(scape("s", bed("rain", "a", "b")), 1);
    await wait(1);
    // Between two hand-overs one source sounds at full level: there is no gap to be filled later.
    for (let t = 0; t < 200; t += 0.25) { await wait(0.25); expect(ctx.sounding.some((s) => ctx.currentTime - s.startedAt < 28)).toBe(true); }
    expect(engine.partMissing("rain")).toBe(false);
    engine.dispose();
  });

  it("repeat while the next take is still on its way", async () => {
    let slow = false;
    const { ctx, engine } = fakeEngine({ a: 30, b: 30 }, { wait: () => new Promise((r) => setTimeout(r, slow ? 60_000 : 0)) });
    await engine.resume();
    void engine.buffer("a");
    await wait(0.1);
    slow = true;
    void engine.setSoundscape(scape("s", bed("rain", "a", "b")), 1);
    for (let t = 0; t < 50; t += 0.25) { await wait(0.25); expect(ctx.sounding.some((s) => ctx.currentTime - s.startedAt < 28)).toBe(true); }
    expect(new Set(ctx.sources.map((s) => s.buffer)).size).toBe(1);
    engine.dispose();
  });

  it("say that the file is missing and start once it arrives", async () => {
    const files: Record<string, number> = {};
    const { ctx, engine } = fakeEngine(files);
    await engine.resume();
    void engine.setSoundscape(scape("s", bed("rain", "a", "b")), 1);
    await wait(2);
    expect(engine.partMissing("rain")).toBe(true);
    files.b = 30;
    await wait(40);
    expect(engine.partMissing("rain")).toBe(false);
    expect(ctx.sounding.length).toBe(1);
    engine.dispose();
  });

  it("do not hand over while the device holds the sound", async () => {
    const { ctx, engine } = fakeEngine({ a: 30, b: 30 });
    await engine.resume();
    void engine.setSoundscape(scape("s", bed("rain", "a", "b")), 1);
    await wait(1);
    await ctx.suspend();
    const before = ctx.sources.length;
    await wait(600);
    expect(ctx.sources.length).toBe(before);
    await ctx.resume();
    await wait(60);
    expect(ctx.sounding.length).toBeGreaterThan(0);
    engine.dispose();
  });

  it("stay off when switched off while the file was loading", async () => {
    const { ctx, engine } = fakeEngine({ a: 30 }, { wait: () => new Promise((r) => setTimeout(r, 3000)) });
    await engine.resume();
    const el = bed("rain", "a");
    void engine.setSoundscape(scape("s", { ...el, default_on: false }), 1);
    await wait(1);
    void engine.setElement("s", el, true);
    await wait(1);
    void engine.setElement("s", el, false);
    await wait(5);
    expect(ctx.sounding.length).toBe(0);
    engine.dispose();
  });
});

describe("occasional parts", () => {
  it("do not pile up while the device holds the sound", async () => {
    const { ctx, engine } = fakeEngine({ drip: 1 });
    await engine.resume();
    void engine.setSoundscape(scape("s", spot("drips", "drip")), 1);
    await wait(10);
    expect(ctx.sources.length).toBeGreaterThan(0);
    await ctx.suspend();
    const before = ctx.sources.length;
    await wait(300);
    expect(ctx.sources.length).toBe(before);
    await ctx.resume();
    await wait(0.1);
    expect(ctx.sounding.length).toBeLessThanOrEqual(1);
    await wait(10);
    expect(ctx.sources.length).toBeGreaterThan(before);
    engine.dispose();
  });
  it("neither does a pad", async () => {
    const { ctx, engine } = fakeEngine({ door: 1 });
    await engine.resume();
    await ctx.suspend();
    expect(await engine.playFx("door", true)).toBe("held");
    expect(ctx.sources.length).toBe(0);
    engine.dispose();
  });
});

describe("changing the background", () => {
  const slow = { wait: () => new Promise((r) => setTimeout(r, 1500)) };

  it("a part switched while the files load starts as it was switched", async () => {
    const { engine } = fakeEngine({ a: 30, h: 30, w: 30 }, slow);
    await engine.resume();
    void engine.setSoundscape(scape("old", bed("a", "a")), 1);
    await wait(3);
    const hum = bed("hum", "h"), wind = bed("wind", "w");
    let humOn = true;
    const parts = (): Part[] => [{ el: hum, on: humOn, level: 0.6 }, { el: wind, on: true, level: 0.6 }];
    void engine.setSoundscape(scape("new", hum, wind), 1, parts);
    await wait(0.3);
    humOn = false;
    void engine.setElement("new", hum, false);
    expect(engine.soundscape!.elements.has("hum")).toBe(false); // the old background is left alone
    await wait(4);
    expect(engine.soundscape!.scape.id).toBe("new");
    expect(engine.soundscape!.elements.get("hum")!.on).toBe(false);
    expect(engine.soundscape!.elements.get("wind")!.on).toBe(true);
    engine.dispose();
  });

  it("switching a part off does not wait for its other take", async () => {
    const { engine } = fakeEngine({ a: 30 }, { wait: async () => undefined });
    await engine.resume();
    const el = bed("rain", "a", "late");
    void engine.setSoundscape(scape("s", el), 1);
    await wait(2);
    const p = engine.soundscape!.elements.get("rain")!;
    void engine.setElement("s", el, false);
    expect(p.on).toBe(false);
    engine.dispose();
  });

  it("the same background is brought up to date without a restart", async () => {
    const { ctx, engine } = fakeEngine({ a: 30, b: 30, c: 30 });
    await engine.resume();
    const rain = bed("rain", "a"), wind = bed("wind", "b"), crowd = bed("crowd", "c");
    void engine.setSoundscape(scape("s", rain, wind), 1);
    await wait(2);
    const player = engine.soundscape, started = ctx.sources.length;
    await engine.syncSoundscape(scape("s", rain, wind), 1, () => [rain, wind].map((el) => ({ el, on: true, level: 0.6 })));
    expect(engine.soundscape).toBe(player);
    expect(ctx.sources.length).toBe(started);
    await engine.syncSoundscape(scape("s", rain, crowd), 1, () => [{ el: rain, on: true, level: 0.2 }, { el: crowd, on: true, level: 0.6 }]);
    await wait(5);
    expect(engine.soundscape).toBe(player);
    expect(engine.soundscape!.elements.get("rain")!.level).toBe(0.2);
    expect([...engine.soundscape!.elements.keys()]).toEqual(["rain", "crowd"]);
    expect(ctx.sounding.length).toBe(2);
    engine.dispose();
  });

  it("a hard stop also ends the background that still fades out", async () => {
    const { ctx, engine } = fakeEngine({ a: 30, b: 30 });
    await engine.resume();
    void engine.setSoundscape(scape("old", bed("a", "a")), 1);
    await wait(2);
    void engine.setSoundscape(scape("new", bed("b", "b")), 6);
    await wait(1);
    expect(ctx.sounding.length).toBe(2);
    engine.hardStop();
    expect(ctx.sounding.length).toBe(0);
    await wait(60);
    expect(ctx.sounding.length).toBe(0);
    engine.dispose();
  });
});

describe("decoded sounds in memory", () => {
  it("stay within the budget; what plays, fades out or is on a pad stays", async () => {
    const files: Record<string, number> = { pad: 10 };
    for (let i = 0; i < 20; i++) files[`t${i}`] = 100;
    const one = 100 * 100 * 2 * 4; // seconds × rate × channels × bytes
    const { engine } = fakeEngine(files, { budget: one * 3 });
    await engine.resume();
    engine.setPads(["pad"]);
    for (let i = 0; i < 20; i++) {
      void engine.setSoundscape(scape(`s${i}`, bed(`p${i}`, `t${i}`)), 6);
      await wait(2);
      expect(engine.inMemory(`t${i}`)).toBe(true);
      if (i) expect(engine.inMemory(`t${i - 1}`)).toBe(true); // fading out
      expect(engine.inMemory("pad")).toBe(true);
    }
    await wait(10);
    expect(engine.buffers.bytes).toBeLessThanOrEqual(one * 3);
    expect(engine.inMemory("t0")).toBe(false);
    engine.dispose();
  });
});

describe("music", () => {
  async function music(files: Record<string, number>) {
    const x = fakeEngine(files);
    const seen: EngineEvent[] = [];
    x.engine.on((e) => { if (e.type !== "tick") seen.push(e); });
    await x.engine.resume();
    await wait(0.1);
    return { ...x, seen, el: () => FakeAudio.made.find((a) => a.src && !a.ended)! };
  }
  const now = { fadeOut: 2, fadeIn: 2 };

  it("a refused start is an interruption, not a broken file, and Continue plays the track", async () => {
    const { engine, seen } = await music({ a: 100 });
    FakeAudio.refuse = "NotAllowedError";
    await engine.playMusic("a", now);
    expect(seen).toEqual([{ type: "interrupted" }]);
    FakeAudio.refuse = null;
    expect(await engine.recover()).toBe(true);
    expect(engine.nowPlaying?.assetId).toBe("a");
    expect(seen.at(-1)).toEqual({ type: "recovered" });
    engine.dispose();
  });

  it("a broken file is reported once, also when both the element and play() complain", async () => {
    const { engine, seen, el } = await music({ a: 100 });
    FakeAudio.refuse = "NotSupportedError";
    const p = engine.playMusic("a", now);
    await wait(0);
    const e = el(); if (e) { e.error = {}; e.onerror?.(); }
    await p;
    expect(seen).toEqual([{ type: "track-error", assetId: "a", reason: "broken" }]);
    engine.dispose();
  });

  it("a hard stop while a track starts reports nothing", async () => {
    const { engine, seen } = await music({ a: 100 });
    FakeAudio.opening = true;
    const p = engine.playMusic("a", now);
    await wait(0);
    engine.hardStop();
    await p;
    expect(seen).toEqual([]);
    engine.dispose();
  });

  it("what plays goes on until the next file is here", async () => {
    const { engine, seen } = await music({ a: 100 });
    const taken = vi.fn();
    await engine.playMusic("a", { ...now, onTaken: taken });
    expect(taken).toHaveBeenCalledTimes(1);
    await engine.playMusic("gone", { ...now, onTaken: taken });
    expect(taken).toHaveBeenCalledTimes(1);
    expect(engine.nowPlaying?.assetId).toBe("a");
    expect(seen).toEqual([{ type: "track-error", assetId: "gone", reason: "missing" }]);
    engine.dispose();
  });

  it("sound that comes back by itself is reported", async () => {
    const { engine, ctx, seen } = await music({ a: 100 });
    await engine.playMusic("a", now);
    await ctx.suspend();
    await ctx.resume();
    await wait(0.1);
    expect(seen.map((e) => e.type)).toEqual(["interrupted", "recovered"]);
    engine.dispose();
  });

  it("the unlocked elements serve an evening of tracks and quick skips", async () => {
    const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`m${i}`, 100]));
    const { engine } = await music(files);
    const unlocked = FakeAudio.made.length;
    for (let i = 0; i < 20; i++) { await engine.playMusic(`m${i}`, { fadeOut: 8, fadeIn: 8 }); await wait(30); }
    // Skips have a gap before the next track: a skipped-over one never sounded and frees its element.
    for (let i = 20; i < 40; i++) { void engine.playMusic(`m${i}`, { fadeOut: 2, delay: 3, fadeIn: 3 }); await wait(0.1); }
    await wait(10);
    expect(engine.nowPlaying?.assetId).toBe("m39");
    expect(FakeAudio.made.length).toBe(unlocked);
    engine.dispose();
  });
});
