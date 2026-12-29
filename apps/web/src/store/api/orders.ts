// Orders that generate, and so cost credits: made once however often they are asked for, followed
// until their takes are in this browser.

import type { Asset, AssetRequestInput, GameState, MusicPromptAnswer, Preview, RequestChoices, RequestSpec, RequestsAnswer, Submitted } from "@moodforge/domain";
import { newId } from "@moodforge/domain";
import { ApiError, codeOf } from "../errors";
import type { Library } from "../library";
import { call } from "./client";
import { download } from "./files";

export interface Fetched {
  spec: RequestSpec;
  /** Local assets (in the browser library) for this spec. */
  assets: Asset[];
  error?: string;
}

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
export async function order<T>(path: string, body: Record<string, unknown>, follow?: (r: T) => Promise<unknown>): Promise<T> {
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
