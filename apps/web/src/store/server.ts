// Client for the library server (apps/server): match before generate, request status,
// and download of finished assets into the browser's local library (OPFS), so live play
// never depends on the network.

import type {
  AdventureAnswer, OrderAnswer, AdventureProgress, AdventureSetting, ApiErrorBody, AdventuresAnswer, AdventureView, Asset, AssetAnswer, AssetKind, AssetLink, AssetRequestInput,
  AssetsAnswer, CancelAnswer, DeletedAnswer, GameState, Health, LiveStarted, LiveView, MoodTagsAnswer, MusicPromptAnswer, PlanStatus, PlaylistPatch, Preview,
  RequestChoices, RequestsAnswer, RequestSpec, Scene, ScenesAnswer, ScenesRestored, ScenesSaved, SceneVersionsAnswer, ServerSettings, SettingsPatch, Submitted, UploadAnswer, Usage,
} from "@moodforge/domain";
import { newId } from "@moodforge/domain";
import type { Library } from "./library";
import * as db from "./db";
import { ApiError, codeOf } from "./errors";
import { checkUploadSize, fetchFile, sendFile } from "./transfer";

export { ApiError, type ErrorCode } from "./errors";
// The answers' types are shared with the server (packages/domain/src/api.ts).
export type { AdventureProgress, AdventureSummary, AdventureView, Health, ItemExtra, LivePass, LiveView, Preview, ScenesAnswer, ServerSettings, Usage } from "@moodforge/domain";

const TOKEN_KEY = "moodforge.server.token";
const URL_KEY = "moodforge.server.url";

export interface Fetched {
  spec: RequestSpec;
  /** Local assets (in the browser library) for this spec. */
  assets: Asset[];
  error?: string;
}

export function token(): string {
  try { return localStorage.getItem(TOKEN_KEY) ?? ""; } catch { return ""; }
}
export function setToken(t: string) {
  try { localStorage.setItem(TOKEN_KEY, t.trim()); } catch { /* private mode */ }
}

/** Server address from the settings page; empty means the origin this app was loaded from. */
export function serverUrl(): string {
  try { return localStorage.getItem(URL_KEY) ?? ""; } catch { return ""; }
}
export function setServerUrl(u: string) {
  try { localStorage.setItem(URL_KEY, u.trim().replace(/\/+$/, "")); } catch { /* private mode */ }
}
/** Absolute or same-origin URL for a server path (also for the /files links the server returns). */
export const at = (path: string) => (/^https?:/.test(path) ? path : serverUrl() + path);

// ---------- the server's state, as every call finds it ----------

export type ServerState =
  | "checking" | "ok" | "offline"
  /** It answers, but wants a token or refuses the one given. */
  | "auth"
  /** The sign-in in front of it has expired. */
  | "signin";

let state: ServerState = "checking";
/** What the server said about itself last. */
let about: Health | null = null;
const watchers = new Set<() => void>();
export const serverState = () => state;
/** What the server can do; null when it cannot be used now, undefined before the first answer. */
export const serverHealth = (): Health | null | undefined => (state === "checking" ? undefined : state === "ok" ? about : null);
export const onServerState = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f); }; };

let recheck: ReturnType<typeof setTimeout> | undefined;
let waits = 0;
function found(next: ServerState) {
  // Nothing calls a server that is away: it is asked again after 5 seconds, then more rarely, up to once a minute.
  clearTimeout(recheck);
  if (next === "offline" && typeof document !== "undefined") recheck = setTimeout(() => void checkServer(), Math.min(60_000, 5000 * 2 ** waits++));
  if (next === "ok") waits = 0;
  // It works again: what it can do is asked anew, it may have been restarted with other settings.
  if (next === "ok" && !about) { void checkServer(); return; }
  if (state === next) return;
  state = next;
  if (next !== "ok") about = null;
  for (const f of [...watchers]) f();
}

const OFFLINE = "The library server cannot be reached. Is it running, and are the address and network right?";
const SIGN_IN = "Your sign-in to the server has expired. Reload the page to sign in again.";

