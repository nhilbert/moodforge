// Files over HTTP: library files by signed link, and the built browser app.

import { readFile, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import type { LibraryService } from "../library";
import { contentTypeOf } from "../store/types";
import { HttpError } from "./errors";

/** An address with a broken escape (%zz) is the caller's mistake, not the server's. */
function decode(path: string): string {
  try { return decodeURIComponent(path); } catch { throw new HttpError(400, "invalid address"); }
}

export async function serveFile(lib: LibraryService, url: URL, res: ServerResponse) {
  const key = decode(url.pathname.slice("/files/".length));
  if (!lib.signer.verify(key, url.searchParams.get("exp"), url.searchParams.get("sig"))) throw new HttpError(403, "link expired or invalid");
  const body = await lib.store.get(key);
  if (!body) throw new HttpError(404, "not found");
  res.writeHead(200, {
    "content-type": contentTypeOf(extname(key).slice(1)),
    "content-length": body.length,
    "cache-control": "private, max-age=3600",
  });
  res.end(body);
}

export async function serveStatic(root: string, path: string, res: ServerResponse, policy: string) {
  const base = resolve(root);
  let p = resolve(join(base, decode(path)));
  if (p !== base && !p.startsWith(base + sep)) throw new HttpError(404, "not found");
  const isFile = await stat(p).then((s) => s.isFile(), () => false);
  // The players' page has its own build under /listen/ (dist/listen): /listen/<code> is that page,
  // never the GM's app, which stays behind the sign-in.
  // A part of the app that is gone (another version is served now) is missing, not the app's page: a
  // browser would take the page for a script, and the offline copy would keep it under that name.
  if (!isFile && /^\/(listen\/)?assets\//.test(path)) throw new HttpError(404, "not found");
  if (!isFile) p = path.startsWith("/listen/") ? join(base, "listen", "index.html") : join(base, "index.html");
  const body = await readFile(p);
  const type = ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".webmanifest": "application/manifest+json" } as Record<string, string>)[extname(p)] ?? "application/octet-stream";
  // The app's page, and the service worker, which has a policy of its own.
  if (/\.(html|js)$/.test(p)) {
    res.setHeader("content-security-policy-report-only", policy);
    // Enforced: no other site may show the app in a frame and have its buttons pressed unseen.
    res.setHeader("content-security-policy", "frame-ancestors 'none'");
  }
  res.writeHead(200, { "content-type": type, "content-length": body.length });
  res.end(body);
}
