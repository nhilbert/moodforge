// Files and their labels between this browser and the server library: send, fetch, correct.

import type { Asset, AssetAnswer, AssetKind, AssetLink, AssetsAnswer, MoodTagsAnswer, UploadAnswer } from "@moodforge/domain";
import { ApiError } from "../errors";
import type { Library } from "../library";
import { checkUploadSize, fetchFile, sendFile } from "../transfer";
import { at, auth, call, checkServer, good } from "./client";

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

/** Time-limited URL of a library file on the server (for listening before choosing). */
export const fileUrl = async (assetId: string) => at((await call<AssetLink>(`/api/assets/${assetId}/url`)).url);

/** Server URL to listen to an asset that is not stored locally yet. */
export const assetUrl = (id: string) => call<AssetLink>(`/api/assets/${id}/url`).then((r) => at(r.url));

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