/** Turns an answer that is not a good one into an ApiError. */
async function good(res: Response): Promise<Response> {
  const isJson = (res.headers.get("content-type") ?? "").includes("json");
  // The server itself answers in JSON only and never redirects: a page is somebody else's, asking to sign in.
  if (res.type === "opaqueredirect" || (res.ok && !isJson)) { found("signin"); throw new ApiError(SIGN_IN, "signin", res.status); }
  if (res.ok) { found("ok"); return res; }
  const body = isJson ? (await res.json().catch(() => null)) as Partial<ApiErrorBody> | null : null;
  if (!body?.error) {
    // No JSON: a proxy answered (dev server while the library server is down, or a gateway on the VPS).
    if (res.status === 413) throw new ApiError("The file is too large for the server.", "too_large", 413);
    if (res.status === 401 || res.status === 403) { found("signin"); throw new ApiError(SIGN_IN, "signin", res.status); }
    if (res.status >= 500) { found("offline"); throw new ApiError(OFFLINE, "offline", res.status); }
    throw new ApiError(`The server answered ${res.status}.`, "internal", res.status);
  }
  if (res.status === 401 || (res.status === 403 && body.code === "auth")) found("auth"); else found("ok");
  throw new ApiError(body.error, body.code ?? "internal", res.status);
}

const auth = (): Record<string, string> => { const t = token(); return t ? { authorization: `Bearer ${t}` } : {}; };

/** fetch with the token, turning network failures and error answers into ApiError. */
async function send(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(at(path), {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      // On the app's own server a redirect can only lead to a sign-in, also on another domain, where
      // following it would look like no connection. A server address given in the settings may redirect.
      ...(serverUrl() ? {} : { redirect: "manual" as const }),
      headers: { ...(typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...auth() },
    });
  } catch (e) {
    // Slow is not away: the check decides.
    if ((e as Error).name === "TimeoutError") { if (state === "ok") void checkServer(); throw new ApiError("The library server did not answer in time.", "offline"); }
    found("offline");
    throw new ApiError(OFFLINE, "offline");
  }
  return good(res);
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await (await send(path, init)).json()) as T;
}

/** Asks the server how it is and whether it accepts this browser. Null when it cannot be used (`serverState` says why). */
export async function checkServer(): Promise<Health | null> {
  let h: Health;
  try {
    const res = await fetch(at("/api/health"), { signal: AbortSignal.timeout(7000), headers: auth(), ...(serverUrl() ? {} : { redirect: "manual" as const }) });
    const isJson = (res.headers.get("content-type") ?? "").includes("json");
    // The server's own refusal: it has no token and this page is not on its computer. A proxy refuses with a page.
    if (res.status === 403 && isJson) { found("auth"); return null; }
    if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403 || (res.ok && !isJson)) { found("signin"); return null; }
    if (!res.ok) { found("offline"); return null; }
    h = (await res.json()) as Health;
  } catch { found("offline"); return null; }
  // Health answers anyone and says whether the token is right; an older server shows it with a call that needs it.
  if (h.auth && h.authorised !== true) {
    if (h.authorised === false) { found("auth"); return null; }
    try {
      const res = await fetch(at("/api/live"), { signal: AbortSignal.timeout(7000), headers: auth() });
      if (res.status === 401) { found("auth"); return null; }
    } catch { /* health answered a moment ago: the next call will tell */ }
  }
  const news = JSON.stringify(h) !== JSON.stringify(about);
  about = h;
  if (state === "ok" && news) for (const f of [...watchers]) f(); else found("ok");
  return h;
}

/** The server's word about itself, also when it refuses the token; null when nothing answers. */
export async function health(): Promise<Health | null> {
  try {
    const res = await fetch(at("/api/health"), { signal: AbortSignal.timeout(7000) });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    return (await res.json()) as Health;
  } catch {
    return null;
  }
}

// ---------- orders that cost something ----------

const ORDERS_KEY = "moodforge.orders.unclear";
/** How long the same order again counts as the same click tried again. */
const ORDER_MS = 60 * 60_000;
type Unclear = Record<string, { key: string; at: number }>;
const unclearOrders = (): Unclear => {
  try {
    const all = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? "{}") as Unclear;
    return Object.fromEntries(Object.entries(all).filter(([, o]) => Date.now() - o.at < ORDER_MS));
  } catch { return {}; }
};
const keepUnclear = (o: Unclear) => { try { localStorage.setItem(ORDERS_KEY, JSON.stringify(o)); } catch { /* private mode: remembered only by the server */ } };

/**
 * Posts something that generates, and so costs credits. Every click carries a key of its own
 * (`request_key`), and the server makes one order per key. When no answer comes back the order may
 * have arrived all the same: the key is remembered, also over a reload, and the same order asked for
 * again within the hour carries it again, so it is not made twice. `follow`: what waits for the
 * result; until it is here (the connection was lost, the page was reloaded) the same order finds this one.
 */
