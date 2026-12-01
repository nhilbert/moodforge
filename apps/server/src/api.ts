// HTTP API. JSON in and out; one bearer token for /api when configured.
// Files: GET /api/assets/:id/url returns a time-limited URL (S3 presigned, or /files/... locally).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import type { AssetKind, AssetRequestInput, GameState, RequestPolicy, Vocals } from "@moodforge/domain";
import type { Db } from "./db";
import { BudgetError, type GenerationService } from "./generation";
import type { LibraryService } from "./library";
import { Conflict, NotFound, type AdventureService } from "./adventures";
import { LocalStore } from "./store/local";
import { contentTypeOf } from "./store/types";

export interface ApiDeps {
  db: Db;
  lib: LibraryService;
  gen: GenerationService;
  adventures: AdventureService;
  token: string;
  budgetCreditsMonth: number;
  generatorReady: boolean;
  storageName: string;
  webDist?: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const KINDS: AssetKind[] = ["music", "stinger", "ambience_bed", "ambience_spot", "fx"];
const VOCALS: Vocals[] = ["none", "wordless", "lyrics"];
const STATES: GameState[] = ["normal", "fight", "success"];
const POLICIES: RequestPolicy[] = ["auto", "match_only", "generate"];
const MAX_UPLOAD = 200 * 1024 * 1024;

export function createApi(d: ApiDeps): Server {
  return createServer((req, res) => {
    handle(d, req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : e instanceof BudgetError ? 402 : e instanceof NotFound ? 404 : e instanceof Conflict ? 409 : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) json(res, status, { error: status === 500 ? "internal error" : (e as Error).message });
      else res.end();
    });
  });
}

async function handle(d: ApiDeps, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  const path = url.pathname;
  const m = req.method ?? "GET";

  if (path.startsWith("/files/")) return serveFile(d, url, res);
  if (path === "/api/health") {
    return json(res, 200, { ok: true, storage: d.storageName, generator: d.generatorReady, auth: !!d.token, planner: d.adventures.plannerInfo });
  }
  if (path.startsWith("/api/")) {
    if (d.token && !authorised(req, d.token)) throw new HttpError(401, "missing or wrong token");
    return route(d, m, path, url, req, res);
  }
  if (d.webDist && m === "GET") return serveStatic(d.webDist, path, res);
  throw new HttpError(404, "not found");
}

