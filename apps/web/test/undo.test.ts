import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { Scene } from "@moodforge/domain";
import { setupStore } from "../src/store/setupStore";
import { inScene, putPad, putPart, putScene, putTake, putTrack } from "../src/ui/undo";

const el = (id: string, assets: string[] = []) => ({ id, label: id, type: "continuous" as const, assets, default_on: true, level: 0.7 });
const scene = (id: string): Scene => ({
  id, name: id, summary: "", default_mood: "Mystery",
  slots: (["normal", "fight", "success"] as const).map((state) => ({ state, pins: ["a", "c"], mode: "sequence" as const, opener: null })),
  soundscapes: [{ id: "bed", name: "Bed", elements: [el("fire"), el("wind", ["t1", "t3"])] }],
  pads: Array.from({ length: 8 }, (_, i) => ({ key: i + 1, label: "", asset_id: null })),
} as Scene);
const stored = async () => (await setupStore.get())!;

beforeEach(() => setupStore.replace({ id: "current", name: "x", scenes: [scene("one"), scene("three")] }));

describe("Undo puts back", () => {
  it("a scene at its place, once, whatever else was changed since", async () => {
    await setupStore.update((all) => { all.scenes[0].name = "changed meanwhile"; });
    for (let i = 0; i < 2; i++) await setupStore.update((all) => putScene(all, scene("two"), 1));
    expect((await stored()).scenes.map((s) => s.name)).toEqual(["changed meanwhile", "two", "three"]);
  });

  it("a track, a part and a take where they were", async () => {
    await inScene("one", (s) => { putTrack(s, "normal", "b", 1); putPart(s, "bed", el("rain"), 1); putTake(s, "bed", "wind", "t2", 1); putTrack(s, "fight", "o", "opener"); });
    const s = (await stored()).scenes[0];
    expect(s.slots[0].pins).toEqual(["a", "b", "c"]);
    expect(s.slots[1].opener).toBe("o");
    expect(s.soundscapes[0].elements.map((e) => e.id)).toEqual(["fire", "rain", "wind"]);
    expect(s.soundscapes[0].elements[2].assets).toEqual(["t1", "t2", "t3"]);
  });

  it("a sound on its key, or on a free one when the key was given away", async () => {
    const door = { key: 2, label: "Door", asset_id: "door" };
    await inScene("one", (s) => putPad(s, door));
    await inScene("three", (s) => { s.pads[1] = { key: 2, label: "Bell", asset_id: "bell" }; putPad(s, door); });
    const [a, b] = (await stored()).scenes.filter((s) => s.id !== "two").map((s) => s.pads.map((p) => p.label).join());
    expect([a, b]).toEqual([",Door,,,,,,", "Door,Bell,,,,,,"]);
  });

  it("nothing, and says so, when other scenes are open or the background is gone", async () => {
    await expect(inScene("gone", () => undefined)).rejects.toThrow("not open");
    await expect(inScene("one", (s) => putPart(s, "other", el("rain"), 0))).rejects.toThrow("not open");
  });
});
