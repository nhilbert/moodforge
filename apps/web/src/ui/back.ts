// The browser's and the phone's Back: it closes the open sheet, else it goes to the tab before, and only
// from the first tab does it leave the page. For that every tab and every open sheet has an entry of its
// own in the browser's history. The entries stay in step with what shows: a sheet closed with its button
// takes its entry along. The way back is kept short, so that Back is never a trap: after a long evening
// of going to and fro a few presses still leave the page.

import { useLayoutEffect, useRef } from "preact/hooks";

/** What an entry holds: the tabs up to here (the last one shows) and how many sheets are open on it. */
interface Entry { tabs: string[]; sheets: number }
const entry = (s: unknown): Entry | null => { const m = (s as { moodforge?: Entry } | null)?.moodforge; return Array.isArray(m?.tabs) && m.tabs.length ? m : null; };

/** Tabs that Back returns to, one after the other. */
const MAX_TABS = 6;

type Win = Pick<Window, "history" | "addEventListener">;

export class Back {
  private tabs: string[] = [];
  private sheets: { close: () => void }[] = [];
  /** Going back through the history takes a moment; what comes meanwhile waits for it. */
  private waiting: ReturnType<typeof setTimeout> | null = null;
  private later: (() => void)[] = [];
  private onTab: (tab: string) => void = () => undefined;

  constructor(private readonly win: Win) {}

  /** `onTab`: the GM went back (or forward) to another tab. */
  start(tab: string, onTab: (tab: string) => void) {
    this.onTab = onTab;
    this.win.addEventListener("popstate", (e) => this.arrived(entry((e as PopStateEvent).state)));
    const was = entry(this.win.history.state);
    // The page was reloaded: what it had put into the history is still there.
    this.tabs = was ? was.tabs : [tab];
    if (was?.sheets) this.back(was.sheets);
    this.run(() => {
      // The tab that shows now stands in for the one that showed before; one entry earlier may be the same tab.
      this.tabs = [...this.tabs.slice(0, -1), tab];
      if (this.tabs.at(-2) === tab) { this.tabs.pop(); this.back(1); } else this.put("replaceState");
    });
  }

  /** The app shows this tab now. */
  at(tab: string) {
    this.run(() => {
      if (!this.tabs.length || this.tabs[this.tabs.length - 1] === tab) return;
      const full = this.tabs.length >= MAX_TABS;
      this.tabs = [...(full ? this.tabs.slice(0, -1) : this.tabs), tab];
      this.put(full ? "replaceState" : "pushState");
    });
  }

  /** A sheet opened; Back calls `close`. Returns what to call when it has closed, however that came about. */
  open(close: () => void): () => void {
    const sheet = { close };
    this.run(() => { this.sheets.push(sheet); this.put("pushState"); });
    return () => this.run(() => {
      const i = this.sheets.indexOf(sheet);
      if (i < 0) return; // Back closed it
      this.sheets.splice(i, 1);
      this.back(1);
    });
  }

  private put(how: "pushState" | "replaceState") {
    // A browser that refuses (too many in a short time) only loses the way back.
    try { this.win.history[how]({ moodforge: { tabs: this.tabs, sheets: this.sheets.length } }, ""); } catch { /* as above */ }
  }

  private run(f: () => void) { if (this.waiting) this.later.push(f); else f(); }
  private back(n: number) {
    this.waiting = setTimeout(() => this.settled(), 400); // should the browser not answer
    this.win.history.go(-n);
  }
  private settled() {
    if (this.waiting) clearTimeout(this.waiting);
    this.waiting = null;
    while (!this.waiting && this.later.length) this.later.shift()!();
  }

  private arrived(to: Entry | null) {
    if (this.waiting) { this.settled(); return; }
    if (!to) return;
    while (this.sheets.length > to.sheets) this.sheets.pop()!.close();
    const shown = this.tabs[this.tabs.length - 1];
    this.tabs = to.tabs;
    // Forward to a sheet that was closed: it does not open again, so its entry is left at once.
    if (to.sheets > this.sheets.length) this.back(to.sheets - this.sheets.length);
    const tab = to.tabs[to.tabs.length - 1];
    if (tab !== shown) this.onTab(tab);
  }
}

export const back = new Back(typeof window === "undefined" ? { history: { state: null, go() {}, pushState() {}, replaceState() {} } as unknown as History, addEventListener() {} } : window);

/** While `open`, Back closes this (a sheet, a menu) instead of leaving the tab. */
export function useBack(open: boolean, close: () => void) {
  const now = useRef(close);
  now.current = close;
  // Before the next frame: a quick Back already finds the entry.
  useLayoutEffect(() => (open ? back.open(() => now.current()) : undefined), [open]);
}
