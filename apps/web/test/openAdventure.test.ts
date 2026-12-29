// "Open in Play": the plan's scenes come into this browser, and what the GM made of them stays.
import type { AdventureView, Scene } from "@moodforge/domain";
import { beforeEach, describe, expect, it } from "vitest";
import { adventure, fill, libraryFile, line, place, serve } from "./adventure";
import { browser, FakeServer, scene, tab, type Tab } from "./browser";

let server: FakeServer, t: Tab, o: typeof import("../src/store/openAdventure");
beforeEach(async () => {
  server = new FakeServer(); server.install();
  server.name = "Adventure adv";
  t = await tab(browser());
  o = await import("../src/store/openAdventure");
});

const open = async (a: AdventureView, over: Partial<Parameters<typeof o.openAdventure>[1]> = {}) =>
  o.openAdventure(t.lib, { adv: structuredClone(a), current: (await t.setupStore.get())?.adventure_id, leave: async () => true, syncNow: () => t.sync.now(), busy: () => undefined, update: () => undefined, ...over });
const scenes = async () => (await t.setupStore.get())!.scenes;
const pins = (sc: Scene) => sc.slots.find((s) => s.state === "normal")!.pins.map((id) => t.lib.get(id)!.title);
const away = () => server.rules.unshift({ match: /./, answer: () => { throw new TypeError("no network"); } });
const back = () => void server.rules.shift();

/** Two places with one track each, the files stored in this browser. */
async function planned() {
  const a = adventure("adv", [place("Mill", [line("m")]), place("Cellar", [line("c")])]);
  const calls = serve(server, a);
  for (const [n, id] of [[1, "m"], [2, "c"]] as const) {
    const f = await libraryFile(server, n);
    fill(a, id, f);
    await t.server.download(t.lib, f);
  }
  return { a, ...calls };
}

describe("opening an adventure", () => {
  it("gives every place a scene with its files and puts them on the server", async () => {
    const { a } = await planned();
    expect(await open(a)).toEqual(new Set(["Mill", "Cellar"]));
    expect(await t.setupStore.get()).toMatchObject({ name: "Adventure adv", adventure_id: "adv" });
    expect((await scenes()).map(pins)).toEqual([["Song 1"], ["Song 2"]]);
  });

  it("again keeps scenes edited by hand and adds only what is new in the plan", async () => {
    const { a } = await planned();
    await open(a);
    await t.setupStore.update((s) => {
      s.scenes[0].name = "Burning mill";
      s.scenes[0].slots[0].pins = []; // taken out: does not come back
      s.scenes[1].pads[0].label = "my own";
    });
    const f = await libraryFile(server, 3);
    fill(a, "m", f);
    await t.server.download(t.lib, f);
    await open(a);
    const [mill, cellar] = await scenes();
    expect([mill.name, pins(mill), pins(cellar), cellar.pads[0].label]).toEqual(["Burning mill", ["Song 3"], ["Song 2"], "my own"]);
  });

  it("takes along what another device made of the scenes", async () => {
    const { a } = await planned();
    server.doc = { version: 4, scenes: [scene("Mill", { name: "Renamed elsewhere" })] };
    await open(a);
    expect((await scenes()).map((s) => s.name)).toEqual(["Renamed elsewhere", "Cellar"]);
  });

  it("does not bring a place back that was taken out of the plan meanwhile", async () => {
    const { a } = await planned();
    const shown = structuredClone(a); // the screen still has the plan from before
    a.plan!.places[1].removed = true;
    let seen: AdventureView | undefined;
    expect(await open(shown, { update: (x) => { seen = x; } })).toEqual(new Set(["Mill"]));
    expect(seen?.plan!.places[1].removed).toBe(true);
  });

  it("hands music added by hand to the plan", async () => {
    const { a, music } = await planned();
    await open(a);
    const f = await libraryFile(server, 9);
    const own = await t.server.download(t.lib, f);
    await t.setupStore.update((s) => { s.scenes[1].slots[0].pins.push(own.id); });
    await open(a);
    expect(music).toEqual([{ place: "Cellar", music: { state: "normal", adopt: [f.sha256] } }]);
    expect(pins((await scenes())[1])).toEqual(["Song 2", "Song 9"]);
  });
});

describe("while the server cannot be reached", () => {
  it("opens a first time with the plan on screen", async () => {
    const { a } = await planned();
    away();
    expect(await open(a)).toEqual(new Set(["Mill", "Cellar"]));
    expect((await scenes()).map(pins)).toEqual([["Song 1"], ["Song 2"]]);
  });

  it("adds no scene to those here: it may be one that was removed a moment ago", async () => {
    const { a } = await planned();
    await open(a);
    await t.setupStore.update((s) => { s.scenes = s.scenes.filter((x) => x.id === "Mill"); s.scenes[0].name = "Mine"; });
    away();
    expect(await open(a)).toEqual(new Set(["Mill"]));
    expect((await scenes()).map((s) => s.name)).toEqual(["Mine"]);
    back();
  });

  it("still adds new files to the scenes that are here", async () => {
    const { a } = await planned();
    await open(a);
    const f = await libraryFile(server, 3);
    fill(a, "m", f);
    await t.server.download(t.lib, f);
    away();
    await open(a);
    expect(pins((await scenes())[0])).toEqual(["Song 1", "Song 3"]);
  });
});

describe("the scenes of another adventure", () => {
  const other = () => t.setupStore.replace({ id: "current", name: "Other", scenes: [scene("A")], adventure_id: "other", by_hand: true, name_unsent: true });

  it("stay, untouched, when the GM keeps them", async () => {
    const { a } = await planned();
    await other();
    const n = server.log.length;
    expect(await open(a, { leave: async () => false })).toBeNull();
    expect(await t.setupStore.get()).toMatchObject({ name: "Other", adventure_id: "other", scenes: [{ id: "A" }] });
    expect(server.log.length).toBe(n);
  });

  it("are asked about first and leave nothing behind", async () => {
    const { a } = await planned();
    await other();
    let there: string | undefined;
    await open(a, { leave: async () => { there = (await t.setupStore.get())!.adventure_id; return true; } });
    expect(there).toBe("other");
    const s = (await t.setupStore.get())!;
    expect([s.adventure_id, s.by_hand, s.name_unsent, s.scenes.map((x) => x.id)]).toEqual(["adv", undefined, undefined, ["Mill", "Cellar"]]);
  });

  it("are not asked about when it is this adventure's scenes that are open", async () => {
    const { a } = await planned();
    await open(a);
    await open(a, { leave: () => { throw new Error("asked"); } });
  });
});

describe("where to start", () => {
  const [mill, cellar, attic] = ["Mill", "Cellar", "Attic"].map((id) => place(id, []));
  const all = [mill, cellar, attic], opened = new Set(["Mill", "Cellar", "Attic"]);
  const ready = (...ids: string[]) => (p: { id: string }) => ids.includes(p.id);

  it("is the place on screen when it is ready, else the first that is", () => {
    expect(o.startPlace(all, attic, opened, ready("Cellar", "Attic"))).toBe(attic);
    expect(o.startPlace(all, mill, opened, ready("Cellar", "Attic"))).toBe(cellar);
    expect(o.startPlace(all, null, opened, ready("Attic"))).toBe(attic);
    expect(o.startPlace(all, mill, opened, ready())).toBeUndefined();
  });

  it("is never a place without a scene", () => {
    expect(o.startPlace(all, attic, new Set(["Cellar"]), ready("Mill", "Cellar", "Attic"))).toBe(cellar);
  });
});