async function order<T>(path: string, body: Record<string, unknown>, follow?: (r: T) => Promise<unknown>): Promise<T> {
  const what = `${path} ${JSON.stringify(body)}`;
  const known = unclearOrders()[what];
  const request_key = known?.key ?? newId();
  const settle = (unclear: boolean) => {
    const all = unclearOrders();
    if (unclear) all[what] = { key: request_key, at: known?.at ?? Date.now() }; else delete all[what];
    keepUnclear(all);
  };
  let r: T;
  try {
    r = await call<T>(path, { method: "POST", body: JSON.stringify({ ...body, request_key }) });
  } catch (e) {
    settle(codeOf(e) === "offline" || (e instanceof ApiError ? e.status >= 500 : true));
    if (codeOf(e) !== "offline") throw e;
    throw new ApiError("No answer from the server: the order may have arrived all the same. Try again when the connection is back; the same order is not made or charged twice.", "unclear");
  }
  settle(!!follow);
  try { await follow?.(r); } catch (e) { if (codeOf(e) !== "offline") settle(false); throw e; }
  if (follow) settle(false);
  return r;
}

export const preview = (input: AssetRequestInput, choices?: RequestChoices) =>
  call<Preview>("/api/match", { method: "POST", body: JSON.stringify({ ...input, choices }) });

/** The server's planner model writes a text-to-music prompt for a scene (name and summary describe a place). */
export const musicPrompt = async (input: {
  scene: string; summary: string; state: GameState; kind?: "music" | "stinger"; mood?: string; intensity?: string; draft?: string;
}) => (await call<MusicPromptAnswer>("/api/music-prompt", { method: "POST", body: JSON.stringify(input) })).prompt;

/** Corrects the name or labels of the server's copy of a file, found by content; null when the server has no copy. */
export async function labelServerCopy(sha256: string, patch: Partial<Pick<Asset, "vocals" | "moods" | "title" | "status" | "kind" | "category" | "loop">>): Promise<Asset | null> {
  try {
    return (await call<AssetAnswer>(`/api/assets/sha256/${sha256}`, { method: "PATCH", body: JSON.stringify(patch) })).asset;
  } catch (e) {
    if (e instanceof ApiError && e.code === "not_found") return null;
    throw e;
  }
}

/**
 * Tags music without a mood: the server has its library tagged by the planner's model, then this
 * browser's copies take over the server's tags; files only this browser has are tagged by title.
 * Tracks with a mood keep it.
 */
export async function tagMusicMoods(lib: Library): Promise<{ server: number; local: number; left: number; problem?: string }> {
  const isMusic = (a: Asset) => a.kind === "music" || a.kind === "stinger";
  const serverAssets = async () => {
    const [m, s] = await Promise.all(["music", "stinger"].map((k) => call<AssetsAnswer>(`/api/assets?kind=${k}`)));
    return new Map([...m.assets, ...s.assets].filter((a) => a.sha256).map((a) => [a.sha256!, a]));
  };
  const before = await serverAssets();
  const untagged = () => lib.all().filter((a) => isMusic(a) && !a.moods?.length);
  const extra = untagged().filter((a) => !a.sha256 || !before.has(a.sha256)).map((a) => ({ key: a.id, text: a.description || a.title }));
  const r = await call<MoodTagsAnswer>("/api/library/tag-moods", {
    method: "POST", body: JSON.stringify({ extra }),
  });
  const after = await serverAssets();
  let local = 0;
  for (const a of untagged()) {
    const moods = (a.sha256 && after.get(a.sha256)?.moods) || (r.extra[a.id] ? [r.extra[a.id]] : undefined);
    if (moods?.length) { await lib.update({ ...a, moods }); local++; }
  }
  return { server: r.tagged, local, left: untagged().length, problem: r.problem };
}

/** The server library's assets of one kind (with their tags), for choosing what to download. */
export const assetsOfKind = async (kind: AssetKind) =>
  (await call<AssetsAnswer>(`/api/assets?kind=${kind}&status=active`)).assets;

/** Files marked deleted in the server library (kept in storage, so they can be restored). */
export const deletedAssets = async () => (await call<AssetsAnswer>("/api/assets?status=archived")).assets;

/** The server library's copy of a file, found by its content (whatever its status); null when the library does not have it. */
export const serverCopy = async (sha256: string): Promise<Asset | null> =>
  // Picked by hash from the answer: a server from before this question lists its whole library.
  (await call<AssetsAnswer>(`/api/assets?sha256=${sha256}`)).assets.find((a) => a.sha256 === sha256) ?? null;

/** Uploads in progress by local file: the scene edit, the plan and the sync may all ask for the same one. */
const sharing = new Map<string, Promise<Asset>>();

