// The one way to the library server: address and token, every call, and the server's state as the
// calls find it.

import type { ApiErrorBody, Health } from "@moodforge/domain";
import { ApiError } from "../errors";

const TOKEN_KEY = "moodforge.server.token";
const URL_KEY = "moodforge.server.url";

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
export async function good(res: Response): Promise<Response> {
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

export const auth = (): Record<string, string> => { const t = token(); return t ? { authorization: `Bearer ${t}` } : {}; };

/** fetch with the token, turning network failures and error answers into ApiError. */
export async function send(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> {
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

export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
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
