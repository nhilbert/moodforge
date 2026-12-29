// Scenes in step across devices. One document per adventure: the scenes as the game master made
// them, files named by content hash. A save names the version it builds on; when another device
// saved in between, the answer is 409 with the current document, and the browser merges and saves
// again. The answer also carries the adventure's name as it is now (renamed with PATCH
// /api/adventures/:id), so a device that syncs its scenes shows the name the others gave.

import type { Asset } from "@moodforge/domain";
import type { ScenesDoc } from "../db";
import { json, readJson } from "../http/body";
import { HttpError, need } from "../http/errors";
import type { ApiDeps, Route } from "../http/routes";

const view = (d: ApiDeps, id: string, x: ScenesDoc | undefined) =>
  ({ version: x?.version ?? 0, updated_at: x?.updated_at ?? null, name: d.db.adventure(id)?.name, scenes: x?.scenes ?? null, assets: x ? referencedAssets(d, x.scenes) : [] });

/** The library's files a scenes document refers to (every 64-digit hash in it), so a browser can list and fetch what it lacks. */
function referencedAssets(d: ApiDeps, scenes: unknown): Asset[] {
  const shas = new Set(JSON.stringify(scenes).match(/"[0-9a-f]{64}"/g)?.map((s) => s.slice(1, -1)) ?? []);
  return [...shas].map((s) => d.db.assetBySha(s)).filter((a): a is Asset => !!a && a.status === "active");
}

export const scenesRoutes: Route[] = [
  ["GET", "/api/scenes/:id", ({ d, res }, id) => json(res, 200, view(d, id, d.db.scenes(id)))],
  ["PUT", "/api/scenes/:id", async ({ d, req, res }, id) => {
    const b = (await readJson(req)) as { base?: unknown; scenes?: unknown } | null;
    if (typeof b?.base !== "number" || !Array.isArray(b.scenes) || b.scenes.length > 500) throw new HttpError(400, "base (version number) and scenes (list) required");
    // Read, compare and write with no await in between: two saves that both build on one
    // version must not both succeed (the body of either may still be arriving while the other is handled).
    const doc = d.db.scenes(id);
    if ((doc?.version ?? 0) !== b.base) return json(res, 409, { error: "The scenes changed on another device.", code: "conflict", ...view(d, id, doc) });
    const next = d.db.putScenes(id, b.scenes);
    d.adventures.scenesSaved(id, doc?.scenes, next.scenes);
    json(res, 200, { version: next.version, updated_at: next.updated_at });
  }],
  // The last versions of a document, for the day a wrong one was saved. Restoring saves the old
  // content as a new version, which the devices take over like any other change.
  ["GET", "/api/scenes/:id/versions", ({ d, res }, id) => json(res, 200, { current: d.db.scenes(id)?.version ?? 0, versions: d.db.sceneVersions(id) })],
  ["GET", "/api/scenes/:id/versions/:version", ({ d, res }, id, v) => json(res, 200, version(d, id, v))],
  ["POST", "/api/scenes/:id/versions/:version/restore", ({ d, res }, id, v) => {
    const old = version(d, id, v);
    const next = d.db.putScenes(id, old.scenes);
    json(res, 200, { version: next.version, updated_at: next.updated_at, restored: old.version });
  }],
];

const version = (d: ApiDeps, id: string, v: string) => need(/^\d+$/.test(v) ? d.db.sceneVersion(id, Number(v)) : undefined);
