import { describe, expect, it } from "vitest";
import { mergeBuiltScenes, mergeIds, mergePads, mergeScenes, mapSceneAssets, sceneAssets, type FxPad, type Scene } from "../src";

const pads = (...assets: (string | null)[]): FxPad[] => assets.map((a, i) => ({ key: i + 1, label: a ?? "", asset_id: a }));
const eight = (...assets: (string | null)[]) => pads(...assets, ...Array<null>(8 - assets.length).fill(null));
const scene = (over: Partial<Scene> = {}): Scene => ({
  id: "camp", name: "Camp", summary: "", default_mood: "Calm",
  slots: [{ state: "normal", pins: ["m1", "m2"], mode: "shuffle", opener: null }, { state: "fight", pins: [], mode: "shuffle", opener: null }, { state: "success", pins: [], mode: "shuffle", opener: null }],
  soundscapes: [{ id: "bg", name: "Camp", elements: [{ id: "fire", label: "Fire", type: "continuous", assets: ["f1"], default_on: true, level: 0.8 }] }],
  pads: eight("door", "coins"),
  ...over,
});
const assetsOn = (sc: Scene) => sc.pads.map((p) => p.asset_id);

describe("mergeIds", () => {
  it("takes the side that changed, and both sides' additions and removals when both did", () => {
    expect(mergeIds(["a", "b"], ["a", "b"], ["b", "a", "c"])).toEqual(["b", "a", "c"]);
    expect(mergeIds(["a", "b"], ["a"], ["a", "b"])).toEqual(["a"]);
    expect(mergeIds(["a", "b", "c"], ["a", "c", "x"], ["b", "c", "y"])).toEqual(["c", "y", "x"]); // b removed here, a removed there
    expect(mergeIds(undefined, ["a", "x"], ["a", "y"])).toEqual(["a", "y", "x"]); // first meeting: nothing is dropped
  });
});

describe("two devices meet for the first time", () => {
  it("keeps what each of them added to the same scene", () => {
    // Phone: two sounds on keys and a new part. Laptop: a third track, another sound on key 3, a renamed scene.
    const phone = scene({
      pads: eight("door", "coins", "fox", "wolf"),
      soundscapes: [{ id: "bg", name: "Camp", elements: [
        { id: "fire", label: "Fire", type: "continuous", assets: ["f1"], default_on: true, level: 0.8 },
        { id: "p-owl", label: "Owl", type: "occasional", assets: ["o1", "o2"], default_on: true, level: 0.6 },
      ] }],
    });
    const laptop = scene({
      name: "Camp of the Lossoth",
      slots: [{ state: "normal", pins: ["m2", "m1", "own"], mode: "sequence", opener: null }, ...scene().slots.slice(1)],
      pads: eight("door", "coins", "snort"),
    });
    const onLaptop = mergeScenes(null, [laptop], [phone])[0];
    expect(onLaptop.name).toBe("Camp of the Lossoth");
    expect(onLaptop.slots[0]).toMatchObject({ pins: ["m1", "m2", "own"], mode: "sequence" });
    expect(onLaptop.soundscapes[0].elements.map((e) => e.id)).toEqual(["fire", "p-owl"]);
    // Key 3 was filled on both: this device's sound stays on the key, the other's goes to the end.
    expect(assetsOn(onLaptop)).toEqual(["door", "coins", "snort", "wolf", null, null, null, null, "fox"]);
    expect(sceneAssets(onLaptop).sort()).toEqual([...new Set([...sceneAssets(phone), ...sceneAssets(laptop)])].sort());
  });

  it("keeps scenes only one device has", () => {
    const a = scene(), b = scene({ id: "pass", name: "Pass" });
    expect(mergeScenes(null, [a], [b]).map((s) => s.id)).toEqual(["pass", "camp"]);
  });
});