/**
 * Shares a file of this browser with the server library: uploads it (the server measures length and
 * loudness and keeps one copy per content), brings back a copy marked deleted there, and records the
 * server's content hash on the local file so both count as one. Returns the server's copy.
 */
export function shareWithServer(lib: Library, a: Asset, progress?: (part: number) => void): Promise<Asset> {
  const running = sharing.get(a.id);
  if (running) return running;
  const p = shareOnce(lib, a, progress).finally(() => sharing.delete(a.id));
  sharing.set(a.id, p);
  return p;
}

async function shareOnce(lib: Library, given: Asset, progress?: (part: number) => void): Promise<Asset> {
  // As it is now: labels may have changed, or an upload that just ended already gave it its hash.
  const a = lib.get(given.id) ?? given;
  const blob = await lib.blob(a.id);
  if (!blob) throw new ApiError(`“${a.title}” is missing from this browser's storage.`, "not_found");
  checkUploadSize(a.title, blob.size);
  const q = new URLSearchParams({ kind: a.kind, filename: `${a.title}.${a.format}`, title: a.title });
  if (a.description) q.set("description", a.description);
  if (a.tags?.length) q.set("tags", a.tags.join(","));
  if (a.moods?.length) q.set("moods", a.moods.join(","));
  if (a.vocals) q.set("vocals", a.vocals);
  if (a.category) q.set("category", a.category);
  if (a.intensity) q.set("intensity", a.intensity);
  // Uploaded as "ambience background (loops)": marked as a loop, or it is never offered as a background.
  if (a.loop || a.kind === "ambience_bed") q.set("loop", "true");
  let res: Response;
  try { res = await sendFile(at(`/api/assets?${q}`), blob, auth(), progress); }
  catch (e) {
    void checkServer();
    throw new ApiError(`Uploading “${a.title}” failed: ${(e as Error).name === "TimeoutError" ? "the connection stalled." : "the connection was cut off."}`, "offline");
  }
  await good(res);
  let server = ((await res.json()) as UploadAnswer).asset;
  if (server.status !== "active" && server.sha256) server = (await labelServerCopy(server.sha256, { status: "active" })) ?? server;
  // As it is now, again: labels changed during the upload stay, and a file deleted meanwhile stays deleted.
  const now = lib.get(a.id);
  if (now) await lib.update({
    ...now, sha256: server.sha256,
    duration_ms: now.duration_ms ?? server.duration_ms, loudness_lufs: now.loudness_lufs ?? server.loudness_lufs,
  });
  return server;
}

/** The file of a library asset, found by its content hash (the library's fetcher for files a browser only lists). */
export async function fetchLibraryFile(a: Asset, signal?: AbortSignal): Promise<Blob> {
  const { url } = await call<AssetLink>(`/api/assets/sha256/${a.sha256}/url`);
  return fetchFile(at(url), { title: a.title, sha256: a.sha256, bytes: a.bytes, signal });
}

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

/** Time-limited URL of a library file on the server (for listening before choosing). */
export const fileUrl = async (assetId: string) => at((await call<AssetLink>(`/api/assets/${assetId}/url`)).url);

const DONE = new Set(["matched", "ready", "failed", "proposed"]);

/**
 * Submit a request, wait until every part is finished, and copy the resulting files into the
 * local library. Files already stored locally (same sha256) are not downloaded again.
 */
export async function requestAndFetch(
  lib: Library, input: AssetRequestInput, progress: (text: string) => void, choices?: RequestChoices,
): Promise<Fetched[]> {
  const out: Fetched[] = [];
  await order<Submitted>("/api/requests", { ...input, choices }, (sub) => follow(lib, sub, progress, out));
  return out;
}

/** Waits for an order's takes and copies them into this browser. */
async function follow(lib: Library, sub: Submitted, progress: (text: string) => void, out: Fetched[]) {
  let reqs = sub.requests;
  const t0 = Date.now();
  while (!reqs.every((r) => DONE.has(r.status))) {
    const jobs = reqs.flatMap((r) => r.jobs);
    const done = jobs.filter((j) => j.status === "done").length;
    progress(`Generating ${done}/${jobs.length} · ${Math.round((Date.now() - t0) / 1000)} s`);
    await new Promise((r) => setTimeout(r, 1000));
    reqs = (await poll(() => call<RequestsAnswer>(`/api/groups/${sub.group_id}`), progress)).requests;
  }
  for (const r of reqs) {
    const assets: Asset[] = [];
    for (const a of r.assets) {
      progress(`Downloading ${a.title}`);
      assets.push(await download(lib, a));
    }
    out.push({ spec: r.spec, assets, error: r.error });
  }
}

