import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset, Scene } from "@moodforge/domain";
import type { EngineEvent, Part } from "../src/audio/engine";
import { LiveController, SESSION_GAP_MS, STOPPED_HINT, toastMs, type LiveEngine } from "../src/live/controller";
import type { Library } from "../src/store/library";

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); });
afterEach(() => { vi.useRealTimers(); });
const wait = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);

const asset = (id: string, over: Partial<Asset> = {}): Asset => ({
  id, kind: "music", title: id, source: "test_tone", file: id, format: "wav", bytes: 1, status: "active", created_at: "2026-01-01",
  duration_ms: 100_000, moods: ["Calm"], ...over,
});
const scene = (id: string, over: Partial<Scene> = {}): Scene => ({
  id, name: id, summary: "", default_mood: "Calm",
  slots: [{ state: "normal", pins: ["n1", "n2", "n3"], mode: "sequence" }, { state: "fight", pins: ["f1"], mode: "sequence" }, { state: "success", pins: ["s1"], mode: "sequence" }],
  soundscapes: [{ id: `${id}-bg`, name: "bg", elements: [
    { id: `${id}-rain`, label: "Rain", type: "continuous", assets: ["r"], default_on: true, level: 0.6 },
    { id: `${id}-hum`, label: "Hum", type: "continuous", assets: ["h"], default_on: false, level: 0.4 },
  ] }],
  pads: [{ key: 1, label: "Door", asset_id: "door" }], ...over,
});

/** Stands in for the engine: tracks play when their file is there, and a position can be set. */
class FakeEngine {
  listeners = new Set<(e: EngineEvent) => void>();
  bad = new Map<string, "missing" | "broken">();
  playing: { assetId: string; position: number; duration: number } | null = null;
  fx: string[] = [];
  scape: { id: string; parts: () => Part[]; how: string } | null = null;
  scapeCalls: string[] = [];
  recovers = true;
  recoverMs = 0;
  on(f: (e: EngineEvent) => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(e: EngineEvent) { for (const f of this.listeners) f(e); }
  async resume() {}
  async recover() { if (this.recoverMs) await new Promise((r) => setTimeout(r, this.recoverMs)); return this.recovers; }
  async preload() { return []; }
  setPads() {} setLayerGains() {} setMaster() {} setStreamLevel() {} bridge() {} fadeAll() {} unfade() {} setElementLevel() {}
  streamTrack() { return {} as MediaStreamTrack; }
  get nowPlaying() { return this.playing; }
  async playMusic(id: string | null, o: { onTaken?: () => void }) {
    if (!id) { this.playing = null; return; }
    const bad = this.bad.get(id);
    if (bad === "missing") { this.emit({ type: "track-error", assetId: id, reason: "missing" }); return; }
    this.playing = { assetId: id, position: 0, duration: 100 };
    o.onTaken?.();
    if (bad) { this.playing = null; this.emit({ type: "track-error", assetId: id, reason: bad }); }
  }
  seekMusic(s: number) { if (this.playing) this.playing.position = s; }
  get soundscape() { return this.scape ? ({ scape: { id: this.scape.id } } as never) : null; }
  async setSoundscape(s: { id: string } | null, _secs: number, parts?: () => Part[]) { this.scapeCalls.push("set"); this.scape = s && { id: s.id, parts: parts!, how: "set" }; }
  async syncSoundscape(s: { id: string } | null, _secs: number, parts: () => Part[]) { this.scapeCalls.push("sync"); this.scape = s && { id: s.id, parts, how: "sync" }; }
  async setElement() {}
  partMissing() { return false; }
  spotNextAt() { return 0; }
  async playFx(id: string) { this.fx.push(id); return "played" as const; }
  hardStop() { this.playing = null; this.scape = null; }
  rms() { return 0; }
  tick(position?: number) { if (position !== undefined && this.playing) this.playing.position = position; this.emit({ type: "tick" }); }
}

function setup(o: { assets?: Asset[]; scenes?: Scene[]; stored?: Record<string, string> } = {}) {
  const assets = new Map((o.assets ?? ["n1", "n2", "n3", "f1", "s1", "r", "h", "door"].map((id) => asset(id))).map((a) => [a.id, a]));
  const stored = o.stored ?? {};
  const onChange = new Set<() => void>();
  const lib = {
    get: (id: string) => assets.get(id), onChange: (f: () => void) => { onChange.add(f); return () => undefined; },
    blob: async () => undefined, trim: () => 1, end: (id: string) => { const ms = assets.get(id)?.audible_end_ms; return ms ? ms / 1000 : undefined; },
  } as unknown as Library;
  const engine = new FakeEngine();
  const c = new LiveController(lib, {
    engine: () => engine as unknown as LiveEngine,
    storage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
  });
  c.setScenes(o.scenes ?? [scene("tavern"), scene("cave")]);
  return { c, engine, assets, stored, arrived: () => onChange.forEach((f) => f()) };
}

describe("tracks that cannot play", () => {
  it("the search goes on until a playable one is found, however many fail", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `m${i}`);
    const { c, engine } = setup({ assets: ids.map((id) => asset(id)), scenes: [scene("tavern", { slots: [{ state: "normal", pins: ids, mode: "sequence" }] })] });
    ids.slice(0, 11).forEach((id, i) => engine.bad.set(id, i % 2 ? "missing" : "broken"));
    void c.start();
    await wait(10);
    expect(engine.playing?.assetId).toBe("m11");
    expect(c.t.nowPlaying).toBe("m11");
  });