describe("devices that have synced before", () => {
  const base = [scene(), scene({ id: "pass", name: "Pass" })];

  it("applies changes to different parts of a scene from both sides", () => {
    const mine = structuredClone(base), theirs = structuredClone(base);
    mine[0].pads = eight("door"); // coins removed here
    mine[0].soundscapes[0].elements[0].level = 0.5;
    theirs[0].slots[0].pins = ["m1", "m2", "m3"];
    theirs[0].soundscapes[0].elements.push({ id: "wind", label: "Wind", type: "continuous", assets: ["w1"], default_on: true, level: 0.7 });
    const [camp] = mergeScenes(base, mine, theirs);
    expect(assetsOn(camp).filter(Boolean)).toEqual(["door"]);
    expect(camp.slots[0].pins).toEqual(["m1", "m2", "m3"]);
    expect(camp.soundscapes[0].elements).toMatchObject([{ id: "fire", level: 0.5 }, { id: "wind" }]);
  });

  it("lets a deletion stand unless the other side changed the thing", () => {
    const mine = structuredClone(base), theirs = structuredClone(base);
    mine.splice(1, 1); // "pass" deleted here, untouched there
    expect(mergeScenes(base, mine, theirs).map((s) => s.id)).toEqual(["camp"]);
    theirs[1].name = "The high pass"; // changed there after all: it stays
    expect(mergeScenes(base, mine, theirs).map((s) => s.name)).toEqual(["Camp", "The high pass"]);
    const gone = structuredClone(base);
    gone[0].soundscapes[0].elements = []; // part deleted there, untouched here
    expect(mergeScenes(base, structuredClone(base), gone)[0].soundscapes[0].elements).toEqual([]);
  });

  it("prefers this device for a single value both changed, and keeps both sides' list changes", () => {
    const mine = structuredClone(base), theirs = structuredClone(base);
    mine[0].default_mood = "Tense"; theirs[0].default_mood = "Horror";
    mine[0].slots[0] = { state: "normal", pins: ["m2", "x"], mode: "sequence", opener: null };
    theirs[0].slots[0] = { state: "normal", pins: ["m1", "m2", "y"], mode: "shuffle", opener: null };
    const [camp] = mergeScenes(base, mine, theirs);
    expect(camp.default_mood).toBe("Tense");
    expect(camp.slots[0]).toMatchObject({ pins: ["m2", "y", "x"], mode: "sequence" });
  });

  it("lets a deletion stand when the base is an earlier merge result (fields in another order)", () => {
    // The base this device stores is what a merge returned; merges write the fields of a part in
    // their own order. A part or scene the other device then deletes must stay deleted here.
    const local = structuredClone(base);
    const agreed = mergeScenes(null, local, structuredClone(base));
    const theirs = structuredClone(base);
    theirs[0].soundscapes[0].elements = [];
    theirs.splice(1, 1);
    const merged = mergeScenes(agreed, local, theirs);
    expect(merged.map((s) => s.id)).toEqual(["camp"]);
    expect(merged[0].soundscapes[0].elements).toEqual([]);
    // The same the other way round: deleted here, untouched there.
    const mine = structuredClone(base);
    mine[0].soundscapes[0].elements = [];
    expect(mergeScenes(agreed, mine, structuredClone(base))[0].soundscapes[0].elements).toEqual([]);
  });

  it("is settled after one round: merging the result again changes nothing", () => {
    const mine = structuredClone(base), theirs = structuredClone(base);
    mine[0].pads = eight("door", "coins", "fox"); theirs[0].pads = eight("door", "coins", "snort");
    const merged = mergeScenes(base, mine, theirs);
    expect(mergeScenes(merged, merged, merged)).toEqual(merged);
    expect(mergeScenes(base, merged, theirs)).toEqual(merged);
  });
});

describe("a scene one device removed", () => {
  it("stays removed when the other side only noted files of the plan", () => {
    const base = [scene({ plan_seen: ["m1"] }), scene({ id: "pass", name: "Pass", plan_seen: ["m1"] })];
    const without = [structuredClone(base[0])], noted = structuredClone(base);
    noted[1].plan_seen = ["m1", "m9"];
    expect(mergeScenes(base, without, noted).map((s) => s.id)).toEqual(["camp"]);
    expect(mergeScenes(base, noted, without).map((s) => s.id)).toEqual(["camp"]);
    noted[1].slots[0].pins.push("m9"); // something was really added: the scene stays
    expect(mergeScenes(base, without, noted).map((s) => s.id)).toContain("pass");
  });
});

