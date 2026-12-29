// Scenes in step across devices. One document per adventure: the scenes as the game master made
// them, files named by content hash. A save names the version it builds on; when another device
// saved in between, the answer is 409 with the current document, and the browser merges and saves
// again. The answer also carries the adventure's name as it is now (renamed with PATCH
// /api/adventures/:id), so a device that syncs its scenes shows the name the others gave.

import type { ApiErrorBody, ScenesAnswer, ScenesRestored, ScenesSaved, SceneVersionsAnswer } from "@moodforge/domain";
import { json, readJson } from "../http/body";
import { HttpError } from "../http/errors";
import type { Route } from "../http/routes";

export const scenesRoutes: Route[] = [
  ["GET", "/api/scenes/:id", ({ d, res }, id) => json<ScenesAnswer>(res, 200, d.scenes.view(id))],
  ["PUT", "/api/scenes/:id", async ({ d, req, res }, id) => {
    const b = (await readJson(req)) as { base?: unknown; scenes?: unknown } | null;
    if (typeof b?.base !== "number" || !Array.isArray(b.scenes) || b.scenes.length > 500) throw new HttpError(400, "base (version number) and scenes (list) required");
    const r = d.scenes.save(id, b.base, b.scenes);
    if (r.conflict) return json<ApiErrorBody & ScenesAnswer>(res, 409, { error: "The scenes changed on another device.", code: "conflict", ...r.conflict });
    json<ScenesSaved>(res, 200, r.saved);
  }],
  // The last versions of a document, for the day a wrong one was saved.
  ["GET", "/api/scenes/:id/versions", ({ d, res }, id) => json<SceneVersionsAnswer>(res, 200, d.scenes.versions(id))],
  ["GET", "/api/scenes/:id/versions/:version", ({ d, res }, id, v) => json(res, 200, d.scenes.version(id, Number(v)))],
  ["POST", "/api/scenes/:id/versions/:version/restore", ({ d, res }, id, v) => json<ScenesRestored>(res, 200, d.scenes.restore(id, Number(v)))],
];