  it("the track that still plays stays named and is followed by itself when nothing else can play", async () => {
    const { c, engine } = setup();
    await c.start();
    expect(c.t.nowPlaying).toBe("n1");
    engine.bad.set("n2", "missing");
    engine.bad.set("n3", "missing");
    void c.skip();
    await wait(5);
    expect(engine.playing?.assetId).toBe("n1");
    expect(c.t.nowPlaying).toBe("n1");
    expect(c.t.error?.text).toContain("this one goes on");
    engine.playing = null;
    engine.emit({ type: "track-ended", assetId: "n1" });
    await wait(1);
    expect(engine.playing).toMatchObject({ assetId: "n1" });
  });

  it("with nothing left, the music starts when a file arrives", async () => {
    const assets = ["n1", "r", "h", "door"].map((id) => asset(id, id === "n1" ? { remote: true } : {}));
    const { c, engine, arrived } = setup({ assets });
    engine.bad.set("n1", "missing");
    await c.start();
    expect(c.t.nowPlaying).toBeNull();
    expect(c.t.error?.text).toContain("starts when the first file has arrived");
    engine.bad.clear();
    delete assets[0].remote;
    arrived();
    await wait(1);
    expect(c.t.nowPlaying).toBe("n1");
  });
});

describe("after a hard stop", () => {
  it("nothing sounds until Resume, and Resume plays what was chosen meanwhile", async () => {
    const { c, engine } = setup();
    await c.start();
    c.silence(); c.silence();
    expect(c.t.silenced).toBe(2);
    await c.pad(1);
    expect(c.t.toast?.text).toBe(STOPPED_HINT);
    await c.setState("fight");
    expect(c.t.toast?.text).toContain(STOPPED_HINT);
    await c.setScene("cave");
    await c.setState("fight");
    await c.skip();
    await c.setMood("Epic");
    await c.reloadAmbience();
    c.setScenes([...c.scenes]);
    await wait(30);
    expect(engine.fx).toEqual([]);
    expect(engine.playing).toBeNull();
    expect(engine.scape).toBeNull();
    expect(c.t.nowPlaying).toBeNull();
    await c.resumeFromSilence();
    expect(engine.playing?.assetId).toBe("f1");
    expect(engine.scape?.id).toBe("cave-bg");
    await c.pad(1);
    expect(engine.fx).toEqual(["door"]);
  });
});

describe("Success", () => {
  it("plays to the audible end of its stinger, then returns", async () => {
    const { c, engine, assets } = setup();
    assets.get("s1")!.audible_end_ms = 28_000;
    await c.start();
    await c.setState("success");
    expect(engine.playing?.assetId).toBe("s1");
    engine.playing!.duration = 30;
    await wait(15);
    engine.tick(15);
    expect(c.s.state).toBe("success");
    expect(Math.round((c.t.returnAt! - Date.now()) / 1000)).toBe(13);
    engine.tick(28.1);
    await wait(0);
    expect(c.s.state).toBe("normal");
    expect(engine.playing?.assetId).not.toBe("s1");
  });
  it("without a stinger returns after 12 s", async () => {
    const { c, engine } = setup({ scenes: [scene("tavern", { slots: [{ state: "normal", pins: ["n1", "n2"], mode: "sequence" }] })] });
    await c.start();
    await c.setState("success");
    await wait(11); engine.tick(11);
    expect(c.s.state).toBe("success");
    await wait(1.1); engine.tick(12);
    expect(c.s.state).toBe("normal");
  });
  it("Hold stays", async () => {
    const { c, engine } = setup();
    await c.start();
    await c.setState("success");
    c.holdSuccess();
    engine.tick(100);
    engine.emit({ type: "track-ending", assetId: "s1" });
    await wait(1);
    expect(c.s.state).toBe("success");
    expect(engine.playing?.assetId).toBe("s1");
  });
});

