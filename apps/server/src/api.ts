// HTTP API. JSON in and out; one bearer token for /api when configured.
// Files: GET /api/assets/:id/url returns a time-limited URL (S3 presigned, or /files/... locally).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import {
  isIntensity, isMusicMood, isSoundCategory, MUSIC_MOODS, INTENSITIES, SOUND_CATEGORIES,
  type Asset, type AssetKind, type AssetRequestInput, type GameState, type RequestChoices, type RequestPolicy, type Vocals,
} from "@moodforge/domain";
import type { Backup } from "./backup";
import { KeyReused, type Db, type ScenesDoc } from "./db";
import { BudgetError, type GenerationService } from "./generation";
import type { LibraryService } from "./library";
import { Conflict, InvalidUpload, NotFound, PlannerBudgetError, type AdventureService, type PlaylistPatch } from "./adventures";
import { contentTypeOf, StorageError } from "./store/types";
import { SettingsError, type ServerSettings } from "./settings";
import { isCode, LiveOff, NotLive, type LiveService } from "./live";

export interface ApiDeps {
  db: Db;
  lib: LibraryService;
  gen: GenerationService;
  adventures: AdventureService;
  settings: ServerSettings;
  live: LiveService;
  backup: Backup;
  token: string;
  /** What the settings page shows about the server: never key values, only whether they are set. */
  info: Record<string, unknown>;
  generatorReady: boolean;
  storageName: string;
  webDist?: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: ErrorCode) {
    super(message);
  }
}

/** Machine-readable reason in every error answer, so the app can offer the right way out. */
export type ErrorCode =
  | "bad_request" | "auth" | "budget" | "not_found" | "conflict" | "invalid_file" | "too_large"
  | "generator_off" | "live_off" | "storage" | "internal";

const CODE_BY_STATUS: Record<number, ErrorCode> = { 400: "bad_request", 401: "auth", 402: "budget", 403: "auth", 404: "not_found", 409: "conflict", 413: "too_large", 422: "invalid_file", 503: "generator_off" };

/** Status, code and message for any error thrown while handling a request. */
export function describeError(e: unknown): { status: number; body: { error: string; code: ErrorCode; needed?: number; left?: number } } {
  if (e instanceof HttpError) return { status: e.status, body: { error: e.message, code: e.code ?? CODE_BY_STATUS[e.status] ?? "bad_request" } };
  if (e instanceof SettingsError) return { status: 400, body: { error: e.message, code: "bad_request" } };
  if (e instanceof BudgetError) return { status: 402, body: { error: e.message, code: "budget", needed: e.needed, left: Math.max(0, e.left) } };
  if (e instanceof PlannerBudgetError) return { status: 402, body: { error: e.message, code: "budget" } };
  if (e instanceof NotFound) return { status: 404, body: { error: e.message, code: "not_found" } };
  if (e instanceof InvalidUpload) return { status: 422, body: { error: e.message, code: "invalid_file" } };
  if (e instanceof KeyReused) return { status: 409, body: { error: e.message, code: "conflict" } };
  if (e instanceof Conflict) return { status: 409, body: { error: e.message, code: "conflict" } };
  if (e instanceof NotLive) return { status: 404, body: { error: e.message, code: "not_found" } };
  if (e instanceof LiveOff) return { status: 503, body: { error: e.message, code: "live_off" } };
  if (e instanceof StorageError) return { status: 503, body: { error: e.message, code: "storage" } };
  return { status: 500, body: { error: "The server hit an unexpected error. The details are in the server log.", code: "internal" } };
}

const GENERATOR_OFF = "Sound generation is off on the server: ELEVENLABS_API_KEY is not set. Sounds already in the library can still be used.";

const KINDS: AssetKind[] = ["music", "stinger", "ambience_bed", "ambience_spot", "fx"];
const VOCALS: Vocals[] = ["none", "wordless", "lyrics"];
const STATES: GameState[] = ["normal", "fight", "success"];
const POLICIES: RequestPolicy[] = ["auto", "match_only", "generate"];
const MAX_UPLOAD = 200 * 1024 * 1024;

export function createApi(d: ApiDeps): Server {
  return createServer((req, res) => {
    handle(d, req, res).catch((e: unknown) => {
      const { status, body } = describeError(e);
      if (status === 500 || status === 503) console.error(e);
      if (!res.headersSent) json(res, status, body);
      else res.end();
    });
  });
}

