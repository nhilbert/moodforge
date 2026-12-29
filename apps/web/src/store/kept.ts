// What the server keeps of an adventure beside what is open here: earlier versions of its scenes, and
// the adventure itself, to delete it. When it is the one open on this device, this device follows.

import * as db from "./db";
import type { Setup } from "./db";
import type { SceneSync } from "./sceneSync";
import { adventures, scenesDoc } from "./server";
import { EMPTY, setupStore } from "./setupStore";

const isOpen = async (id: string) => (await setupStore.get())?.adventure_id === id;

/**
 * Makes an earlier version of the scenes the newest. What this device has not sent yet goes to the
 * server first: it becomes a version of its own to come back to, and is not merged into the old one.
 */
export async function restoreScenes(sync: SceneSync, id: string, version: number): Promise<void> {
  const open = await isOpen(id);
  if (open && !(await sync.settle()) && !sync.stuck().length) throw new Error(`The scenes here are not in step with the server, so nothing was changed. ${sync.status.text}`);
  await scenesDoc.restore(id, version);
  if (open) await sync.now();
}

/**
 * Renames what the live screen holds. A planned adventure has its one name on the server, for
 * every device: the name goes there now, or with the next sync when the server cannot be reached
 * (store/sceneSync.ts). An empty name is not taken.
 */
export async function renameSetup(setup: Setup, name: string): Promise<void> {
  if (!name.trim()) return;
  const id = setup.adventure_id;
  let sent = false;
  if (id) try { name = (await adventures.update(id, { name })).name; sent = true; } catch { /* the next sync sends it */ }
  await setupStore.update((s) => {
    if (s.adventure_id !== id) return false; // other scenes were opened meanwhile
    s.name = name.trim();
    if (id && !sent) s.name_unsent = true; else delete s.name_unsent;
  });
}

/** Deletes an adventure on the server for every device; its scenes leave this device when they are the ones open. True when they were. */
export async function deleteAdventure(id: string): Promise<boolean> {
  await adventures.remove(id);
  const open = await isOpen(id);
  if (open) await setupStore.replace(EMPTY);
  db.forgetSyncBases((x) => x === id);
  return open;
}
