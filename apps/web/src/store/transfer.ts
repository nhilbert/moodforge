// Moving files between this browser and the server library. Every download goes through
// `fetchFile`: it gives up when nothing arrives any more (not after a fixed time, so a large file on
// a slow line gets through), and hands out only the file that was asked for. Uploads likewise.

import { ApiError, mb, NO_ROOM } from "./errors";

/** Without a byte for this long, a transfer has stalled. */
const STALL_MS = 20_000;
/** After the last byte is sent the server still measures the file. */
const ANSWER_MS = 180_000;
/** The server takes no larger file (apps/server/src/api.ts). */
export const MAX_UPLOAD = 200 * 1024 * 1024;

/** Whether this page can hash at all: only one served securely (https, or localhost) can. */
export const canHash = () => !!globalThis.crypto?.subtle;

/** The content hash the server library names files by. */
export async function sha256(b: Blob): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", await b.arrayBuffer());
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Bytes this browser still has room for; undefined when it does not say. */
export async function freeRoom(): Promise<number | undefined> {
  try {
    const e = await navigator.storage.estimate();
    return e.quota === undefined || e.usage === undefined ? undefined : Math.max(0, e.quota - e.usage);
  } catch { return undefined; }
}

export interface Wanted {
  title: string;
  /** What the file must be; a page that cannot hash compares the size. */
  sha256?: string;
  bytes?: number;
  /** Ends the download (the file was deleted meanwhile). */
  signal?: AbortSignal;
  stallMs?: number;
}

export async function fetchFile(url: string, w: Wanted): Promise<Blob> {
  const failed = (why: string, code: ConstructorParameters<typeof ApiError>[1], status = 0) => new ApiError(`Downloading “${w.title}” failed: ${why}`, code, status);
  const room = w.bytes ? await freeRoom() : undefined;
  if (room !== undefined && room < w.bytes!) throw new ApiError(NO_ROOM, "full");

  const ctl = new AbortController();
  const stop = () => ctl.abort();
  if (w.signal?.aborted) stop();
  w.signal?.addEventListener("abort", stop);
  let stalled = false;
  const watch = () => setTimeout(() => { stalled = true; ctl.abort(); }, w.stallMs ?? STALL_MS);
  let timer = watch();
  const alive = () => { clearTimeout(timer); timer = watch(); };
  try {
    let res: Response, type: string;
    const parts: Uint8Array<ArrayBuffer>[] = [];
    try {
      res = await fetch(url, { signal: ctl.signal });
      alive();
      type = res.headers.get("content-type") ?? "";
      if (res.ok && !/html|json/.test(type) && res.body) {
        const r = res.body.getReader();
        for (;;) {
          const { done, value } = await r.read();
          if (done) break;
          alive();
          parts.push(value);
        }
      } else stop(); // the rest of an error page is of no use
    } catch {
      if (w.signal?.aborted) throw new ApiError(`“${w.title}” is no longer needed.`, "stopped");
      throw failed(stalled ? "nothing arrived any more. It can be tried again." : "the server cannot be reached.", "offline");
    }
    if (res.status === 404) throw failed("the server no longer has this file.", "not_found", 404);
    if (res.status === 403) throw failed("the link has expired. Try again.", "internal", 403);
    if (!res.ok) throw failed(`the server answered ${res.status}.`, res.status >= 500 ? "offline" : "internal", res.status);
    // An expired sign-in or a public Wi-Fi's start page answers with a page of its own.
    if (/html|json/.test(type)) throw failed("a web page came instead of the file. Your sign-in may have expired: reload the page.", "signin");
    const blob = new Blob(parts, { type });
    const wrong = !blob.size || (w.sha256 && canHash() ? (await sha256(blob)) !== w.sha256 : !!w.bytes && blob.size !== w.bytes);
    if (wrong) throw failed("what arrived is not the file it should be.", "damaged");
    return blob;
  } finally {
    clearTimeout(timer);
    w.signal?.removeEventListener("abort", stop);
  }
}

/** Refuses a file the server would not take, before it is sent. */
export function checkUploadSize(title: string, bytes: number) {
  if (bytes > MAX_UPLOAD) throw new ApiError(`“${title}” is too large for the server library (${mb(bytes)}, at most ${mb(MAX_UPLOAD)}).`, "too_large");
}

/** Sends a file and returns the answer. `progress` runs from 0 to 1. */
export function sendFile(url: string, body: Blob, headers: Record<string, string>, progress?: (part: number) => void): Promise<Response> {
  // fetch does not report how far an upload is, so a stalled one could not be told from a slow one.
  // Without XMLHttpRequest (tests) the size decides: about 200 kbit/s are the slowest line that counts.
  if (typeof XMLHttpRequest === "undefined") return fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(ANSWER_MS + Math.round(body.size / 25)) });
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout>;
    const watch = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => { rej(new DOMException("The upload stalled.", "TimeoutError")); x.abort(); }, ms); };
    x.open("POST", url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { watch(e.loaded < e.total ? STALL_MS * 2 : ANSWER_MS); if (e.total) progress?.(e.loaded / e.total); };
    x.upload.onload = () => watch(ANSWER_MS);
    x.onload = () => { clearTimeout(timer); res(new Response(x.responseText, { status: x.status, headers: { "content-type": x.getResponseHeader("content-type") ?? "" } })); };
    x.onerror = x.onabort = () => { clearTimeout(timer); rej(new TypeError("The upload was cut off.")); };
    watch(STALL_MS * 2);
    x.send(body);
  });
}