describe("live switches of ambience parts", () => {
  const rain = (c: LiveController) => c.scenes[0].soundscapes[0].elements[0];

  it("survive a reload within the session, not into a new one", async () => {
    const { c, stored } = setup();
    await c.start();
    await c.toggleElement("tavern-rain");
    c.setElementLevel("tavern-rain", 0.1);
    await wait(3600);
    const again = setup({ stored }).c;
    expect(again.elementOn(rain(again))).toBe(false);
    expect(again.elementLevel(rain(again))).toBe(0.1);
    await wait(SESSION_GAP_MS / 1000 + 1);
    const nextWeek = setup({ stored }).c;
    expect(nextWeek.elementOn(rain(nextWeek))).toBe(true);
    expect(nextWeek.elementLevel(rain(nextWeek))).toBe(0.6);
  });

  it("kept by an older version of the app belong to no session", () => {
    const { c } = setup({ stored: { "moodforge.live.v1": JSON.stringify({ sceneId: "cave", elOn: { "tavern-rain": false }, elLevel: { "tavern-rain": 0 } }) } });
    expect(c.elementOn(rain(c))).toBe(true);
    expect(c.s.sceneId).toBe("cave");
  });

  it("give way to an edit in the scene, value by value", async () => {
    const { c, engine } = setup();
    await c.start();
    await c.toggleElement("tavern-rain");
    c.setElementLevel("tavern-rain", 0.1);
    const edited = structuredClone(c.scenes);
    edited[0].soundscapes[0].elements[0].level = 0.9;
    c.setScenes(edited);
    expect(c.elementLevel(rain(c))).toBe(0.9);
    expect(c.elementOn(rain(c))).toBe(false);
    expect(engine.scapeCalls).toEqual(["set", "sync"]);
    expect(engine.scape!.parts()[0]).toMatchObject({ on: false, level: 0.9 });
    c.resetParts();
    expect(c.elementOn(rain(c))).toBe(true);
    expect(c.partsChanged).toBe(false);
  });

  it("are asked for when the background starts, not when the change began", async () => {
    const { c, engine } = setup();
    await c.start();
    const parts = engine.scape!.parts;
    await c.toggleElement("tavern-hum");
    expect(parts().map((p) => p.on)).toEqual([true, true]);
  });
});

describe("interruptions and messages", () => {
  it("the pause notice goes away when the sound comes back by itself", async () => {
    const { c, engine } = setup();
    await c.start();
    engine.emit({ type: "interrupted" });
    expect(c.t.interrupted).toBe(true);
    engine.emit({ type: "recovered" });
    expect(c.t.interrupted).toBe(false);
  });

  it("an error stays at least 8 s and does not make way for ordinary messages", async () => {
    const { c } = setup();
    c.toast("New take failed: no credits", "error");
    c.toast("Skipped");
    expect(c.t.error!.text).toContain("New take failed");
    expect(c.t.error!.until - Date.now()).toBeGreaterThanOrEqual(8000);
    expect(toastMs("Skipped")).toBe(1800);
    expect(toastMs("x".repeat(90))).toBeGreaterThan(4000);
    c.dismissError();
    expect(c.t.error).toBeNull();
  });
});

describe("the screen and the sound say the same", () => {
  const two = () => { const s = scene("tavern"); s.soundscapes.push({ id: "second", name: "second", elements: [{ id: "second-hum", label: "Hum", type: "continuous", assets: ["h"], default_on: true, level: 0.6 }] }); return s; };

  it("a background removed elsewhere stops, and the scene's other one takes its place", async () => {
    const { c, engine } = setup({ scenes: [two()] });
    await c.start();
    await c.switchSoundscape("tavern", "second");
    expect(engine.scape?.id).toBe("second");
    c.setScenes([scene("tavern")]);
    await wait(1);
    expect([engine.scape?.id, c.soundscape()?.id]).toEqual(["tavern-bg", "tavern-bg"]);
    c.setScenes([scene("tavern", { soundscapes: [] })]);
    await wait(1);
    expect(engine.scape).toBeNull();
  });

  it("the scene in play removed: another takes over with its music too, and with none left the music ends", async () => {
    const other = scene("cave", { slots: [{ state: "normal", pins: ["r"], mode: "sequence" }] });
    const { c, engine } = setup({ scenes: [scene("tavern"), other] });
    await c.start();
    await c.setState("fight");
    c.setScenes([other]);
    await wait(1);
    expect([c.s.sceneId, c.s.state, engine.playing?.assetId, engine.scape?.id]).toEqual(["cave", "normal", "r", "cave-bg"]);
    c.setScenes([]);
    await wait(1);
    expect([engine.playing, engine.scape, c.t.nowPlaying]).toEqual([null, null, null]);
  });

  it("the scene in play removed after a hard stop: nothing sounds until Resume", async () => {
    const { c, engine } = setup();
    await c.start();
    c.stopNow();
    c.setScenes([scene("cave")]);
    await wait(1);
    expect([engine.playing, engine.scape]).toEqual([null, null]);
  });

  it("Silence pressed while Resume wakes the device is still the hard stop: the next Resume plays", async () => {
    const { c, engine } = setup();
    await c.start();
    c.stopNow();
    engine.recoverMs = 1000;
    const resumed = c.resumeFromSilence();
    await wait(0.3);
    c.silence();
    await wait(1);
    await resumed;
    expect(c.t.silenced).toBe(2);
    expect(engine.playing).toBeNull();
    void c.resumeFromSilence();
    await wait(2);
    expect(c.t.silenced).toBe(0);
    expect(engine.playing).not.toBeNull();
    expect(engine.scape).not.toBeNull();
  });
});
