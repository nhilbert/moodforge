// Getting the sounds of an adventure ready: what is counted, what is ordered, and following it.
import type { AdventureView, PlanItem } from "@moodforge/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adventure, fill, libraryFile, line, place, progress, serve } from "./adventure";
import { browser, FakeServer, tab, type Tab } from "./browser";

let server: FakeServer, t: Tab, p: typeof import("../src/store/prepare");
beforeEach(async () => {
  server = new FakeServer(); server.install();
  t = await tab(browser());
  p = await import("../src/store/prepare");
  // Waiting between two questions takes no time here.
  const real = globalThis.setTimeout;
  vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => real(f, ms / 100));
});
afterEach(() => { vi.unstubAllGlobals(); });

const ids = (items: PlanItem[]) => items.map((i) => i.id);
const now = (a: AdventureView | null) => p.readiness(a, p.storedHere(t.lib));

/** One line in each state: here, on the server only, from the library, to generate, on demand, in the making, failed, stopped. */
async function mixed() {
  const a = adventure("adv", [
    place("Mill", [line("here"), line("there"), line("lib", { status: "library" }), line("gen"), line("later", { status: "on_demand" }), line("gone", { removed: true })]),
    place("Cellar", [line("run"), line("queued"), line("failed"), line("stopped")]),
    place("Out", [line("out")], { removed: true }),
  ], [line("fight", { state: "fight" }), line("success", { state: "success", status: "on_demand" })]);
  const [one, two, three] = await Promise.all([1, 2, 3].map((n) => libraryFile(server, n)));
  const { ordered } = serve(server, a);
  fill(a, "here", one); fill(a, "there", one, two); fill(a, "lib", three);
  progress(a, "run", "generating"); progress(a, "queued", "queued");
  progress(a, "failed", "failed", { error: "no luck" }); progress(a, "stopped", "failed", { cancelled: true });
  await t.server.download(t.lib, one);
  return { a, three, ordered };
}

describe("the counts", () => {
  it("tell what is here, missing, in the making and only on the server", async () => {
    const { a } = await mixed();
    const r = now(a);
    // "there" has two files and only one of them is here: it still has to be stored.
    expect(r.tally(r.scopeItems(null))).toEqual({ total: 9, local: 1, missing: 4, running: 2, credits: 600, toStore: 2 });
    expect(r.tally(r.scopeItems(a.plan!.places[1]))).toEqual({ total: 5, local: 0, missing: 3, running: 2, credits: 500, toStore: 0 });
  });

  it("name the state of each line; takes the GM stopped are not failures", async () => {
    const { a } = await mixed();
    const r = now(a);
    const all = a.plan!.places.slice(0, 2).flatMap((x) => x.items);
    expect(Object.fromEntries(all.filter((i) => !i.removed).map((i) => [i.id, r.lineState(i)]))).toEqual({
      here: "rdy", there: "rdy", lib: "lib", gen: "gen", later: "dem", run: "run", queued: "run", failed: "fail", stopped: "gen",
    });
    expect(all.filter(r.isLocal).map((i) => i.id)).toEqual(["here"]);
  });

  it("of a place take the adventure's music along where the place has none of its own", () => {
    const fight = line("fight", { state: "fight" }), success = line("success", { state: "success" });
    const own = place("Mill", [line("m"), line("own", { state: "fight" })]), none = place("Cellar", [line("c"), line("opt", { state: "fight", status: "on_demand" })]);
    const r = now(adventure("adv", [own, none], [fight, success, line("old", { state: "success", removed: true })]));
    expect(ids(r.scopeItems(own))).toEqual(["m", "own", "success"]);
    expect(ids(r.scopeItems(none))).toEqual(["c", "fight", "success"]);
    expect(ids(r.scopeItems(null))).toEqual(["m", "own", "c", "fight", "success"]);
  });

  it("do not count a file this browser only lists, until it is fetched", async () => {
    const { a, three } = await mixed();
    const lib = a.plan!.places[0].items[2];
    const listed = await t.lib.placeholder(three);
    expect(now(a).isLocal(lib)).toBe(false);
    await t.lib.blob(listed.id);
    expect(now(a).isLocal(lib)).toBe(true);
  });

  it("are empty without a plan, and a place that needs nothing is not ready", () => {
    expect(now(null).scopeItems(null)).toEqual([]);
    const empty = place("Empty", []);
    expect(now(adventure("adv", [empty])).isReady(empty)).toBe(false);
  });
});

