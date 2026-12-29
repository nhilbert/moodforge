// HTTP API. JSON in and out; one bearer token for /api when configured. The calls are listed in
// routes/, by area; this file decides who may call and what is not part of the table.
// Files: GET /api/assets/:id/url returns a time-limited URL (S3 presigned, or /files/... locally).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Health, ListenPass } from "@moodforge/domain";
import { json, readJson } from "./http/body";
import { describeError, HttpError } from "./http/errors";
import { serveFile, serveStatic } from "./http/files";
import { commonHeaders, hasToken, notFromHere, pagePolicy, WrongTokens } from "./http/guard";
import { table, type ApiDeps } from "./http/routes";
import { isCode, NotLive } from "./live";
import { adventureRoutes } from "./routes/adventures";
import { libraryRoutes } from "./routes/library";
import { liveRoutes } from "./routes/live";
import { requestRoutes } from "./routes/requests";
import { scenesRoutes } from "./routes/scenes";
import { settingsRoutes } from "./routes/settings";

const find = table([...liveRoutes, ...libraryRoutes, ...scenesRoutes, ...settingsRoutes, ...adventureRoutes, ...requestRoutes]);

export function createApi(d: ApiDeps): Server {
  const wrong = new WrongTokens(d.log);
  const policy = pagePolicy(d.livekitUrl);
  return createServer((req, res) => {
    handle(d, req, res, wrong, policy).catch((e: unknown) => {
      const { status, body } = describeError(e);
      if (status === 500 || status === 503) console.error(e);
      if (!res.headersSent) json(res, status, body);
      else res.end();
    });
  });
}

async function handle(d: ApiDeps, req: IncomingMessage, res: ServerResponse, wrong: WrongTokens, policy: string) {
  commonHeaders(res);
  const url = URL.canParse(req.url ?? "/", "http://x") ? new URL(req.url ?? "/", "http://x") : undefined;
  if (!url) throw new HttpError(400, "invalid address");
  const path = url.pathname;
  const m = req.method ?? "GET";

  // The app may run on another origin than the server (server address in settings). Auth is a
  // bearer header, not a cookie, so allowing any origin exposes nothing without the token; a server
  // that has none refuses foreign origins below (allowed to read, their pages can say why).
  if (path.startsWith("/api/") || path.startsWith("/files/")) {
    res.setHeader("access-control-allow-origin", "*");
    if (m === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-max-age": "600",
      });
      return res.end();
    }
  }
  if (path.startsWith("/files/")) return serveFile(d.lib, url, res);
  // Players (online play): no token, no sign-in. Only a live code gets a pass, and that pass can only
  // listen. The name comes in the body, not in the address, which proxies log; pages from before ask with GET.
  const lp = m === "GET" || m === "POST" ? path.match(/^\/api\/listen\/([^/]+)$/) : null;
  if (lp) {
    res.setHeader("cache-control", "no-store");
    if (!isCode(lp[1])) throw new NotLive("This link is not live right now.");
    const name = m === "POST" ? ((await readJson(req)) as { name?: unknown } | null)?.name : url.searchParams.get("name");
    const pass = d.live.listen(lp[1], typeof name === "string" ? name : undefined);
    return json<ListenPass>(res, 200, { url: pass.url, token: pass.token });
  }
  const foreign = !d.token && path.startsWith("/api/") ? notFromHere(req) : undefined;
  if (foreign) throw new HttpError(403, foreign, "auth");
  if (path === "/api/health") {
    // Open to anyone: whether something needs looking at, not what (GET /api/settings says that).
    return json<Health>(res, 200, {
      ok: true, storage: d.storageName, generator: d.generatorReady, auth: !!d.token, authorised: !d.token || hasToken(req, d.token, wrong), planner: d.adventures.plannerInfo,
      backup_late: d.backup.status().late, generation_paused: d.gen.paused,
    });
  }
  if (path.startsWith("/api/")) {
    if (d.token && !hasToken(req, d.token, wrong)) throw new HttpError(401, req.headers.authorization ? "The server refuses this token. Check it in Settings." : "The server needs a token. Enter it in Settings.", "auth");
    const answer = find(m, path);
    if (!answer) throw new HttpError(404, "not found");
    return answer({ d, req, res, url });
  }
  if (d.webDist && m === "GET") return serveStatic(d.webDist, path, res, policy);
  throw new HttpError(404, "not found");
}