async function handle(d: ApiDeps, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  const path = url.pathname;
  const m = req.method ?? "GET";

  // The app may run on another origin than the server (server address in settings). Auth is a
  // bearer header, not a cookie, so allowing any origin exposes nothing without the token.
  if (path.startsWith("/api/") || path.startsWith("/files/")) {
    res.setHeader("access-control-allow-origin", "*");
    if (m === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-methods": "GET, POST, PATCH, PUT, OPTIONS",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-max-age": "600",
      });
      return res.end();
    }
  }
  if (path.startsWith("/files/")) return serveFile(d, url, res);
  if (path === "/api/health") {
    // Open to anyone: whether something needs looking at, not what (GET /api/settings says that).
    return json(res, 200, {
      ok: true, storage: d.storageName, generator: d.generatorReady, auth: !!d.token, planner: d.adventures.plannerInfo,
      backup_late: d.backup.status().late, generation_paused: d.gen.paused,
    });
  }
  // Players (online play): no token, no sign-in. Only a live code gets a pass, and that pass can only listen.
  let lp: RegExpMatchArray | null;
  if (m === "GET" && (lp = path.match(/^\/api\/listen\/([^/]+)$/))) {
    res.setHeader("cache-control", "no-store");
    if (!isCode(lp[1])) throw new NotLive("This link is not live right now.");
    const pass = d.live.listen(lp[1], url.searchParams.get("name"));
    return json(res, 200, { url: pass.url, token: pass.token });
  }
  if (path.startsWith("/api/")) {
    if (d.token && !authorised(req, d.token)) throw new HttpError(401, d.token && req.headers.authorization ? "The server refuses this token. Check it in Settings." : "The server needs a token. Enter it in Settings.", "auth");
    return route(d, m, path, url, req, res);
  }
  if (d.webDist && m === "GET") return serveStatic(d.webDist, path, res);
  throw new HttpError(404, "not found");
}

