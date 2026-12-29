// The scenes stored in this browser: the one place that writes them. The screens, the live screen,
// the sync and "Open live screen" all go through `update`, which reads, changes and writes in one
// step. Before 2026-12 each of them read the scenes, changed its copy and wrote that back, so of two
// changes at the same time (an edit while a sync ran, two generated sounds at once) one was lost.

import * as db from "./db";
import type { Setup } from "./db";
import { ApiError, isFull } from "./errors";
import { hearTabs, tellTabs } from "./tabs";

/** Who changed the scenes: something done here, a sync (nothing new for the server), or another tab. */
export type By = "here" | "sync" | "tab";

export const EMPTY: Setup = { id: "current", name: "My adventure", scenes: [] };

type Listener = (s: Setup, by: By) => void;
const listeners = new Set<Listener>();
const notify = (s: Setup, by: By) => { for (const f of [...listeners]) f(s, by); };

hearTabs((m) => {
  if (m.is === "setup") void db.setup.get().then((s) => { if (s) notify(s, "tab"); }, () => undefined);
});

async function change(f: (now: Setup | undefined) => Setup | null, by: By): Promise<Setup | null> {
  let next = null as Setup | null;
  try {
    await db.setup.change((before) => {
      const s = f(before);
      if (!s) return null;
      // Scenes of an adventure that this browser did not hold a moment ago start without a base:
      // the next sync then merges with nothing deleted on either side.
      if (s.adventure_id && before?.adventure_id !== s.adventure_id) db.forgetSyncBases((id) => id === s.adventure_id);
      if (s.scenes.length) delete s.emptied_by_gm;
      return (next = s);
    });
  } catch (e) {
    throw isFull(e) ? new ApiError("The change was not saved: this browser has no room left. Free disk space, or free space under Settings › This browser.", "full")
      : e instanceof DOMException ? new Error(`The change could not be saved in this browser (${e.message}).`) : e;
  }
  if (next) { notify(next, by); tellTabs({ is: "setup" }); }
  return next;
}

export const setupStore = {
  get: db.setup.get,

  /**
   * Changes the scenes as they are stored at this moment. `f` changes the copy it is given; returning
   * false leaves everything as it was. Waits for nothing in between, so prepare what it needs before.
   */
  async update(f: (s: Setup) => void | false, by: By = "here"): Promise<void> {
    await change((now) => { const s = structuredClone(now ?? EMPTY); return f(s) === false ? null : s; }, by);
  },

  /** Other scenes take the place of the stored ones (another adventure, the demo). */
  async replace(s: Setup): Promise<void> { const next = structuredClone(s); await change(() => next, "here"); },

  /** Called after every change with the scenes as stored; also for changes in other tabs. */
  subscribe(f: Listener): () => void { listeners.add(f); return () => { listeners.delete(f); }; },
};