async function route(d: ApiDeps, m: string, path: string, url: URL, req: IncomingMessage, res: ServerResponse) {
  let p: RegExpMatchArray | null;

  if (m === "GET" && path === "/api/assets") {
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
      provenance: { original_filename: name || undefined, rights: "user-supplied" },
    });
    return json(res, duplicate ? 200 : 201, { asset, duplicate });
  }
  if ((p = path.match(/^\/api\/assets\/([\w-]+)$/))) {
    if (m === "GET") return json(res, 200, { asset: need(d.db.asset(p[1])) });
    if (m === "PATCH") {
      const b = (await readJson(req)) as Record<string, unknown>;
      const patch: Parameters<LibraryService["update"]>[1] = {};
      if (typeof b.title === "string") patch.title = b.title;
      if (typeof b.description === "string") patch.description = b.description;
      if (Array.isArray(b.tags)) patch.tags = b.tags.filter((t): t is string => typeof t === "string");
      if (b.status === "active" || b.status === "rejected" || b.status === "archived") patch.status = b.status;
      if (VOCALS.includes(b.vocals as Vocals)) patch.vocals = b.vocals as Vocals;
      return json(res, 200, { asset: need(d.lib.update(p[1], patch)) });
    }
  }
  if (m === "GET" && (p = path.match(/^\/api\/assets\/([\w-]+)\/url$/))) {
    const a = need(d.db.asset(p[1]));
    const expires_in = 3600;
    return json(res, 200, { url: await d.lib.url(a, expires_in), expires_in, sha256: a.sha256, format: a.format });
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
  if ((p = path.match(/^\/api\/adventures\/([\w-]+)$/))) {
    if (m === "GET") return json(res, 200, { adventure: d.adventures.view(p[1]) });
    if (m === "PATCH") {
      const b = (await readJson(req)) as { name?: string; setting?: Record<string, unknown> };
      return json(res, 200, { adventure: d.adventures.update(p[1], { name: b?.name, setting: b?.setting }) });
    }
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/plan$/))) {
    return json(res, 202, { adventure: d.adventures.startPlanning(p[1]) });
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/generate$/))) {
    const b = (await readJson(req)) as { items?: unknown } | null;
    const items = Array.isArray(b?.items) ? b!.items.filter((x): x is string => typeof x === "string") : undefined;
    const view = d.adventures.view(p[1]);
    const needs = (items?.length ? items : Object.keys(view.extras)).some((i) => (view.extras[i]?.credits ?? 0) > 0);
    if (!d.generatorReady && needs) throw new HttpError(503, "generation is not configured: set ELEVENLABS_API_KEY");
    return json(res, 202, { adventure: d.adventures.generate(p[1], items, d.budgetCreditsMonth) });
  }
  if ((p = path.match(/^\/api\/adventures\/([\w-]+)\/items\/([\w-]+)$/)) && m === "PATCH") {
    const b = (await readJson(req)) as Record<string, unknown>;
    return json(res, 200, {
      adventure: d.adventures.patchItem(p[1], p[2], {
        status: typeof b?.status === "string" ? (b.status as "library") : undefined,
        prompt: typeof b?.prompt === "string" ? b.prompt : undefined,
        label: typeof b?.label === "string" ? b.label : undefined,
        removed: typeof b?.removed === "boolean" ? b.removed : undefined,
      }),
    });
  }
  if (m === "POST" && (p = path.match(/^\/api\/adventures\/([\w-]+)\/items\/([\w-]+)\/takes$/))) {
    if (!d.generatorReady) throw new HttpError(503, "generation is not configured: set ELEVENLABS_API_KEY");
    return json(res, 202, { adventure: d.adventures.anotherTake(p[1], p[2]) });
  }
  if ((p = path.match(/^\/api\/adventures\/([\w-]+)\/places\/([\w-]+)$/)) && m === "PATCH") {
    const b = (await readJson(req)) as Record<string, unknown>;
    return json(res, 200, { adventure: d.adventures.patchPlace(p[1], p[2], { mood: typeof b?.mood === "string" ? b.mood : undefined, name: typeof b?.name === "string" ? b.name : undefined }) });
  }

  if (m === "POST" && path === "/api/match") {
    return json(res, 200, d.gen.preview(parseInput(await readJson(req))));
  }
  if (m === "POST" && path === "/api/requests") {
    const input = parseInput(await readJson(req));
    if (!d.generatorReady && input.policy !== "match_only") {
      const pre = d.gen.preview(input);
      if (pre.specs.some((s) => s.plan.generate > 0)) throw new HttpError(503, "generation is not configured: set ELEVENLABS_API_KEY");
    }
    return json(res, 202, d.gen.submit(input));
  }
  if (m === "GET" && path === "/api/requests") {
    const limit = Math.min(200, Number(url.searchParams.get("limit")) || 50);
    return json(res, 200, { requests: d.db.recentRequests(limit).map((r) => d.gen.view(r.id)) });
  }
  if (m === "GET" && (p = path.match(/^\/api\/requests\/([\w-]+)$/))) return json(res, 200, { request: need(d.gen.view(p[1])) });
  if (m === "POST" && (p = path.match(/^\/api\/requests\/([\w-]+)\/takes$/))) {
    if (!d.generatorReady) throw new HttpError(503, "generation is not configured: set ELEVENLABS_API_KEY");
    return json(res, 202, { request: need(d.gen.addTake(p[1])) });
  }
  if (m === "GET" && (p = path.match(/^\/api\/groups\/([\w-]+)$/))) {
    const requests = d.gen.group(p[1]);
    if (!requests.length) throw new HttpError(404, "not found");
    return json(res, 200, { requests });
  }
  if (m === "GET" && path === "/api/jobs") {
    const s = url.searchParams.get("status");
    return json(res, 200, { jobs: d.db.jobs(s === "queued" || s === "running" || s === "done" || s === "failed" ? s : undefined) });
  }
  if (m === "GET" && path === "/api/usage") {
    const month = url.searchParams.get("month") ?? new Date().toISOString().slice(0, 7);
    const u = d.db.usage(month);
    return json(res, 200, { month, ...u, cap: d.budgetCreditsMonth, left: d.budgetCreditsMonth ? d.budgetCreditsMonth - u.spent - u.reserved : null });
  }
  throw new HttpError(404, "not found");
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
  return {
    kind: o.kind as AssetKind,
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
  };
}

async function serveFile(d: ApiDeps, url: URL, res: ServerResponse) {
  const store = d.lib.store;
  if (!(store instanceof LocalStore)) throw new HttpError(404, "not found");
  const key = decodeURIComponent(url.pathname.slice("/files/".length));
  if (!store.verify(key, url.searchParams.get("exp"), url.searchParams.get("sig"))) throw new HttpError(403, "link expired or invalid");
  const body = await store.get(key);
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
  if (!isFile) p = join(base, "index.html"); // single-page app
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
        rej(new HttpError(413, "too large"));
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
