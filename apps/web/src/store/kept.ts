// What the server keeps of an adventure beside what is open here: earlier versions of its scenes, and
// the adventure itself, to delete it. When it is the one open on this device, this device follows.

import * as db from "./db";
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

/** Deletes an adventure on the server for every device; its scenes leave this device when they are the ones open. True when they were. */
export async function deleteAdventure(id: string): Promise<boolean> {
  await adventures.remove(id);
  const open = await isOpen(id);
  if (open) await setupStore.replace(EMPTY);
  db.forgetSyncBases((x) => x === id);
  return open;
}