/** mulberry32: the same "random" cases every run. */
function seeded(a: number) {
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}

describe("random edits on two devices", () => {
  it("merge alike in both directions, lose nothing, double nothing and settle", () => {
    const rng = seeded(7);
    const int = (n: number) => Math.floor(rng() * n);
    let fresh = 0;
    const uniq = (l: string[]) => [...new Set(l)];
    const make = (id: string): Scene => scene({
      id, name: id,
      slots: (["normal", "fight", "success"] as const).map((state) => ({ state, pins: uniq(Array.from({ length: int(5) }, () => `m${int(9)}`)), mode: "shuffle" as const, opener: null })),
      soundscapes: [{ id: "bg", name: "bg", elements: Array.from({ length: int(4) }, (_, i) => ({ id: `e${i}`, label: `e${i}`, type: "continuous" as const, assets: [`f${i}`], default_on: true, level: 0.8 })) }],
      pads: pads(...uniq(Array.from({ length: 8 + int(5) }, () => `p${int(30)}`))),
    });
    const change = (list: Scene[]) => {
      for (let k = int(5); k > 0; k--) {
        const s = list[int(list.length)];
        if (!s) { list.push(make(`s${++fresh}`)); continue; }
        const slot = s.slots[int(3)], part = s.soundscapes[0].elements;
        const op = int(10);
        if (op === 0) list.splice(list.indexOf(s), 1);
        else if (op === 1) list.push(make(`s${++fresh}`));
        else if (op === 2) slot.pins.push(`n${++fresh}`);
        else if (op === 3) slot.pins.splice(int(slot.pins.length), 1);
        else if (op === 4) part.push({ id: `x${++fresh}`, label: "new", type: "occasional", assets: [`o${fresh}`], default_on: true, level: 0.5 });
        else if (op === 5) part.splice(int(part.length), 1);
        else if (op === 6) s.pads.push({ key: s.pads.length + 1, label: "new", asset_id: `q${++fresh}` });
        else if (op === 7) { const p = s.pads[int(s.pads.length)]; if (p) { p.asset_id = null; p.label = ""; } }
        else if (op === 8) { const p = s.pads[int(s.pads.length)]; if (p?.asset_id) p.label = `renamed ${++fresh}`; }
        else s.plan_seen = [...(s.plan_seen ?? []), `m${++fresh}`];
      }
    };
    const content = (l: Scene[]) => Object.fromEntries(l.map((s) => [s.id, [
      ...s.slots.flatMap((x) => x.pins.map((p) => `${x.state}:${p}`)), ...s.soundscapes[0].elements.map((e) => e.id), ...assetsOn(s).filter((x): x is string => !!x),
    ].sort()]).sort(([a], [b]) => (a < b ? -1 : 1)));
    for (let run = 0; run < 1500; run++) {
      const base = [make("a"), make("b")];
      const mine = structuredClone(base), theirs = structuredClone(base);
      change(mine); change(theirs);
      const here = mergeScenes(base, mine, theirs), there = mergeScenes(base, theirs, mine);
      expect(content(here)).toEqual(content(there));
      expect(mergeScenes(here, here, here)).toEqual(here);
      expect(content(mergeScenes(base, here, theirs))).toEqual(content(here)); // the other side asks again
      const all = (l: string[]) => expect(new Set(l).size).toBe(l.length);
      all(here.map((s) => s.id));
      for (const s of here) {
        all(assetsOn(s).filter((x): x is string => !!x));
        for (const x of s.slots) all(x.pins);
        const [b, m, t] = [base, mine, theirs].map((l) => l.find((x) => x.id === s.id));
        const has = (x: Scene | undefined, id: string) => !!x && sceneAssets(x).includes(id);
        for (const id of new Set([m, t].flatMap((x) => (x ? sceneAssets(x) : []))))
          if ((has(m, id) && has(t, id)) || (!has(b, id) && (has(m, id) || has(t, id)))) expect(sceneAssets(s)).toContain(id);
        // A name only one side changed is taken from that side, on a key or after the keys.
        const label = (x: Scene | undefined, id: string) => x?.pads.find((p) => p.asset_id === id)?.label;
        for (const p of s.pads) {
          if (!p.asset_id || !b || !m || !t || !has(b, p.asset_id) || label(m, p.asset_id) === undefined || label(t, p.asset_id) === undefined) continue;
          const was = label(b, p.asset_id), a = label(m, p.asset_id), c = label(t, p.asset_id);
          expect(p.label).toBe(a === was ? c : a);
        }
      }
    }
  });
});