/**
 * One polling step that survives short outages: generation goes on on the server, so a few
 * failed polls only pause the progress display. Gives up after about a minute.
 */
export async function poll<T>(f: () => Promise<T>, progress?: (text: string) => void): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) {
      if (!(e instanceof ApiError) || e.code !== "offline" || i >= 20) throw e;
      progress?.(`Lost the server; generation continues there. Reconnecting (${i + 1})…`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

/** Downloads in progress by content hash: two askers of the same file share one download (one stored copy). */
const downloading = new Map<string, Promise<Asset>>();

/** Copy one server asset into the browser library; returns the local asset. */
export function download(lib: Library, a: Asset): Promise<Asset> {
  if (!a.sha256) return downloadOnce(lib, a);
  const running = downloading.get(a.sha256);
  if (running) return running;
  const p = downloadOnce(lib, a).finally(() => downloading.delete(a.sha256!));
  downloading.set(a.sha256, p);
  return p;
}

async function downloadOnce(lib: Library, a: Asset): Promise<Asset> {
  const local = lib.all().find((x) => x.sha256 && x.sha256 === a.sha256);
  if (local) {
    // Listed from the synced scenes but not fetched yet: fetch it now, this caller wants the file.
    if (local.remote && !(await lib.blob(local.id))) {
      const why = lib.why(local.id);
      throw new ApiError(why?.text ?? `Downloading “${a.title}” failed: the server cannot be reached.`, why?.code ?? "offline");
    }
    return lib.get(local.id) ?? local;
  }
  const { url } = await call<AssetLink>(`/api/assets/${a.id}/url`);
  return keepServerCopy(lib, a, await fetchFile(at(url), { title: a.title, sha256: a.sha256, bytes: a.bytes }));
}

/** Stores a file as this browser's copy of a server library file: same name, labels and content hash. */
export function keepServerCopy(lib: Library, a: Asset, blob: Blob): Promise<Asset> {
  return lib.add(blob, a.kind as AssetKind, a.title, a.source, {
    format: a.format, description: a.description, tags: a.tags, loop: a.loop, role: a.role,
    category: a.category, intensity: a.intensity, aliases: a.aliases,
    family_id: a.family_id, vocals: a.vocals, moods: a.moods, duration_ms: a.duration_ms,
    loudness_lufs: a.loudness_lufs, sha256: a.sha256,
  });
}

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

/** Server URL to listen to an asset that is not stored locally yet. */
export const assetUrl = (id: string) => call<AssetLink>(`/api/assets/${id}/url`).then((r) => at(r.url));

const SYNC_KEY = "moodforge.server.playsSyncedUntil";
const PENDING_KEY = "moodforge.server.playsPending";
const DAY = 24 * 60 * 60_000;

/**
 * Reports which library files played in which session, so the server can count exposure across
 * evenings (music wear-out). Goes with the scene sync. A play of a file the server does not have yet
 * waits until the file is there; plays that are sent are dropped here after half a year.
 */
export async function syncPlays(lib: Library): Promise<number> {
  let since = 0;
  let pending = new Set<string>();
  try {
    since = Number(localStorage.getItem(SYNC_KEY)) || 0;
    pending = new Set(JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]") as string[]);
  } catch { /* private mode */ }
  const all = (await db.events.all()).filter((e) => e.event.type === "play");
  const events = all.filter((e) => e.at > since || pending.has(e.id));
  const wait: string[] = [];
  const plays = events.flatMap((e) => {
    const a = e.event.type === "play" ? lib.get(e.event.asset_id) : undefined;
    if (a?.sha256) return [{ sha256: a.sha256, session_id: e.session_id, at: new Date(e.at).toISOString() }];
    // Test tones never go to the server, and a deleted file has nothing left to report.
    if (a && a.source !== "test_tone" && Date.now() - e.at < 120 * DAY) wait.push(e.id);
    return [];
  });
  // The server takes 5000 in one call, and no body over 1 MB.
  for (let i = 0; i < plays.length; i += 4000) await call("/api/plays", { method: "POST", body: JSON.stringify({ plays: plays.slice(i, i + 4000) }) });
  try {
    localStorage.setItem(SYNC_KEY, String(events.reduce((m, e) => Math.max(m, e.at), since)));
    localStorage.setItem(PENDING_KEY, JSON.stringify(wait));
  } catch { /* private mode */ }
  const old = all.filter((e) => e.at < Date.now() - 180 * DAY && !wait.includes(e.id));
  if (old.length) await db.events.delete(old.map((e) => e.id));
  return plays.length;
}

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
