// Getting an adventure's sounds ready to play: which files a place or the whole adventure needs,
// how many of them are here, missing or in the making, and the way there: order what is missing,
// wait for it, and copy every file into this browser. What the GM is asked and told is up to the
// screen (ui/prep/); it hears of the progress through `Following`.

import { activeItems, neededItems, type Asset, type PlanItem, type PlanPlace } from "@moodforge/domain";
import type { Library } from "./library";
import { adventures as api, download, poll, type AdventureView } from "./server";

/** Where a line stands: filled from the library, still to generate, only on demand, in the making, ready, failed. */
export type LineState = "lib" | "gen" | "dem" | "run" | "rdy" | "fail";

export interface Tally {
  total: number;
  /** Lines with all their files in this browser. */
  local: number;
  /** Lines without a file that nothing is being made for. */
  missing: number;
  running: number;
  credits: number;
  /** Lines whose files are on the server, but not (all) in this browser. */
  toStore: number;
}

/** The files stored in this browser by content hash. One it only lists (from synced scenes) is not stored here yet. */
export function storedHere(lib: Library): Map<string, Asset> {
  const m = new Map<string, Asset>();
  for (const a of lib.all()) if (a.sha256 && !a.remote) m.set(a.sha256, a);
  return m;
}

/** What the lines of an adventure have and lack; `here` are the files stored in this browser (`storedHere`). */
export function readiness(adv: AdventureView | null, here: Map<string, Asset>) {
  const plan = adv?.plan ?? null;
  const extra = (i: PlanItem) => adv?.extras[i.id];
  const isLocal = (i: PlanItem) => { const a = extra(i)?.assets ?? []; return a.length > 0 && a.every((x) => x.sha256 && here.has(x.sha256)); };
  const lineState = (i: PlanItem): LineState => {
    const x = extra(i);
    if (x?.progress && (x.progress.state === "queued" || x.progress.state === "generating")) return "run";
    if (x?.assets.length) return i.status === "library" ? "lib" : "rdy";
    if (x?.progress?.state === "failed" && !x.progress.cancelled) return "fail"; // takes the GM stopped are not failures
    return i.status === "on_demand" ? "dem" : i.status === "library" ? "lib" : "gen";
  };

  /** Items needed for a scope: one place (with the defaults it falls back to) or the whole adventure. */
  const scopeItems = (p: PlanPlace | null): PlanItem[] => {
    if (!plan) return [];
    const all = neededItems(plan);
    if (!p) return all;
    const own = activeItems(p).filter((i) => i.status !== "on_demand");
    const fallback = plan.defaults.filter((d) => !d.removed && d.status !== "on_demand" && !own.some((i) => i.layer === "music" && i.state === d.state));
    return [...own, ...fallback];
  };
  const tally = (items: PlanItem[]): Tally => {
    const missing = items.filter((i) => !extra(i)?.assets.length);
    return {
      total: items.length,
      local: items.filter(isLocal).length,
      missing: missing.filter((i) => lineState(i) !== "run").length,
      running: items.filter((i) => lineState(i) === "run").length,
      credits: missing.reduce((s, i) => s + (extra(i)?.credits ?? 0), 0),
      toStore: items.filter((i) => extra(i)?.assets.length && !isLocal(i)).length,
    };
  };
  /** Everything the place needs is in this browser. */
  const isReady = (p: PlanPlace) => { const s = scopeItems(p); return s.length > 0 && s.every(isLocal); };
  return { extra, isLocal, lineState, scopeItems, tally, isReady };
}

/** Orders the lines among `items` that have no file. Costs credits: ask first. */
export const orderMissing = (adv: AdventureView, items: PlanItem[]): Promise<AdventureView> =>
  api.generate(adv.id, items.filter((i) => !adv.extras[i.id]?.assets.length).map((i) => i.id));

/** The screen that follows a generation. */
export interface Following {
  busy: (text: string) => void;
  /** Is this adventure still the one on screen? */
  onScreen: (id: string) => boolean;
  update: (a: AdventureView) => void;
}

/**
 * Waits until nothing is being made for `items` any more, then copies all their files into this
 * browser. Resolves to the lines that failed (`why`: the first one's reason), or to null when
 * another adventure was opened meanwhile.
 */
export async function followAndStore(
  lib: Library, adv: AdventureView, items: PlanItem[], here: Map<string, Asset>, on: Following,
): Promise<{ failed: PlanItem[]; why?: string } | null> {
  let a = await poll(() => api.get(adv.id), on.busy);
  const get = async () => (await poll(() => api.news(a), on.busy)) ?? a;
  for (;;) {
    // Another adventure was opened meanwhile: its generation goes on on the server; stop following it here.
    if (!on.onScreen(a.id)) return null;
    const busyItems = items.filter((i) => { const pr = a.extras[i.id]?.progress; return pr && (pr.state === "queued" || pr.state === "generating"); });
    on.update(a);
    if (!busyItems.length) break;
    const jobs = items.map((i) => a.extras[i.id]?.progress).filter(Boolean);
    // Counted in items, as the button and the question before were ("Generate 11 missing"); one item can be several takes.
    on.busy(`Generating · ${jobs.filter((j) => j!.done >= j!.total).length} of ${jobs.length} items done (${jobs.reduce((s, j) => s + j!.done, 0)} of ${jobs.reduce((s, j) => s + j!.total, 0)} takes)`);
    await new Promise((r) => setTimeout(r, 1500));
    a = await get();
  }
  const assets = items.flatMap((i) => a.extras[i.id]?.assets ?? []);
  const todo = assets.filter((x) => !x.sha256 || !here.has(x.sha256));
  let n = 0;
  for (const x of todo) {
    on.busy(`Storing in this browser ${++n}/${todo.length} · ${x.title}`);
    await download(lib, x);
  }
  // Takes the GM stopped are not failures. (The server says which lines those are; their
  // error text starts with "3 of 3 take(s) failed", so it cannot be told from its beginning.)
  const failed = items.filter((i) => a.extras[i.id]?.progress?.state === "failed" && !a.extras[i.id]?.progress?.cancelled);
  return { failed, why: failed.length ? a.extras[failed[0].id]?.progress?.error : undefined };
}
