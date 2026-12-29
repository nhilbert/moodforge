// Before other scenes take the place of the ones the live screen holds. Those are kept on the
// server (a planned adventure's, or a set built by hand), so they come back when they are opened
// again: what this browser has not sent yet is sent first. Only when something would be lost
// (the server cannot be reached, or the scenes play test tones) is the game master asked.

import type { Library } from "../store/library";
import { usesTestTones, type SceneSync } from "../store/sceneSync";
import { setupStore } from "../store/setupStore";
import { ask } from "./Confirm";

/**
 * Resolves true when the scenes on the live screen may be replaced by `opening` (named for the
 * question, e.g. “Harbour night”): they are on the server, or the GM chose to drop them.
 */
export async function leaveScenes(sync: SceneSync, lib: Library, opening: string, busy?: (text: string | null) => void): Promise<boolean> {
  const here = await setupStore.get();
  if (!here?.scenes.length && !here?.name_unsent && !here?.emptied_by_gm) return true;
  busy?.(`Saving “${here.name}” on the server…`);
  let safe: boolean;
  try { safe = await sync.settle(); } finally { busy?.(null); }
  if (safe) return true;
  const now = (await setupStore.get()) ?? here;
  const n = now.scenes.length;
  const scenes = `${n} scene${n === 1 ? "" : "s"}`;
  if (!now.adventure_id && usesTestTones(lib, now.scenes))
    return ask({
      title: `Replace “${now.name}” with ${opening}?`,
      body: [`Its ${scenes} play test tones, which are kept only in this browser: replacing them removes them. Settings can make the demo again.`],
      ok: "Replace", danger: true,
    });
  const stuck = sync.stuck();
  if (stuck.length)
    return ask({
      title: `${stuck.length === 1 ? `“${stuck[0].asset.title}” is` : `${stuck.length} sounds of “${now.name}” are`} not on the server`,
      body: [
        ...stuck.slice(0, 4).map((x) => (stuck.length === 1 ? x.text : `“${x.asset.title}”: ${x.text}`)),
        `Everything else is saved. Opening ${opening} now takes ${stuck.length === 1 ? "this sound" : "these sounds"} out of “${now.name}”; the ${stuck.length === 1 ? "file stays" : "files stay"} in this browser's library.`,
      ],
      ok: "Open anyway", cancel: `Keep “${now.name}”`, danger: true,
    });
  return ask({
    title: `Changes to “${now.name}” have not reached the server`,
    body: [
      sync.status.text || "The server could not be reached.",
      `Opening ${opening} now replaces them on this device, and those changes are lost. Keep “${now.name}” open until the server is back: they are sent on their own.`,
    ],
    ok: "Replace anyway", cancel: `Keep “${now.name}”`, danger: true,
  });
}
