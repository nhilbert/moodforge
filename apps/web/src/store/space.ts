// Room in this browser: which files can go without anything being lost.

import { sceneAssets, type Asset, type AssetKind, type Scene } from "@moodforge/domain";
import type { Library } from "./library";
import { assetsOfKind } from "./server";

/**
 * Files the scenes here do not use and that can be had again: the server library has them (as far as
 * this browser knows), or they are test tones, which Settings makes anew.
 */
export function unusedHere(lib: Library, scenes: Scene[]): { files: Asset[]; bytes: number } {
  const used = new Set(scenes.flatMap(sceneAssets));
  const files = lib.all().filter((a) => !used.has(a.id) && !a.remote && (a.sha256 || a.source === "test_tone"));
  return { files, bytes: files.reduce((n, a) => n + (a.bytes ?? 0), 0) };
}

/**
 * Deletes them here. The server is asked first what it really has: a file it lacks stays. Returns
 * the bytes freed and how many files stayed.
 */
export async function freeUnused(lib: Library, scenes: Scene[]): Promise<{ bytes: number; kept: number }> {
  const { files } = unusedHere(lib, scenes);
  let there = new Set<string>();
  if (files.some((a) => a.source !== "test_tone")) {
    const lists = await Promise.all((["music", "stinger", "ambience_bed", "ambience_spot", "fx"] as AssetKind[]).map(assetsOfKind));
    there = new Set(lists.flat().map((a) => a.sha256!));
  }
  let bytes = 0, kept = 0;
  for (const a of files) {
    if (a.source === "test_tone") await lib.remove(a.id);
    else if (there.has(a.sha256!)) await lib.removeHere(a.id);
    else { kept++; continue; }
    bytes += a.bytes ?? 0;
  }
  return { bytes, kept };
}

/** Deletes the test tones no scene here uses (those of an earlier demo). */
export async function dropOldTones(lib: Library, scenes: Scene[]): Promise<void> {
  for (const a of unusedHere(lib, scenes).files) if (a.source === "test_tone") await lib.remove(a.id);
}
