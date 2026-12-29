// The music of one state (normal, fight, success) in the scene being edited: which kinds of file it
// takes, what it holds, and putting tracks in. Used where music is dropped and where it is picked.

import type { Asset, AssetKind, GameState, Scene } from "@moodforge/domain";
import type { Ctx } from "./ctx";

export const MUSIC_KINDS: AssetKind[] = ["music", "stinger"];
/** Own files for a state's music: success takes short stingers. */
export const musicKind = (st: GameState): AssetKind => (st === "success" ? "stinger" : "music");
/** What a state's music holds: its tracks and, for a fight, the opener. */
export const musicIn = (sc: Scene, st: GameState) => { const p = sc.slots.find((x) => x.state === st)!; return [...p.pins, ...(p.opener ? [p.opener] : [])]; };

/** Puts tracks into a state's music, in this scene and in the adventure plan. */
export async function addMusic(c: Ctx, st: GameState, assets: Asset[]) {
  if (!assets.length) return;
  await c.edit((s) => { const p = s.slots.find((x) => x.state === st)!; for (const a of assets) if (!p.pins.includes(a.id)) p.pins.push(a.id); });
  c.plan(st, { add: assets });
}
