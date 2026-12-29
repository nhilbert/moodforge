// Files over HTTP: library files by signed link, and the built browser app.

import { readFile, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import type { LibraryService } from "../library";
import { contentTypeOf } from "../store/types";
import { HttpError } from "./errors";

export async function serveFile(lib: LibraryService, url: URL, res: ServerResponse) {
  const key = decodeURIComponent(url.pathname.slice("/files/".length));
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

export async function serveStatic(root: string, path: string, res: ServerResponse) {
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
