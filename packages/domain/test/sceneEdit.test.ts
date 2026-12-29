import { describe, expect, it } from "vitest";
import { addToScene, copyScene, emptyPads, emptyScene, newPart, placeSound, SPOT_INTERVAL, takeFromScene } from "../src";

const sound = (id: string) => ({ label: id, asset_id: id });
const ids = (pads: { asset_id: string | null }[]) => pads.map((p) => p.asset_id);

describe("placing a sound", () => {
  it("takes the first free key, then the end of the list, or the position asked for", () => {
    let r = placeSound(emptyPads(), sound("a"));
    expect(r.pos).toBe(1);
    r = placeSound(r.pads, sound("c"), 3);
    r = placeSound(r.pads, sound("b"));
    expect([r.pos, ...ids(r.pads).slice(0, 4)]).toEqual([2, "a", "b", "c", null]);
    for (const x of "defgh") r = placeSound(r.pads, sound(x));
    r = placeSound(r.pads, sound("ninth"));
    expect([r.pos, r.pads[8]]).toEqual([9, { key: 9, label: "ninth", asset_id: "ninth" }]);
    expect(ids(placeSound(r.pads, sound("new"), 1).pads)[0]).toBe("new");
  });
  it("reads the list by its keys and leaves the given one alone", () => {
    const given = [{ key: 2, label: "b", asset_id: "b" }, { key: 1, label: "a", asset_id: "a" }];
    expect(ids(placeSound(given, sound("c")).pads).slice(0, 3)).toEqual(["a", "b", "c"]);
    expect(given.map((p) => p.key)).toEqual([2, 1]);
  });
});

describe("a file and a scene", () => {
  it("goes in once, wherever it is put", () => {
    const sc = emptyScene("Cave"), bed = sc.soundscapes[0].id;
    for (let i = 0; i < 2; i++) {
      addToScene(sc, { id: "m", title: "Song", kind: "music" }, { state: "fight" });
      addToScene(sc, { id: "drip", title: "Drip", kind: "ambience_spot" }, { bed });
      addToScene(sc, { id: "wind", title: "Wind", kind: "ambience_bed" }, { bed });
      addToScene(sc, { id: "door", title: "Door", kind: "fx" }, { pads: true });
    }
    expect(sc.slots.find((s) => s.state === "fight")!.pins).toEqual(["m"]);
    expect(sc.soundscapes[0].elements).toMatchObject([{ type: "occasional", interval_s: SPOT_INTERVAL, assets: ["drip"] }, { type: "continuous", assets: ["wind"] }]);
    expect(ids(sc.pads).filter(Boolean)).toEqual(["door"]);
  });

  it("comes out everywhere; parts still waiting for a file stay", () => {
    const sc = emptyScene("Tavern");
    sc.slots[0] = { ...sc.slots[0], pins: ["x", "m"], aside: ["x"], opener: "x" };
    sc.soundscapes[0].elements = [newPart("Crowd", "continuous"), newPart("Mugs", "occasional", ["x"]), newPart("Fire", "continuous", ["x", "f"])];
    sc.pads = placeSound(sc.pads, sound("x")).pads;
    takeFromScene(sc, "x");
    expect(sc.slots[0]).toMatchObject({ pins: ["m"], aside: [], opener: null });
    expect(sc.soundscapes[0].elements.map((e) => [e.label, e.assets])).toEqual([["Crowd", []], ["Fire", ["f"]]]);
    expect(ids(sc.pads).every((x) => x === null)).toBe(true);
  });

  it("is shared by a copied scene, which otherwise stands on its own", () => {
    const a = emptyScene("A");
    a.soundscapes[0].elements = [newPart("Fire", "continuous", ["f"])];
    const b = copyScene(a);
    expect(b.soundscapes[0].elements[0].assets).toEqual(["f"]);
    expect(new Set([a.id, b.id, a.soundscapes[0].id, b.soundscapes[0].id, a.soundscapes[0].elements[0].id, b.soundscapes[0].elements[0].id]).size).toBe(6);
  });
});