/** The screen: what it was told, and which adventure it shows. */
const screen = (id: string) => {
  const s = { shown: id, busy: [] as string[], seen: [] as AdventureView[] };
  return { s, on: { busy: (x: string) => void s.busy.push(x), onScreen: (x: string) => x === s.shown, update: (a: AdventureView) => void s.seen.push(a) } };
};

describe("generating", () => {
  it("orders only the lines without a file, of the place that was chosen", async () => {
    const { a, ordered } = await mixed();
    const r = now(a);
    await p.orderMissing(a, r.scopeItems(a.plan!.places[0]));
    await p.orderMissing(a, r.scopeItems(null));
    expect(ordered).toEqual([["gen", "fight"], ["gen", "run", "queued", "failed", "stopped", "fight"]]);
  });

  it("waits for the takes, then stores the files that are not here yet", async () => {
    const a = adventure("adv", [place("Mill", [line("one"), line("two")])]);
    serve(server, a);
    const [f1, f2] = [await libraryFile(server, 1), await libraryFile(server, 2)];
    fill(a, "one", f1);
    await t.server.download(t.lib, f1);
    progress(a, "two", "generating", { total: 2 });
    const { s, on } = screen("adv");
    const { busy } = on;
    let asked = 0;
    // The take is ready the second time the screen has said that it waits.
    on.busy = (x) => { busy(x); if (/^Generating/.test(x) && ++asked === 2) { fill(a, "two", f2); progress(a, "two", "ready", { done: 2, total: 2 }); } };
    const before = server.count(/\/files\//);
    expect(await p.followAndStore(t.lib, a, a.plan!.places[0].items, p.storedHere(t.lib), on)).toEqual({ failed: [], why: undefined });
    expect(s.busy).toEqual(["Generating · 0 of 1 items done (0 of 2 takes)", "Generating · 0 of 1 items done (0 of 2 takes)", "Storing in this browser 1/1 · Song 2"]);
    expect(server.count(/\/files\//) - before).toBe(1);
    expect(now(s.seen.at(-1)!).tally(a.plan!.places[0].items)).toMatchObject({ local: 2, missing: 0, toStore: 0 });
  });

  it("says which lines failed and why, and stores the rest all the same", async () => {
    const a = adventure("adv", [place("Mill", [line("ok"), line("bad"), line("stopped")])]);
    serve(server, a);
    fill(a, "ok", await libraryFile(server, 1));
    progress(a, "ok", "ready"); progress(a, "bad", "failed", { error: "no luck" }); progress(a, "stopped", "failed", { error: "stopped", cancelled: true });
    const r = await p.followAndStore(t.lib, a, a.plan!.places[0].items, p.storedHere(t.lib), screen("adv").on);
    expect([ids(r!.failed), r!.why]).toEqual([["bad"], "no luck"]);
    expect(t.lib.all().map((x) => x.title)).toEqual(["Song 1"]);
  });

  it("is not followed any more once another adventure is opened: nothing is shown or stored", async () => {
    const a = adventure("adv", [place("Mill", [line("one"), line("two")])]);
    serve(server, a);
    fill(a, "one", await libraryFile(server, 1));
    progress(a, "two", "generating");
    const { s, on } = screen("adv");
    const { busy } = on;
    on.busy = (x) => { busy(x); s.shown = "other"; progress(a, "two", "ready"); };
    expect(await p.followAndStore(t.lib, a, a.plan!.places[0].items, p.storedHere(t.lib), on)).toBeNull();
    expect(s.seen).toHaveLength(1);
    expect(t.lib.all()).toEqual([]);
    expect(server.count(/cancel/)).toBe(0); // it goes on on the server
  });

  it("goes on after a short outage", async () => {
    const a = adventure("adv", [place("Mill", [line("one")])]);
    serve(server, a);
    fill(a, "one", await libraryFile(server, 1));
    let down = 2;
    server.rules.unshift({ match: /\/api\/adventures\/adv$/, answer: () => { if (down--) throw new TypeError("no network"); server.rules.shift(); return Response.json({ adventure: a }); } });
    const { s, on } = screen("adv");
    expect(await p.followAndStore(t.lib, a, a.plan!.places[0].items, p.storedHere(t.lib), on)).toMatchObject({ failed: [] });
    expect(s.busy[0]).toBe("Lost the server; generation continues there. Reconnecting (1)…");
    expect(t.lib.all()).toHaveLength(1);
  });
});
