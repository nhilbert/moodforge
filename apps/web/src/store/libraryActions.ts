// What the Library page does to files: delete and restore, change labels or kind, add to a scene,
// upload to the server library. Each touches up to four places (this browser's files, the scenes, the
// adventure plan, the server library); their order is what decides what is left when one of them
// fails. Questions, messages and the page's list of server files belong to the page: see `Desk`.

import { addToScene, guessCategory, takeFromScene, type Asset, type AssetKind, type ScenePlace } from "@moodforge/domain";
import { planId, type Setup } from "./db";
import type { Library } from "./library";
import { groupOf, usage, type Entry } from "./libraryView";
import { planMusic, PLAN_NOT_UPDATED } from "./planMusic";
import { download, labelServerCopy, shareWithServer } from "./server";
import { setupStore } from "./setupStore";

type ListChange = (list: Asset[]) => Asset[];

/** What the actions work on, and how they reach the page. */
export interface Desk {
  lib: Library;
  /** The scenes as the page shows them, and which of them use a file (`usage` in libraryView.ts). */
  setup: Setup;
  used: Map<string, string[]>;
  /** Whether the server library can be reached. */
  online: boolean;
  /** The server library's files changed: the page's list of the active ones, or of the deleted ones, follows. */
  onServer: (change: ListChange) => void;
  onDeleted: (change: ListChange) => void;
  onError: (x: unknown) => void;
  /** Asked before a file is deleted; `scenes` use it, `onKey` says that one has it on a sound key. */
  mayDelete: (e: Entry, scenes: string[], onKey: boolean) => Promise<boolean>;
  /** Asked before filing a file as another kind takes it out of these scenes. */
  mayRefile: (e: Entry, kind: AssetKind, scenes: string[]) => Promise<boolean>;
}

export type Labels = Partial<Pick<Asset, "vocals" | "moods" | "title" | "kind" | "category" | "loop">>;

export function libraryActions({ lib, setup, used, online, onServer, onDeleted, onError, mayDelete, mayRefile }: Desk) {
  const scenesOf = (e: Entry) => (e.local ? used.get(e.local.id) ?? [] : []);
  const planFailed = (x: Error) => onError(new Error(`${PLAN_NOT_UPDATED} (${x.message})`));
  /** The server's copy as it is now, in the place of an older one. */
  const isOnServer = (got: Asset) => onServer((l) => [...l.filter((x) => x.id !== got.id), got]);

  /**
   * Deletes a file: out of every scene that uses it, out of this browser, and marked deleted in the
   * server library (hidden from the library and from matches; the audio stays in storage).
   */
  const remove = async (e: Entry) => {
    const scenes = scenesOf(e);
    const onKey = !!e.local && setup.scenes.some((sc) => sc.pads.some((p) => p.asset_id === e.local!.id));
    if (!(await mayDelete(e, scenes, onKey))) return;
    try {
      if (e.local) {
        await takeOut(e.local);
        await lib.remove(e.local.id);
      }
      const sha = e.server?.sha256 ?? e.local?.sha256;
      if (sha && online) {
        const got = await labelServerCopy(sha, { status: "archived" });
        if (got) onServer((l) => l.filter((x) => x.id !== got.id));
      }
    } catch (x) { onError(x); }
  };
  /** Takes a file out of every scene; in an adventure the plan forgets the track too, or the next build of the scenes brings it back. */
  const takeOut = async (local: Asset) => {
    const id = local.id;
    // The scenes as they are stored by now: a sync or another tab may have used the file while the question was open.
    const now = (await setupStore.get()) ?? setup;
    for (const sc of now.scenes) for (const sl of sc.slots) {
      if (sl.pins.includes(id) || sl.opener === id) void planMusic(lib, planId(now), sc.id, sl.state, { remove: [local] }).catch(planFailed);
    }
    if (usage(now.scenes).has(id)) await setupStore.update((s) => { for (const sc of s.scenes) takeFromScene(sc, id); });
  };
  /** Frees the room a file takes here; the server library keeps it. */
  const removeHere = async (e: Entry) => { try { await lib.removeHere(e.local!.id); } catch (x) { onError(x); } };
  const restore = async (e: Entry) => {
    try {
      const got = e.a.sha256 ? await labelServerCopy(e.a.sha256, { status: "active" }) : null;
      if (got) { onDeleted((l) => l.filter((x) => x.id !== got.id)); onServer((l) => [...l, got]); }
    } catch (x) { onError(x); }
  };

  /** Changes labels of both copies, this browser's first. */
  const label = async (e: Entry, patch: Labels) => {
    try {
      if (e.local) await lib.update({ ...e.local, ...patch });
      if (e.server?.sha256 || e.local?.sha256) {
        const sha = (e.server?.sha256 ?? e.local?.sha256)!;
        const got = await labelServerCopy(sha, patch);
        if (got) onServer((l) => l.map((x) => (x.id === got.id ? got : x)));
      }
    } catch (x) { onError(x); }
  };

  /**
   * Files a track under another kind (music as a sound, a sound as ambience ...). Scenes use a file
   * by its kind (music slots, backgrounds, keys), so where it is used it is taken out first, after asking.
   * A sound or ambience needs a category for matching: the one it had, else a guess from its name.
   * Resolves to false when it stays what it was.
   */
  const refile = async (e: Entry, kind: AssetKind): Promise<boolean> => {
    const a = e.a;
    if (kind === a.kind) return false;
    const scenes = scenesOf(e);
    const moves = groupOf(kind) !== groupOf(a.kind);
    if (moves && scenes.length && !(await mayRefile(e, kind, scenes))) return false;
    const music = kind === "music" || kind === "stinger";
    const patch: Labels = { kind };
    if (!music && !a.category) patch.category = guessCategory(a.description ?? a.title, kind);
    if (music && !a.vocals) patch.vocals = "none";
    if (kind === "ambience_bed" && a.loop === undefined) patch.loop = true; // as an upload as background is taken
    try { if (moves && e.local) await takeOut(e.local); } catch (x) { onError(x); return false; }
    await label(e, patch);
    return true;
  };

  /** Adds a file to a scene, downloaded from the server when there is no copy here yet. Rejects when that fails. */
  const add = async (e: Entry, sceneId: string, target: ScenePlace) => {
    const local = e.local ?? (await download(lib, e.server!));
    await setupStore.update((s) => { const sc = s.scenes.find((x) => x.id === sceneId); if (sc) addToScene(sc, local, target); });
    if ("state" in target) void planMusic(lib, planId(setup), sceneId, target.state, { add: [local] }).catch(planFailed);
  };

  /** Uploads files that only this browser has (own files from before) to the server library; the first failure ends it. */
  const share = async (list: Entry[], progress: (text: string) => void) => {
    let done = 0;
    try {
      for (const e of list) {
        if (!e.local) continue;
        progress(`uploading ${done + 1} of ${list.length}…`);
        isOnServer(await shareWithServer(lib, e.local));
        done++;
      }
    } catch (x) { onError(x); }
  };
  /** Uploads files that were just added, and returns how many got there. */
  const shareAdded = async (added: Asset[], progress: (text: string) => void): Promise<number> => {
    let shared = 0;
    for (const [i, a] of added.entries()) {
      progress(`Uploading ${i + 1} of ${added.length}…`);
      try {
        isOnServer(await shareWithServer(lib, a));
        shared++;
      } catch { /* stays in this browser; it can be uploaded later */ }
    }
    return shared;
  };

  return { remove, removeHere, restore, label, refile, add, share, shareAdded };
}
export type LibraryActions = ReturnType<typeof libraryActions>;