describe("mergePads", () => {
  it("takes the changed side per key and never drops a sound", () => {
    const base = eight("a", "b", "c");
    expect(mergePads(base, eight("a", "b", "c"), eight("a", "x", "c")).map((p) => p.asset_id).slice(0, 3)).toEqual(["a", "x", "c"]);
    const out = mergePads(base, eight("a", null, "c", "m"), eight("a", "b", "c", "t"));
    expect(out.map((p) => p.asset_id)).toEqual(["a", null, "c", "m", null, null, null, null, "t"]);
    expect(out.map((p) => p.key)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe("what is new in the plan goes into existing scenes", () => {
  it("adds new places, new takes and new sounds, and leaves the GM's changes alone", () => {
    const mine = scene({ name: "My camp", pads: eight("coins", "door"), plan_seen: ["m1", "m2", "f1", "door", "coins", "old"] });
    const built = [
      scene({
        slots: [{ state: "normal", pins: ["m1", "m2", "m3"], mode: "shuffle", opener: null }, { state: "fight", pins: ["fi1"], mode: "shuffle", opener: "op" }, scene().slots[2]],
        soundscapes: [{ id: "bg", name: "Camp", elements: [
          { id: "fire", label: "Fire", type: "continuous", assets: ["f1", "f2"], default_on: true, level: 0.8 },
          { id: "wind", label: "Wind", type: "continuous", assets: ["w1"], default_on: true, level: 0.7 },
        ] }],
        pads: eight("door", "coins", "old", "bell"),
      }),
      scene({ id: "pass", name: "Pass" }),
    ];
    const [camp, pass] = mergeBuiltScenes([mine], built);
    expect(camp.name).toBe("My camp");
    expect(camp.slots[0].pins).toEqual(["m1", "m2", "m3"]);
    expect(camp.slots[1]).toMatchObject({ pins: ["fi1"], opener: "op" });
    expect(camp.soundscapes[0].elements.map((e) => [e.id, e.assets])).toEqual([["fire", ["f1", "f2"]], ["wind", ["w1"]]]);
    // The GM's order stays; "old" was taken out by hand before and stays out; "bell" is new.
    expect(assetsOn(camp).slice(0, 4)).toEqual(["coins", "door", "bell", null]);
    expect(pass).toMatchObject({ id: "pass", plan_seen: sceneAssets(built[1]) });
    // Building again adds nothing more.
    expect(mergeBuiltScenes([camp, pass], built)).toEqual([camp, pass]);
  });
});

describe("mapSceneAssets", () => {
  it("renames file references and takes out those that cannot be resolved", () => {
    const [sc] = mapSceneAssets([scene({ plan_seen: ["m1", "gone"] })], (id) => (id === "m2" || id === "f1" || id === "coins" || id === "gone" ? null : `S-${id}`));
    expect(sc.slots[0].pins).toEqual(["S-m1"]);
    expect(sc.soundscapes[0].elements).toEqual([]); // its only file is gone
    expect(assetsOn(sc).slice(0, 2)).toEqual(["S-door", null]);
    expect(sc.plan_seen).toEqual(["S-m1"]);
  });
});
