// The library server (apps/server) as the app uses it: scenes, adventures, settings and online play
// here, the rest from api/. Every file ends up in this browser (api/files.ts), so live play never
// depends on the network.

import type {
  AdventureAnswer, OrderAnswer, AdventureProgress, AdventureSetting, AdventuresAnswer, AdventureView, CancelAnswer, DeletedAnswer,
  LiveStarted, LiveView, PlanStatus, PlaylistPatch, Scene, ScenesAnswer, ScenesRestored, ScenesSaved, SceneVersionsAnswer,
  ServerSettings, SettingsPatch, Usage,
} from "@moodforge/domain";
import { call, send } from "./api/client";
import { order } from "./api/orders";
import { ApiError } from "./errors";

export { ApiError, type ErrorCode } from "./errors";
export { at, checkServer, health, onServerState, serverHealth, serverState, serverUrl, setServerUrl, setToken, token, type ServerState } from "./api/client";
export { assetsOfKind, assetUrl, deletedAssets, download, fetchLibraryFile, fileUrl, keepServerCopy, labelServerCopy, serverCopy, shareWithServer, tagMusicMoods } from "./api/files";
export { musicPrompt, poll, preview, requestAndFetch, type Fetched } from "./api/orders";
export { syncPlays } from "./api/plays";
// The answers' types are shared with the server (packages/domain/src/api.ts).
export type { AdventureProgress, AdventureSummary, AdventureView, Health, ItemExtra, LivePass, LiveView, Preview, ScenesAnswer, ServerSettings, Usage } from "@moodforge/domain";

/** The scenes of an adventure as the server keeps them for every device. */
export const scenesDoc = {
  get: (key: string) => call<ScenesAnswer>(`/api/scenes/${key}`),
  /** Saves on top of version `base`. `conflict` carries the current document when another device saved in between. */
  async put(key: string, base: number, scenes: Scene[]): Promise<ScenesSaved | { conflict: ScenesAnswer }> {
    try {
      return await call<ScenesSaved>(`/api/scenes/${key}`, { method: "PUT", body: JSON.stringify({ base, scenes }) });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return { conflict: await call<ScenesAnswer>(`/api/scenes/${key}`) };
      throw e;
    }
  },
  /** The last versions, newest first. */
  versions: (key: string) => call<SceneVersionsAnswer>(`/api/scenes/${key}/versions`),
  /** Makes an earlier version the newest; use restoreScenes (store/kept.ts), which also brings it here. */
  restore: (key: string, version: number) => call<ScenesRestored>(`/api/scenes/${key}/versions/${version}/restore`, { method: "POST", body: "{}" }),
};

// ---------- adventures (prep view) ----------

/** Does the progress say anything `a` does not show yet? */
export function isNews(a: Pick<AdventureView, "planning" | "extras">, p: AdventureProgress): boolean {
  if (JSON.stringify(a.planning) !== JSON.stringify(p.planning)) return true;
  const ordered = Object.entries(a.extras).filter(([, x]) => x.progress);
  if (ordered.length !== Object.keys(p.items).length) return true;
  return ordered.some(([id, x]) => JSON.stringify({ ...x.progress, files: x.assets.length }) !== JSON.stringify(p.items[id]));
}