async function route(d: ApiDeps, m: string, path: string, url: URL, req: IncomingMessage, res: ServerResponse) {
  let p: RegExpMatchArray | null;

  // Online play: the GM's side. POST /api/live goes online (body {new_link: true} for a new link).
  if (m === "GET" && path === "/api/live") return json(res, 200, d.live.view());
  if (m === "POST" && path === "/api/live") {
    const b = (await readJson(req).catch(() => ({}))) as { new_link?: unknown } | null;
    return json(res, 200, await d.live.start(b?.new_link === true));
  }
  if (m === "POST" && path === "/api/live/stop") return json(res, 200, await d.live.stop());

  if (m === "GET" && path === "/api/assets") {
    // Asked before a file from the GM's computer is added: is this content in the library already?
    // An empty list is the answer "no" (whatever its status, a file is listed: the browser decides what a deleted one means).
    const sha = url.searchParams.get("sha256");
    if (sha !== null) return json(res, 200, { assets: [d.db.assetBySha(sha.toLowerCase())].filter((a) => !!a) });
    return json(res, 200, { assets: d.db.assets({ kind: url.searchParams.get("kind") ?? undefined, status: url.searchParams.get("status") ?? undefined }) });
  }
  if (m === "POST" && path === "/api/assets") {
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
    return json(res, duplicate ? 200 : 201, { asset, duplicate });
  }
  if (m === "GET" && (p = path.match(/^\/api\/assets\/sha256\/([0-9a-f]{64})\/url$/))) {
    // A browser that knows a file only by its content (from the synced scenes) asks where to fetch it.
    const a = need(d.db.assetBySha(p[1]));
    const expires_in = 3600;
    return json(res, 200, { url: d.lib.url(a, expires_in), expires_in, sha256: a.sha256, format: a.format });
  }
  if (m === "PATCH" && (p = path.match(/^\/api\/assets\/sha256\/([0-9a-f]{64})$/))) {
    // The browser keeps its own ids for downloaded files; it finds the library copy by content.
    const a = need(d.db.assetBySha(p[1]));
    return json(res, 200, { asset: need(d.lib.update(a.id, assetPatch(await readJson(req)))) });
  }
  if ((p = path.match(/^\/api\/assets\/([\w-]+)$/))) {
    if (m === "GET") return json(res, 200, { asset: need(d.db.asset(p[1])) });
    if (m === "PATCH") return json(res, 200, { asset: need(d.lib.update(p[1], assetPatch(await readJson(req)))) });
  }
  if (m === "GET" && (p = path.match(/^\/api\/assets\/([\w-]+)\/url$/))) {
    const a = need(d.db.asset(p[1]));
    const expires_in = 3600;
    return json(res, 200, { url: d.lib.url(a, expires_in), expires_in, sha256: a.sha256, format: a.format });
  }

  // ---- scenes in step across devices ----
  // One document per adventure: the scenes as the game master made them, files named by content
  // hash. A save names the version it builds on; when another device saved in between, the answer
  // is 409 with the current document, and the browser merges and saves again.
  // The answer also carries the adventure's name as it is now (renamed with PATCH /api/adventures/:id),
  // so a device that syncs its scenes shows the name the others gave.
  if ((p = path.match(/^\/api\/scenes\/([\w-]+)$/))) {
    const id = p[1];
    const view = (x: ScenesDoc | undefined) => ({ version: x?.version ?? 0, updated_at: x?.updated_at ?? null, name: d.db.adventure(id)?.name, scenes: x?.scenes ?? null, assets: x ? referencedAssets(d, x.scenes) : [] });
    if (m === "GET") return json(res, 200, view(d.db.scenes(id)));
    if (m === "PUT") {
      const b = (await readJson(req)) as { base?: unknown; scenes?: unknown } | null;
      if (typeof b?.base !== "number" || !Array.isArray(b.scenes) || b.scenes.length > 500) throw new HttpError(400, "base (version number) and scenes (list) required");
      // Read, compare and write with no await in between: two saves that both build on one
      // version must not both succeed (the body of either may still be arriving while the other is handled).
      const doc = d.db.scenes(id);
      if ((doc?.version ?? 0) !== b.base) return json(res, 409, { error: "The scenes changed on another device.", code: "conflict", ...view(doc) });
      const next = d.db.putScenes(id, b.scenes);
      d.adventures.scenesSaved(id, doc?.scenes, next.scenes);
      return json(res, 200, { version: next.version, updated_at: next.updated_at });
    }
  }
  // The last versions of a document, for the day a wrong one was saved. Restoring saves the old
  // content as a new version, which the devices take over like any other change.
  if (m === "GET" && (p = path.match(/^\/api\/scenes\/([\w-]+)\/versions$/))) {
    return json(res, 200, { current: d.db.scenes(p[1])?.version ?? 0, versions: d.db.sceneVersions(p[1]) });
  }
  if ((p = path.match(/^\/api\/scenes\/([\w-]+)\/versions\/(\d+)(\/restore)?$/))) {
    const old = need(d.db.sceneVersion(p[1], Number(p[2])));
    if (m === "GET" && !p[3]) return json(res, 200, old);
    if (m === "POST" && p[3]) {
      const next = d.db.putScenes(p[1], old.scenes);
      return json(res, 200, { version: next.version, updated_at: next.updated_at, restored: old.version });
    }
  }

  // ---- settings page ----
  if (path === "/api/settings") {
    const server = () => ({ ...d.info, backup: d.backup.status(), queue: d.gen.status() });
    if (m === "GET") return json(res, 200, { ...d.settings.view(), server: server() });
    if (m === "PATCH") { const v = d.settings.update(((await readJson(req)) ?? {}) as Record<string, unknown>); return json(res, 200, { ...v, server: server() }); }
  }

  // ---- adventures (prep view) ----
  if (path === "/api/adventures") {
    if (m === "GET") return json(res, 200, { adventures: d.adventures.list() });
    if (m === "POST") {
      const body = await readBody(req, 50 * 1024 * 1024);
      if (!body.length) throw new HttpError(400, "empty body");
      const filename = url.searchParams.get("filename") || "adventure.txt";
      const rec = await d.adventures.create(body, filename, url.searchParams.get("name") ?? undefined);
      return json(res, 201, { adventure: d.adventures.view(rec.id) });
    }
  }
  // Scenes built by hand get a record of their own, so they are kept in step like an adventure's.
  // The browser names the id: asking again (an answer lost on the way) finds the set made before.
  if (m === "POST" && path === "/api/adventures/by-hand") {
    const b = (await readJson(req)) as { id?: unknown; name?: unknown } | null;
    if (typeof b?.id !== "string" || !/^[\w-]{8,64}$/.test(b.id)) throw new HttpError(400, "id (8 to 64 letters, digits, - or _) required");
    const { created } = d.adventures.createByHand(b.id, typeof b.name === "string" ? b.name : "");
    return json(res, created ? 201 : 200, { adventure: d.adventures.view(b.id) });
  }
  if ((p = path.match(/^\/api\/adventures\/([\w-]+)$/))) {
    if (m === "GET") return json(res, 200, { adventure: d.adventures.view(p[1]) });
    if (m === "PATCH") {
      const b = (await readJson(req)) as { name?: string; setting?: Record<string, unknown> };
      return json(res, 200, { adventure: d.adventures.update(p[1], { name: b?.name, setting: b?.setting }) });
    }
  }
  if (m === "GET" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/progress$/))) return json(res, 200, d.adventures.progress(p[1]));
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/plan$/))) {
    return json(res, 202, { adventure: d.adventures.startPlanning(p[1]) });
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/plan\/cancel$/))) {
    return json(res, 200, { adventure: await d.adventures.cancelPlanning(p[1]) });
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/plan\/undo$/))) {
    return json(res, 200, { adventure: d.adventures.undoPlan(p[1]) });
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/cancel$/))) {
    return json(res, 200, d.adventures.cancel(p[1]));
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/generate$/))) {
    const b = (await readJson(req)) as { items?: unknown; request_key?: unknown } | null;
    const items = Array.isArray(b?.items) ? b!.items.filter((x): x is string => typeof x === "string") : undefined;
    const view = d.adventures.view(p[1]);
    const needs = (items?.length ? items : Object.keys(view.extras)).some((i) => (view.extras[i]?.credits ?? 0) + (view.extras[i]?.opener_credits ?? 0) > 0);
    if (!d.generatorReady && needs) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    return json(res, 202, { adventure: d.adventures.generate(p[1], items, d.settings.budgetCreditsMonth, requestKey(b)) });
  }
  if ((p = path.match(/^\/api\/adventures\/([\w-]+)\/items\/([\w-]+)$/)) && m === "PATCH") {
    const b = (await readJson(req)) as Record<string, unknown>;
    return json(res, 200, {
      adventure: d.adventures.patchItem(p[1], p[2], {
        status: typeof b?.status === "string" ? (b.status as "library") : undefined,
        prompt: typeof b?.prompt === "string" ? b.prompt : undefined,
        label: typeof b?.label === "string" ? b.label : undefined,
        removed: typeof b?.removed === "boolean" ? b.removed : undefined,
        checked: b?.checked === true || undefined,
        category: typeof b?.category === "string" ? b.category : undefined,
        mood: typeof b?.mood === "string" ? b.mood : undefined,
      }),
    });
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/items\/([\w-]+)\/takes$/))) {
    if (!d.generatorReady) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    return json(res, 202, { adventure: d.adventures.anotherTake(p[1], p[2], requestKey(await readJson(req))) });
  }
  if ((p = path.match(/^\/api\/adventures\/([\w-]+)\/places\/([\w-]+)$/)) && m === "PATCH") {
    const b = (await readJson(req)) as Record<string, unknown>;
    return json(res, 200, { adventure: d.adventures.patchPlace(p[1], p[2], {
      mood: typeof b?.mood === "string" ? b.mood : undefined, name: typeof b?.name === "string" ? b.name : undefined, music: parsePlaylist(b?.music),
      removed: typeof b?.removed === "boolean" ? b.removed : undefined,
    }) });
  }

  if (m === "GET" && path === "/api/vocabulary") {
    return json(res, 200, { categories: SOUND_CATEGORIES.map(({ id, label, ucs }) => ({ id, label, ucs })), moods: MUSIC_MOODS, intensities: INTENSITIES });
  }
  if (m === "POST" && path === "/api/music-prompt") {
    // The planner's model turns a scene (a place) into a text-to-music prompt.
    const o = ((await readJson(req)) ?? {}) as Record<string, unknown>;
    const text = (v: unknown, k: string, max: number) => {
      if (v === undefined || v === null) return "";
      if (typeof v !== "string") throw new HttpError(400, `${k} must be text`);
      if (v.length > max) throw new HttpError(400, `${k} too long`);
      return v;
    };
    if (!STATES.includes(o.state as GameState)) throw new HttpError(400, `state must be one of ${STATES.join(", ")}`);
    if (o.kind !== undefined && o.kind !== "music" && o.kind !== "stinger") throw new HttpError(400, "kind must be music or stinger");
    if (o.mood !== undefined && !isMusicMood(o.mood)) throw new HttpError(400, `mood must be one of ${MUSIC_MOODS.join(", ")}`);
    if (o.intensity !== undefined && !isIntensity(o.intensity)) throw new HttpError(400, `intensity must be one of ${INTENSITIES.join(", ")}`);
    if (o.vocals !== undefined && !VOCALS.includes(o.vocals as Vocals)) throw new HttpError(400, `vocals must be one of ${VOCALS.join(", ")}`);
    const prompt = await d.adventures.musicPrompt({
      scene: text(o.scene, "scene", 200), summary: text(o.summary, "summary", 2000), draft: text(o.draft, "draft", 1000),
      state: o.state as GameState, kind: (o.kind as "music" | "stinger" | undefined) ?? "music",
      mood: o.mood as string | undefined, intensity: o.intensity as string | undefined, vocals: o.vocals as Vocals | undefined,
    });
    return json(res, 200, { prompt });
  }
  if (m === "POST" && path === "/api/library/tag-moods") {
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
    return json(res, 200, { tagged, untagged: untagged.length - tagged, extra: extraMoods, problem });
  }
  if (m === "POST" && path === "/api/match") {
    const b = await readJson(req);
    return json(res, 200, d.gen.preview(parseInput(b), parseChoices(b)));
  }
  if (m === "POST" && path === "/api/requests") {
    const b = await readJson(req);
    const input = parseInput(b);
    const choices = parseChoices(b);
    if (!d.generatorReady && input.policy !== "match_only") {
      const pre = d.gen.preview(input, choices);
      if (pre.specs.some((s) => s.plan.generate > 0)) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    }
    return json(res, 202, d.gen.submitOnce(requestKey(b), input, choices));
  }
  if (m === "POST" && path === "/api/plays") {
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
    return json(res, 200, { added, unknown });
  }
  if (m === "GET" && path === "/api/decisions") {
    return json(res, 200, { decisions: d.db.decisions(Math.min(5000, Number(url.searchParams.get("limit")) || 500)) });
  }
  if (m === "GET" && path === "/api/requests") {
    const limit = Math.min(200, Number(url.searchParams.get("limit")) || 50);
    return json(res, 200, { requests: d.db.recentRequests(limit).map((r) => d.gen.view(r.id)) });
  }
  if (m === "GET" && (p = path.match(/^\/api\/requests\/([\w-]+)$/))) return json(res, 200, { request: need(d.gen.view(p[1])) });
  if (m === "POST" && (p = path.match(/^\/api\/requests\/([\w-]+)\/takes$/))) {
    if (!d.generatorReady) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    return json(res, 202, { request: need(d.gen.addTake(p[1], requestKey(await readJson(req)))) });
  }
  if (m === "POST" && (p = path.match(/^\/api\/groups\/([\w-]+)\/cancel$/))) {
    if (!d.gen.group(p[1]).length) throw new HttpError(404, "not found");
    return json(res, 200, { cancelled: d.gen.cancel([p[1]]), requests: d.gen.group(p[1]) });
  }
  if (m === "GET" && (p = path.match(/^\/api\/groups\/([\w-]+)$/))) {
    const requests = d.gen.group(p[1]);
    if (!requests.length) throw new HttpError(404, "not found");
    return json(res, 200, { requests });
  }
  if (m === "GET" && path === "/api/jobs") {
    const s = url.searchParams.get("status");
    return json(res, 200, { jobs: d.db.jobs(s === "queued" || s === "running" || s === "storing" || s === "done" || s === "failed" ? s : undefined) });
  }
  if (m === "GET" && path === "/api/usage") {
    const month = url.searchParams.get("month") ?? new Date().toISOString().slice(0, 7);
    const u = d.db.usage(month);
    return json(res, 200, {
      month, ...u, cap: d.settings.budgetCreditsMonth, left: d.settings.budgetCreditsMonth ? d.settings.budgetCreditsMonth - u.spent - u.reserved : null,
      // The planner's model is paid in dollars, separately from ElevenLabs credits; this month only.
      planner: d.adventures.plannerUsage(),
    });
  }
  throw new HttpError(404, "not found");
}

