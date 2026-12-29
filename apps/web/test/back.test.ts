import { afterEach, describe, expect, it, vi } from "vitest";
import { Back } from "../src/ui/back";

/** A browser history: going through it takes a moment and then says so. */
function browser(states: unknown[] = [null]) {
  const list: unknown[] = ["before the app", ...states];
  let at = states.length, tell: (e: { state: unknown }) => void = () => undefined;
  const history = {
    get state() { return list[at]; },
    pushState(s: unknown) { list.splice(at + 1, list.length, s); at++; },
    replaceState(s: unknown) { list[at] = s; },
    go(n: number) { setTimeout(() => { at = Math.max(0, Math.min(list.length - 1, at + n)); if (at) tell({ state: list[at] }); }, 5); },
  };
  return {
    win: { history, addEventListener: (_: string, f: typeof tell) => { tell = f; } } as unknown as Window,
    /** Entries the app has added on top of its first. */
    get depth() { return at - 1; },
    get left() { return at === 0; },
    async press(n = -1) { history.go(n); await vi.advanceTimersByTimeAsync(50); },
  };
}
const settle = () => vi.advanceTimersByTimeAsync(1000);

function app(states?: unknown[]) {
  vi.useFakeTimers();
  const b = browser(states), back = new Back(b.win);
  const s = { tab: "live", closed: [] as string[] };
  const go = (t: string) => { s.tab = t; back.at(t); };
  back.start("live", (t) => { s.tab = t; back.at(t); });
  const sheet = (name: string) => { const gone = back.open(() => { s.closed.push(name); gone(); }); return gone; };
  return { b, back, s, go, sheet };
}
afterEach(() => { vi.useRealTimers(); });

describe("Back", () => {
  it("returns to the tab before and leaves the page only from the first", async () => {
    const { b, s, go } = app();
    go("library"); go("settings");
    await b.press(); expect(s.tab).toBe("library");
    await b.press(); expect(s.tab).toBe("live");
    expect(b.left).toBe(false);
    await b.press(); expect(b.left).toBe(true);
  });

  it("closes the open sheet first", async () => {
    const { b, s, go, sheet } = app();
    go("library"); sheet("places");
    await b.press();
    expect(s).toEqual({ tab: "library", closed: ["places"] });
    await b.press(); expect(s.tab).toBe("live");
  });

  it("forgets a sheet that was closed with its button", async () => {
    const { b, s, go, sheet } = app();
    go("library"); sheet("places")();
    await settle();
    expect(b.depth).toBe(1);
    await b.press(); expect(s).toEqual({ tab: "live", closed: [] });
  });

  it("keeps the way out short, however often the tabs were changed", async () => {
    const { b, s, go } = app();
    for (let i = 0; i < 20; i++) { go("library"); go("live"); }
    go("settings");
    expect(b.depth).toBe(5);
    await b.press(); expect(s.tab).toBe("live");
    for (let i = 0; i < 5; i++) await b.press();
    expect(b.left).toBe(true);
  });

  it("keeps count when a sheet closes, a question opens and the tab changes at once", async () => {
    const { b, s, go, sheet } = app();
    const a = sheet("music"), q = sheet("question");
    a(); q(); go("prep");
    await settle();
    expect(b.depth).toBe(1);
    await b.press(); expect(s.tab).toBe("live");
  });

  it("does not stop at a closed sheet on the way forward", async () => {
    const { b, s, sheet } = app();
    sheet("places");
    await b.press(); await b.press(1); await settle();
    expect([b.depth, s.closed]).toEqual([0, ["places"]]);
  });

  it("finds its place again after a reload on another tab with a sheet open", async () => {
    const at = (tabs: string[], sheets = 0) => ({ moodforge: { tabs, sheets } });
    const { b, s, go } = app([at(["live"]), at(["live", "library"]), at(["live", "library"], 1)]);
    await settle();
    // The app starts on Play as always: back to the entry Play has.
    expect([s.tab, b.depth]).toEqual(["live", 0]);
    go("settings"); await settle();
    await b.press(); expect(s.tab).toBe("live");
  });
});