export const adventures = {
  list: () => call<AdventuresAnswer>("/api/adventures").then((r) => r.adventures),
  get: (id: string) => call<AdventureAnswer>(`/api/adventures/${id}`).then((r) => r.adventure),
  /**
   * The adventure for polling: undefined while nothing changed since `last`. That is asked in a small
   * answer; the whole adventure, with its text, comes only when there is news.
   */
  async news(last: AdventureView): Promise<AdventureView | undefined> {
    try {
      const p = await call<AdventureProgress>(`/api/adventures/${last.id}/progress`);
      if (!isNews(last, p)) return undefined;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e; // 404: an older server
    }
    return adventures.get(last.id);
  },
  async create(body: Blob | string, filename: string, name?: string): Promise<AdventureView> {
    // Sent as a file (Blob), not JSON, so a pasted text is not mistaken for a JSON body.
    const res = await send(`/api/adventures?filename=${encodeURIComponent(filename)}${name ? `&name=${encodeURIComponent(name)}` : ""}`, { method: "POST", body: typeof body === "string" ? new Blob([body], { type: "text/plain" }) : body }, 120_000);
    return ((await res.json()) as AdventureAnswer).adventure;
  },
  /** Keeps scenes built by hand on the server under `id`; asking again for the same id finds the set made before. */
  byHand: (id: string, name: string) => call<AdventureAnswer>("/api/adventures/by-hand", { method: "POST", body: JSON.stringify({ id, name }) }).then((r) => r.adventure),
  update: (id: string, patch: { name?: string; setting?: Partial<AdventureSetting> }) =>
    call<AdventureAnswer>(`/api/adventures/${id}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.adventure),
  /** Deletes it on the server; use deleteAdventure (store/kept.ts), which also clears it here. */
  remove: (id: string) => call<DeletedAnswer>(`/api/adventures/${id}`, { method: "DELETE" }),
  plan: (id: string) => call<AdventureAnswer>(`/api/adventures/${id}/plan`, { method: "POST", body: "{}" }).then((r) => r.adventure),
  /** Stops a running planning; the plan there was stays. */
  stopPlan: (id: string) => call<AdventureAnswer>(`/api/adventures/${id}/plan/cancel`, { method: "POST", body: "{}" }).then((r) => r.adventure),
  /** Back to the plan before the last planning, or forward again. */
  undoPlan: (id: string) => call<AdventureAnswer>(`/api/adventures/${id}/plan/undo`, { method: "POST", body: "{}" }).then((r) => r.adventure),
  generate: (id: string, items?: string[]) =>
    order<OrderAnswer>(`/api/adventures/${id}/generate`, { items })
      // An order from before had arrived without our knowing. Asked for again under a new key, the server
      // makes only what is neither there nor in the making.
      .then((r) => (r.repeated ? order<OrderAnswer>(`/api/adventures/${id}/generate`, { items }) : r)).then((r) => r.adventure),
  item: (id: string, item: string, patch: { status?: PlanStatus; prompt?: string; removed?: boolean; category?: string; mood?: string; checked?: boolean }) =>
    call<AdventureAnswer>(`/api/adventures/${id}/items/${item}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.adventure),
  /** Cancels what of this adventure still waits in the queue; running takes finish. */
  cancel: (id: string) => call<CancelAnswer>(`/api/adventures/${id}/cancel`, { method: "POST", body: "{}" }),
  take: (id: string, item: string) => order<OrderAnswer>(`/api/adventures/${id}/items/${item}/takes`, {}).then((r) => {
    // Only the GM knows whether this click meant the take from before or one more.
    if (r.repeated) throw new ApiError("The take asked for before had arrived at the server after all, so none was ordered now. It appears at its line in the plan. Press again for one more.", "repeated");
    return r.adventure;
  }),
  place: (id: string, place: string, patch: { mood?: string; removed?: false }) =>
    call<AdventureAnswer>(`/api/adventures/${id}/places/${place}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.adventure),
  /** A change to a place's playlist for one state; tracks as content hashes (see store/planMusic.ts). */
  music: (id: string, place: string, music: PlaylistPatch) =>
    call<AdventureAnswer>(`/api/adventures/${id}/places/${place}`, { method: "PATCH", body: JSON.stringify({ music }) }).then((r) => r.adventure),
};

// ---------- settings page ----------

export const settings = {
  get: () => call<ServerSettings>("/api/settings"),
  update: (patch: SettingsPatch) =>
    call<ServerSettings>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }),
  usage: () => call<Usage>("/api/usage"),
};

// ---------------------------------------------------------------- online play (live/online.ts)

export const live = {
  get: () => call<LiveView>("/api/live", {}),
  /** Goes online; the link stays the one from before unless newLink. */
  start: (newLink = false) => call<LiveStarted>("/api/live", { method: "POST", body: JSON.stringify({ new_link: newLink }) }),
  stop: () => call<LiveView>("/api/live/stop", { method: "POST" }),
};
