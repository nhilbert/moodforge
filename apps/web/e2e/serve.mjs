// Serves the built app for the browser tests, on a free port and without a library server (/api and /files
// answer 502, as a gateway does). Not `vite preview`: only one of those runs per project at a time.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

export async function serve(port = 0) {
  await readFile(path.join(dist, "index.html")).catch(() => { throw new Error("Nothing built yet: npm run build"); });
  const server = http.createServer(async (q, s) => {
    const p = decodeURIComponent(new URL(q.url, "http://x").pathname);
    if (/^\/(api|files)\//.test(p)) { s.writeHead(502, { "content-type": "text/plain" }); s.end("Bad Gateway"); return; }
    const file = path.join(dist, path.normalize(p).replace(/\/$/, "/index.html"));
    const body = file.startsWith(dist) ? await readFile(file).catch(() => null) : null;
    s.writeHead(body ? 200 : 404, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
    s.end(body ?? "Not found");
  });
  await new Promise((r) => server.listen(port, "localhost", r));
  return { port: server.address().port, close: () => { server.closeAllConnections(); server.close(); } };
}
