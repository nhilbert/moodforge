// The library: its files, their labels, and what is known about how they were used.

import { extname } from "node:path";
import {
  INTENSITIES, isIntensity, isMusicMood, isSoundCategory, MAX_UPLOAD, MUSIC_MOODS, SOUND_CATEGORIES, type Asset, type AssetAnswer, type AssetKind, type AssetLink, type AssetsAnswer, type MoodTagsAnswer,
  type MusicPromptAnswer, type PlaysAnswer, type UploadAnswer, type Vocals,
} from "@moodforge/domain";
import { json, readBody, readJson } from "../http/body";
import { HttpError, need } from "../http/errors";
import { assetPatch, KINDS, parseMusicPrompt, VOCALS } from "../http/parse";
import type { ApiDeps, Route } from "../http/routes";
import { audioFormat } from "../store/types";

/** Where to fetch a file, for an hour. */
function link(d: ApiDeps, a: Asset): AssetLink {
  const expires_in = 3600;
  return { url: d.lib.url(a, expires_in), expires_in, sha256: a.sha256, format: a.format };
}

/** By content: the browser keeps its own ids for downloaded files and knows others only from the synced scenes. */
const bySha = (d: ApiDeps, sha: string) => need(/^[0-9a-f]{64}$/.test(sha) ? d.db.assetBySha(sha) : undefined);

export const libraryRoutes: Route[] = [
  ["GET", "/api/vocabulary", ({ res }) =>
    json(res, 200, { categories: SOUND_CATEGORIES.map(({ id, label, ucs }) => ({ id, label, ucs })), moods: MUSIC_MOODS, intensities: INTENSITIES })],
  ["GET", "/api/assets", ({ d, res, url }) => {
    // Asked before a file from the GM's computer is added: is this content in the library already?
    // An empty list is the answer "no" (whatever its status, a file is listed: the browser decides what a deleted one means).
    const sha = url.searchParams.get("sha256");
    if (sha !== null) return json<AssetsAnswer>(res, 200, { assets: [d.db.assetBySha(sha.toLowerCase())].filter((a) => !!a) });
    json<AssetsAnswer>(res, 200, { assets: d.db.assets({ kind: url.searchParams.get("kind") ?? undefined, status: url.searchParams.get("status") ?? undefined }) });
  }],
  ["POST", "/api/assets", async ({ d, req, res, url }) => {
    const q = url.searchParams;
    const kind = q.get("kind") as AssetKind;
    if (!KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
    const name = q.get("filename") ?? "";
    // The first that names an audio format: a file called "Night at sea" or "take.final" may still say what it is.
    const said = [q.get("format") ?? "", extname(name), (req.headers["content-type"] ?? "").split("/")[1] ?? ""];
    if (!said.some(Boolean)) throw new HttpError(400, "format unknown: pass ?format= or ?filename=");
    const format = said.map(audioFormat).find(Boolean);
    if (!format) throw new HttpError(422, `The library takes audio files only (mp3, wav, ogg, opus, flac, m4a, aac, webm, aiff), not “${said.find(Boolean)}”.`);
    const body = await readBody(req, MAX_UPLOAD);
    if (!body.length) throw new HttpError(400, "empty body");
    const vocals = q.get("vocals") as Vocals | null;
    const { asset, duplicate } = await d.lib.ingest(body, format, {
      kind,
      source: "imported",
      title: q.get("title") || name.replace(/\.[^.]+$/, "") || "Imported",
      description: q.get("description") ?? undefined,
      tags: q.get("tags")?.split(",").map((t) => t.trim()).filter(Boolean),
      vocals: vocals && VOCALS.includes(vocals) ? vocals : undefined,
      category: isSoundCategory(q.get("category")) ? q.get("category")! : undefined,
      moods: q.get("moods")?.split(",").filter(isMusicMood),
      intensity: isIntensity(q.get("intensity")) ? (q.get("intensity") as "low" | "mid" | "high") : undefined,
      // A background is only offered for ambience-background requests when it is marked as a loop.
      loop: q.get("loop") === "true" ? true : undefined,
      provenance: { original_filename: name || undefined, rights: "user-supplied" },
    });
    json<UploadAnswer>(res, duplicate ? 200 : 201, { asset, duplicate });
  }],
  ["GET", "/api/assets/sha256/:sha/url", ({ d, res }, sha) => json<AssetLink>(res, 200, link(d, bySha(d, sha)))],
  ["PATCH", "/api/assets/sha256/:sha", async ({ d, req, res }, sha) => json<AssetAnswer>(res, 200, { asset: need(d.lib.update(bySha(d, sha).id, assetPatch(await readJson(req)))) })],
  ["GET", "/api/assets/:id", ({ d, res }, id) => json<AssetAnswer>(res, 200, { asset: need(d.db.asset(id)) })],
  ["PATCH", "/api/assets/:id", async ({ d, req, res }, id) => json<AssetAnswer>(res, 200, { asset: need(d.lib.update(id, assetPatch(await readJson(req)))) })],
  ["GET", "/api/assets/:id/url", ({ d, res }, id) => json<AssetLink>(res, 200, link(d, need(d.db.asset(id))))],
  // The planner's model turns a scene (a place) into a text-to-music prompt.
  ["POST", "/api/music-prompt", async ({ d, req, res }) => json<MusicPromptAnswer>(res, 200, { prompt: await d.music.prompt(parseMusicPrompt(await readJson(req))) })],
  ["POST", "/api/library/tag-moods", async ({ d, req, res }) => {
    // "extra" are files only a browser has (own imports); their moods are
    // returned, not stored.
    const b = ((await readJson(req)) ?? {}) as { extra?: unknown };
    const extra = Array.isArray(b.extra) ? b.extra.slice(0, 2000).filter((x): x is { key: string; text: string } =>
      !!x && typeof x.key === "string" && typeof x.text === "string" && !!x.text.trim()) : [];
    json<MoodTagsAnswer>(res, 200, await d.music.tagMoods(extra));
  }],
  ["POST", "/api/plays", async ({ d, req, res }) => {
    // The browser reports which files played in which session (by content hash).
    const b = (await readJson(req)) as { plays?: unknown };
    if (!Array.isArray(b?.plays)) throw new HttpError(400, "plays must be a list");
    let added = 0, unknown = 0;
    for (const p of b.plays.slice(0, 5000) as Record<string, unknown>[]) {
      const sid = typeof p?.session_id === "string" ? p.session_id : "";
      const at = typeof p?.at === "string" && !Number.isNaN(Date.parse(p.at)) ? new Date(p.at).toISOString() : new Date().toISOString();
      const a = typeof p?.sha256 === "string" ? d.db.assetBySha(p.sha256) : typeof p?.asset_id === "string" ? d.db.asset(p.asset_id) : undefined;
      if (!sid || !a) { unknown++; continue; }
      if (d.db.logPlay(a.id, sid, at)) added++;
    }
    json<PlaysAnswer>(res, 200, { added, unknown });
  }],
];
