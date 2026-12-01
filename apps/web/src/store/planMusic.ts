// A scene built from an adventure is a copy of the plan on the server: "Open live screen" builds it
// again, and another device builds its own. So what the game master changes in such a scene's music
// (tracks added or taken out, their order, shuffle or in order) is also written into the plan.
// Tracks travel as content hashes; a file only this browser has is uploaded first.

import type { Asset, GameState } from "@moodforge/domain";
import type { Library } from "./library";
import { adventures, ApiError, shareWithServer } from "./server";

export interface PlaylistEdit {
  add?: Asset[];
  /** What this browser still holds: joins the plan unless the game master took it out. */
  adopt?: Asset[];
  remove?: Asset[];
  /** The whole order as shown. */
  order?: Asset[];
  mode?: "shuffle" | "sequence";
}

/** Changes reach the server one after another, in the order they were made. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Writes a change to a scene's music into the adventure plan. Resolves to false when there is
 * nothing to write to (no adventure, or a scene built by hand that the plan does not know).
 */
export function planMusic(lib: Library, adventureId: string | undefined, placeId: string, state: GameState, edit: PlaylistEdit): Promise<boolean> {
  if (!adventureId) return Promise.resolve(false);
  const run = queue.then(async () => {
    const shas = async (list: Asset[] | undefined, upload: boolean) => {
      if (!list) return undefined;
      const out: string[] = [];
      for (const given of list) {
        const a = lib.get(given.id) ?? given;
        if (a.source === "test_tone") continue;
        const sha = a.sha256 ?? (upload ? (await shareWithServer(lib, a)).sha256 : undefined);
        if (sha) out.push(sha);
      }
      return out;
    };
    const body = { state, add: await shas(edit.add, true), adopt: await shas(edit.adopt, true), remove: await shas(edit.remove, false), order: await shas(edit.order, false), mode: edit.mode };
    try {
      await adventures.music(adventureId, placeId, body);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === "not_found") return false;
      throw e;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

export const PLAN_NOT_UPDATED = "It is saved in this browser, but the adventure plan could not be updated. Until it is, “Open live screen” in the Adventure view would undo this change.";
