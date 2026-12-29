// Asking for sounds: match against the library, order what is missing, follow the queue.

import type { Preview, RequestsAnswer, Submitted } from "@moodforge/domain";
import { json, readJson } from "../http/body";
import { HttpError, need } from "../http/errors";
import { GENERATOR_OFF, parseChoices, parseInput, requestKey } from "../http/parse";
import type { Route } from "../http/routes";

export const requestRoutes: Route[] = [
  ["POST", "/api/match", async ({ d, req, res }) => {
    const b = await readJson(req);
    json<Preview>(res, 200, d.gen.preview(parseInput(b), parseChoices(b)));
  }],
  ["POST", "/api/requests", async ({ d, req, res }) => {
    const b = await readJson(req);
    const input = parseInput(b);
    const choices = parseChoices(b);
    if (!d.generatorReady && input.policy !== "match_only") {
      const pre = d.gen.preview(input, choices);
      if (pre.specs.some((s) => s.plan.generate > 0)) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    }
    json<Submitted>(res, 202, d.gen.submitOnce(requestKey(b), input, choices));
  }],
  ["GET", "/api/requests", ({ d, res, url }) => {
    const limit = Math.min(200, Number(url.searchParams.get("limit")) || 50);
    json<RequestsAnswer>(res, 200, { requests: d.db.recentRequests(limit).map((r) => d.gen.view(r.id)!) });
  }],
  ["GET", "/api/requests/:id", ({ d, res }, id) => json(res, 200, { request: need(d.gen.view(id)) })],
  ["POST", "/api/requests/:id/takes", async ({ d, req, res }, id) => {
    if (!d.generatorReady) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    json(res, 202, { request: need(d.gen.addTake(id, requestKey(await readJson(req)))) });
  }],
  ["GET", "/api/groups/:id", ({ d, res }, id) => {
    const requests = d.gen.group(id);
    if (!requests.length) throw new HttpError(404, "not found");
    json<RequestsAnswer>(res, 200, { requests });
  }],
  ["POST", "/api/groups/:id/cancel", ({ d, res }, id) => {
    if (!d.gen.group(id).length) throw new HttpError(404, "not found");
    json(res, 200, { cancelled: d.gen.cancel([id]), requests: d.gen.group(id) });
  }],
  ["GET", "/api/jobs", ({ d, res, url }) => {
    const s = url.searchParams.get("status");
    json(res, 200, { jobs: d.db.jobs(s === "queued" || s === "running" || s === "storing" || s === "done" || s === "failed" ? s : undefined) });
  }],
  ["GET", "/api/decisions", ({ d, res, url }) => json(res, 200, { decisions: d.db.decisions(Math.min(5000, Number(url.searchParams.get("limit")) || 500)) })],
];
