// The library: its files, their labels, and what is known about how they were used.

import { extname } from "node:path";
import { INTENSITIES, isIntensity, isMusicMood, isSoundCategory, MUSIC_MOODS, SOUND_CATEGORIES, type Asset, type AssetKind, type Vocals } from "@moodforge/domain";
import { json, readBody, readJson } from "../http/body";
import { HttpError, need } from "../http/errors";
import { assetPatch, KINDS, parseMusicPrompt, VOCALS } from "../http/parse";
import type { ApiDeps, Route } from "../http/routes";

const MAX_UPLOAD = 200 * 1024 * 1024;

/** Where to fetch a file, for an hour. */
function link(d: ApiDeps, a: Asset) {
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
    if (sha !== null) return json(res, 200, { assets: [d.db.assetBySha(sha.toLowerCase())].filter((a) => !!a) });
    json(res, 200, { assets: d.db.assets({ kind: url.searchParams.get("kind") ?? undefined, status: url.searchParams.get("status") ?? undefined }) });
  }],
  ["POST", "/api/assets", async ({ d, req, res, url }) => {
    const q = url.searchParams;
    const kind = q.get("kind") as AssetKind;
    if (!KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
    const name = q.get("filename") ?? "";
    const format = (q.get("format") || extname(name).slice(1) || (req.headers["content-type"] ?? "").split("/")[1] || "").toLowerCase();
    if (!format) throw new HttpError(400, "format unknown: pass ?format= or ?filename=");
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
    json(res, duplicate ? 200 : 201, { asset, duplicate });
  }],
  ["GET", "/api/assets/sha256/:sha/url", ({ d, res }, sha) => json(res, 200, link(d, bySha(d, sha)))],
  ["PATCH", "/api/assets/sha256/:sha", async ({ d, req, res }, sha) => json(res, 200, { asset: need(d.lib.update(bySha(d, sha).id, assetPatch(await readJson(req)))) })],
  ["GET", "/api/assets/:id", ({ d, res }, id) => json(res, 200, { asset: need(d.db.asset(id)) })],
  ["PATCH", "/api/assets/:id", async ({ d, req, res }, id) => json(res, 200, { asset: need(d.lib.update(id, assetPatch(await readJson(req)))) })],
  ["GET", "/api/assets/:id/url", ({ d, res }, id) => json(res, 200, link(d, need(d.db.asset(id))))],
  // The planner's model turns a scene (a place) into a text-to-music prompt.
  ["POST", "/api/music-prompt", async ({ d, req, res }) => json(res, 200, { prompt: await d.adventures.musicPrompt(parseMusicPrompt(await readJson(req))) })],
  ["POST", "/api/library/tag-moods", async ({ d, req, res }) => {
    // Music made before tracks carried a mood: the planner's model tags it from its prompt. Tracks
    // with a mood keep it. "extra" are files only a browser has (own imports); their moods are
    // returned, not stored.
    const b = ((await readJson(req)) ?? {}) as { extra?: unknown };
    const extra = Array.isArray(b.extra) ? b.extra.slice(0, 2000).filter((x): x is { key: string; text: string } =>
      !!x && typeof x.key === "string" && typeof x.text === "string" && !!x.text.trim()) : [];
    const untagged = d.db.assets().filter((a) => (a.kind === "music" || a.kind === "stinger") && a.status !== "rejected" && !a.moods?.length);
    const items = [
      ...untagged.map((a) => ({ key: `s:${a.id}`, text: a.description || a.title })),
      ...extra.map((x) => ({ key: `x:${x.key}`, text: x.text.slice(0, 400) })),
    ];
    const { moods: got, problem } = await d.adventures.musicMoods(items);
    let tagged = 0;
    for (const a of untagged) {
      const mood = got[`s:${a.id}`];
      if (mood && d.lib.update(a.id, { moods: [mood] })) tagged++;
    }
    const extraMoods = Object.fromEntries(extra.flatMap((x) => (got[`x:${x.key}`] ? [[x.key, got[`x:${x.key}`]]] : [])));
    json(res, 200, { tagged, untagged: untagged.length - tagged, extra: extraMoods, problem });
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
    json(res, 200, { added, unknown });
  }],
];
