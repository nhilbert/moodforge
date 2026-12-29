// Who may ask: the bearer token, and without one only pages and programs on this computer. Also the
// headers every answer carries.

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const LOOPBACK_NAME = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/**
 * A server without a token trusts whoever reaches it, and every page open in the browser on this
 * computer reaches it. So it answers only what is addressed to this computer by its own name (a
 * foreign name that was made to point here is not), and calls from pages of this computer (the app
 * itself, the Vite dev server). Returns what is wrong, or undefined.
 */
export function notFromHere(req: IncomingMessage): string | undefined {
  const name = (origin: string) => (URL.canParse(origin) ? new URL(origin).hostname : "");
  const { host, origin } = req.headers;
  if (LOOPBACK_NAME.test(name(`http://${host ?? ""}`)) && (origin === undefined || LOOPBACK_NAME.test(name(origin)))) return undefined;
  return "This server has no token, so it only answers the app opened on the same computer (http://localhost). To reach it from elsewhere, set MOODFORGE_TOKEN on the server and enter it in Settings.";
}

/** Says in the log that wrong tokens are tried, without the token and at most twice a minute, however many come. */
export class WrongTokens {
  private more = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly log: (m: string) => void, private readonly everyMs = 60_000) {}

  seen(req: IncomingMessage) {
    if (this.timer) { this.more++; return; }
    // The proxy in front knows the caller; the header can be made up, so it is only shown.
    const via = String(req.headers["x-forwarded-for"] ?? "").replace(/[^\d.:a-fA-F, ]/g, "").slice(0, 100);
    this.log(`WARNING: a call with a wrong token was refused (from ${req.socket.remoteAddress ?? "?"}${via ? `, for ${via}` : ""})`);
    this.timer = setTimeout(() => {
      if (this.more) this.log(`WARNING: ${this.more} more call(s) with a wrong token in the last ${Math.round(this.everyMs / 1000)} s`);
      this.more = 0;
      this.timer = undefined;
    }, this.everyMs);
    this.timer.unref();
  }
}

/** Whether the request carries the token; a wrong one is noted. */
export function hasToken(req: IncomingMessage, token: string, wrong: WrongTokens): boolean {
  const h = req.headers.authorization;
  if (!h) return false;
  const got = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
  const want = Buffer.from(token);
  const ok = got.length === want.length && timingSafeEqual(got, want);
  if (!ok) wrong.seen(req);
  return ok;
}

/** On every answer: types are not guessed, and no address (a players' link) is passed on to other sites. */
export function commonHeaders(res: ServerResponse) {
  res.setHeader("x-content-type-options", "nosniff");
  // Not "no-referrer": with it browsers may send "Origin: null" for the app's own calls.
  res.setHeader("referrer-policy", "same-origin");
}

/**
 * What the app's pages may load: their own files, sound from memory (blob:), and the LiveKit server
 * for online play. Report-Only for now: a browser notes a breach in its console and blocks nothing.
 * An app that is set to another server's address breaks it; that has to be allowed for before the
 * policy is enforced.
 */
export function pagePolicy(livekitUrl?: string): string {
  const live = livekitUrl ? ` ${livekitUrl} ${livekitUrl.replace(/^ws/, "http")}` : "";
  return [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "font-src 'self' data:",
    "media-src 'self' blob: data:", `connect-src 'self' blob: data:${live}`, "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
  ].join("; ");
}
