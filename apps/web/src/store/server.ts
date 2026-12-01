// Client for the library server (apps/server): match before generate, request status,
// and download of finished assets into the browser's local library (OPFS), so live play
// never depends on the network.

import type { Asset, AssetKind, AssetRequestInput, RequestChoices, RequestPlan, RequestSpec } from "@moodforge/domain";
import type { Library } from "./library";
import * as db from "./db";

const TOKEN_KEY = "moodforge.server.token";

export interface Health { ok: boolean; storage: string; generator: boolean; auth: boolean }

export interface ServerRequest {
  id: string;
  status: "matched" | "queued" | "generating" | "ready" | "failed" | "proposed";
  spec: RequestSpec;
  asset_ids: string[];
  assets: Asset[];
  jobs: { status: string; error?: string }[];
  estimated_credits: number;
  error?: string;
}

export interface Preview {
  specs: { spec: RequestSpec; plan: RequestPlan }[];
  estimated_credits: number;
  budget: { cap: number; spent: number; reserved: number };
}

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

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const t = token();
  const res = await fetch(path, {
    ...init,
    headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(t ? { authorization: `Bearer ${t}` } : {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `server answered ${res.status}`);
  return body as T;
}

export async function health(): Promise<Health | null> {
  try {
    const res = await fetch("/api/health", { signal: AbortSignal.timeout(2000) });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    return (await res.json()) as Health;
  } catch {
    return null;
  }
}

export const preview = (input: AssetRequestInput, choices?: RequestChoices) =>
  call<Preview>("/api/match", { method: "POST", body: JSON.stringify({ ...input, choices }) });

/** Time-limited URL of a library file on the server (for listening before choosing). */
export const fileUrl = async (assetId: string) => (await call<{ url: string }>(`/api/assets/${assetId}/url`)).url;

const DONE = new Set(["matched", "ready", "failed", "proposed"]);

/**
 * Submit a request, wait until every part is finished, and copy the resulting files into the
 * local library. Files already stored locally (same sha256) are not downloaded again.
 */
export async function requestAndFetch(
  lib: Library, input: AssetRequestInput, progress: (text: string) => void, choices?: RequestChoices,
): Promise<Fetched[]> {
  const sub = await call<{ group_id: string; requests: ServerRequest[]; estimated_credits: number }>("/api/requests", {
    method: "POST", body: JSON.stringify({ ...input, choices }),
  });
  let reqs = sub.requests;
  const t0 = Date.now();
  while (!reqs.every((r) => DONE.has(r.status))) {
    const jobs = reqs.flatMap((r) => r.jobs);
    const done = jobs.filter((j) => j.status === "done").length;
    progress(`Generating ${done}/${jobs.length} · ${Math.round((Date.now() - t0) / 1000)} s`);
    await new Promise((r) => setTimeout(r, 1000));
    reqs = (await call<{ requests: ServerRequest[] }>(`/api/groups/${sub.group_id}`)).requests;
  }
  const out: Fetched[] = [];
  for (const r of reqs) {
    const assets: Asset[] = [];
    for (const a of r.assets) {
      progress(`Downloading ${a.title}`);
      assets.push(await download(lib, a));
    }
    out.push({ spec: r.spec, assets, error: r.error });
  }
  return out;
}

/** Copy one server asset into the browser library; returns the local asset. */
export async function download(lib: Library, a: Asset): Promise<Asset> {
  const local = lib.all().find((x) => x.sha256 && x.sha256 === a.sha256);
  if (local) return local;
  const { url } = await call<{ url: string }>(`/api/assets/${a.id}/url`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed (${res.status})`);
  const blob = await res.blob();
  return lib.add(blob, a.kind as AssetKind, a.title, a.source, {
    format: a.format, description: a.description, tags: a.tags, loop: a.loop, role: a.role,
    category: a.category, intensity: a.intensity, aliases: a.aliases,
    family_id: a.family_id, vocals: a.vocals, moods: a.moods, duration_ms: a.duration_ms,
    loudness_lufs: a.loudness_lufs, sha256: a.sha256,
  });
}

const SYNC_KEY = "moodforge.server.playsSyncedUntil";

/**
 * Reports which library files played in which session, so the server can count exposure
 * across evenings (music wear-out). Only files that came from the server (with a hash) count.
 */
export async function syncPlays(lib: Library): Promise<number> {
  let since = 0;
  try { since = Number(localStorage.getItem(SYNC_KEY)) || 0; } catch { /* private mode */ }
  const events = (await db.events.all()).filter((e) => e.at > since && e.event.type === "play");
  const plays = events.flatMap((e) => {
    const a = e.event.type === "play" ? lib.get(e.event.asset_id) : undefined;
    return a?.sha256 ? [{ sha256: a.sha256, session_id: e.session_id, at: new Date(e.at).toISOString() }] : [];
  });
  if (plays.length) await call("/api/plays", { method: "POST", body: JSON.stringify({ plays }) });
  const last = Math.max(since, ...events.map((e) => e.at));
  try { localStorage.setItem(SYNC_KEY, String(last)); } catch { /* private mode */ }
  return plays.length;
}