/** The library's files a scenes document refers to (every 64-digit hash in it), so a browser can list and fetch what it lacks. */
function referencedAssets(d: ApiDeps, scenes: unknown): Asset[] {
  const shas = new Set(JSON.stringify(scenes).match(/"[0-9a-f]{64}"/g)?.map((s) => s.slice(1, -1)) ?? []);
  return [...shas].map((s) => d.db.assetBySha(s)).filter((a): a is Asset => !!a && a.status === "active");
}

/** A playlist change for a place: a state, lists of content hashes, shuffle or in order. */
function parsePlaylist(v: unknown): PlaylistPatch | undefined {
  if (v === undefined || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (!STATES.includes(o.state as GameState)) throw new HttpError(400, `music.state must be one of ${STATES.join(", ")}`);
  const shas = (x: unknown, k: string) => {
    if (x === undefined) return undefined;
    if (!Array.isArray(x) || x.length > 500 || !x.every((s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s))) throw new HttpError(400, `music.${k} must be a list of content hashes`);
    return x as string[];
  };
  if (o.mode !== undefined && o.mode !== "shuffle" && o.mode !== "sequence") throw new HttpError(400, "music.mode must be shuffle or sequence");
  return { state: o.state as GameState, add: shas(o.add, "add"), adopt: shas(o.adopt, "adopt"), remove: shas(o.remove, "remove"), order: shas(o.order, "order"), mode: o.mode as PlaylistPatch["mode"] };
}

/** The fields of an asset the API lets callers change; unknown or invalid values are dropped. */
function assetPatch(body: unknown): Parameters<LibraryService["update"]>[1] {
  const b = (body ?? {}) as Record<string, unknown>;
  const patch: Parameters<LibraryService["update"]>[1] = {};
  if (typeof b.title === "string") patch.title = b.title;
  if (typeof b.description === "string") patch.description = b.description;
  if (b.kind !== undefined) {
    if (!KINDS.includes(b.kind as AssetKind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
    patch.kind = b.kind as AssetKind;
  }
  if (Array.isArray(b.tags)) patch.tags = b.tags.filter((t): t is string => typeof t === "string");
  if (b.status === "active" || b.status === "rejected" || b.status === "archived") patch.status = b.status;
  if (VOCALS.includes(b.vocals as Vocals)) patch.vocals = b.vocals as Vocals;
  if (b.category !== undefined) {
    if (!isSoundCategory(b.category)) throw new HttpError(400, "unknown category; see GET /api/vocabulary");
    patch.category = b.category;
  }
  if (Array.isArray(b.moods)) patch.moods = b.moods.filter(isMusicMood);
  if (typeof b.loop === "boolean") patch.loop = b.loop;
  if (b.intensity !== undefined) patch.intensity = isIntensity(b.intensity) ? b.intensity : undefined;
  if (Array.isArray(b.aliases)) patch.aliases = b.aliases.filter((t): t is string => typeof t === "string").slice(0, 12);
  return patch;
}

/**
 * `request_key` of a call that costs money: the browser makes one per click, so a repeated call (an
 * answer that got lost, a second try) is recognised and buys nothing twice. Optional: older apps send none.
 */
function requestKey(b: unknown): string | undefined {
  const k = (b as { request_key?: unknown } | null)?.request_key;
  if (k === undefined || k === null) return undefined;
  if (typeof k !== "string" || !/^[\w-]{8,64}$/.test(k)) throw new HttpError(400, "request_key must be 8 to 64 letters, digits, - or _");
  return k;
}

function parseInput(b: unknown): AssetRequestInput {
  if (!b || typeof b !== "object") throw new HttpError(400, "JSON object expected");
  const o = b as Record<string, unknown>;
  if (!KINDS.includes(o.kind as AssetKind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
  if (typeof o.description !== "string" || !o.description.trim()) throw new HttpError(400, "description required");
  if (o.description.length > 1000) throw new HttpError(400, "description too long");
  const strs = (v: unknown, k: string) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new HttpError(400, `${k} must be a list of strings`);
    return v as string[];
  };
  const opt = <T>(v: unknown, allowed: T[], k: string): T | undefined => {
    if (v === undefined) return undefined;
    if (!allowed.includes(v as T)) throw new HttpError(400, `${k} must be one of ${allowed.join(", ")}`);
    return v as T;
  };
  const num = (v: unknown, k: string) => {
    if (v === undefined) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new HttpError(400, `${k} must be a positive number`);
    return v;
  };
  if (o.category !== undefined && !isSoundCategory(o.category)) throw new HttpError(400, "unknown category; see GET /api/vocabulary");
  if (o.mood !== undefined && !isMusicMood(o.mood)) throw new HttpError(400, `mood must be one of ${MUSIC_MOODS.join(", ")}`);
  return {
    kind: o.kind as AssetKind,
    category: o.category as string | undefined,
    mood: o.mood as string | undefined,
    intensity: opt(o.intensity, [...INTENSITIES], "intensity"),
    description: o.description,
    tags: strs(o.tags, "tags"),
    exclude: strs(o.exclude, "exclude"),
    vocals: opt(o.vocals, VOCALS, "vocals"),
    state: opt(o.state, STATES, "state"),
    policy: opt(o.policy, POLICIES, "policy"),
    duration_s: num(o.duration_s, "duration_s"),
    takes: num(o.takes, "takes"),
    loop: typeof o.loop === "boolean" ? o.loop : undefined,
    prompt: typeof o.prompt === "string" ? o.prompt.slice(0, 2000) : undefined,
    name: typeof o.name === "string" ? o.name.slice(0, 80) : undefined,
  };
}

function parseChoices(b: unknown): RequestChoices | undefined {
  const c = (b as { choices?: unknown })?.choices;
  if (c === undefined) return undefined;
  if (!c || typeof c !== "object" || Array.isArray(c)) throw new HttpError(400, "choices must be an object keyed by spec (fx, music, music:opener, ...)");
  const out: RequestChoices = {};
  for (const [k, v] of Object.entries(c as Record<string, unknown>)) {
    const o = v as { use?: unknown; generate?: unknown };
    if (!o || !Array.isArray(o.use) || !o.use.every((x) => typeof x === "string")) throw new HttpError(400, `choices.${k}.use must be a list of asset ids`);
    if (o.generate !== undefined && (typeof o.generate !== "number" || o.generate < 0)) throw new HttpError(400, `choices.${k}.generate must be a number`);
    out[k] = { use: o.use as string[], generate: o.generate as number | undefined };
  }
  return out;
}

async function serveFile(d: ApiDeps, url: URL, res: ServerResponse) {
  const key = decodeURIComponent(url.pathname.slice("/files/".length));
  if (!d.lib.signer.verify(key, url.searchParams.get("exp"), url.searchParams.get("sig"))) throw new HttpError(403, "link expired or invalid");
  const body = await d.lib.store.get(key);
  if (!body) throw new HttpError(404, "not found");
  res.writeHead(200, {
    "content-type": contentTypeOf(extname(key).slice(1)),
    "content-length": body.length,
    "cache-control": "private, max-age=3600",
  });
  res.end(body);
}

async function serveStatic(root: string, path: string, res: ServerResponse) {
  const base = resolve(root);
  let p = resolve(join(base, decodeURIComponent(path)));
  if (p !== base && !p.startsWith(base + sep)) throw new HttpError(404, "not found");
  const isFile = await stat(p).then((s) => s.isFile(), () => false);
  // The players' page has its own build under /listen/ (dist/listen): /listen/<code> is that page,
  // never the GM's app, which stays behind the sign-in.
  if (!isFile) p = path.startsWith("/listen/") ? join(base, "listen", "index.html") : join(base, "index.html");
  const body = await readFile(p);
  const type = ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" } as Record<string, string>)[extname(p)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "content-length": body.length });
  res.end(body);
}

function authorised(req: IncomingMessage, token: string): boolean {
  const h = req.headers.authorization ?? "";
  const got = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

function need<T>(v: T | undefined): T {
  if (v === undefined) throw new HttpError(404, "not found");
  return v;
}

function json(res: ServerResponse, status: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
  res.end(s);
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        rej(new HttpError(413, `The file is too large (limit ${Math.round(limit / 1024 / 1024)} MB).`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => res(Buffer.concat(chunks)));
    req.on("error", rej);
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const b = await readBody(req, 1024 * 1024);
  try {
    return JSON.parse(b.toString("utf8") || "null");
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}
