// Adventures: the text, the plan made from it, and what is generated for its lines.

import { MAX_ADVENTURE, type AdventureAnswer, type AdventureProgress, type AdventuresAnswer, type CancelAnswer, type DeletedAnswer, type OrderAnswer, type PlanStatus } from "@moodforge/domain";
import { json, readBody, readJson } from "../http/body";
import { HttpError } from "../http/errors";
import { fields, GENERATOR_OFF, parsePlaylist, requestKey } from "../http/parse";
import type { Route } from "../http/routes";

const PLAN_STATUSES: PlanStatus[] = ["library", "generate", "on_demand"];

export const adventureRoutes: Route[] = [
  ["GET", "/api/adventures", ({ d, res }) => json<AdventuresAnswer>(res, 200, { adventures: d.adventures.list() })],
  ["POST", "/api/adventures", async ({ d, req, res, url }) => {
    const body = await readBody(req, MAX_ADVENTURE);
    if (!body.length) throw new HttpError(400, "empty body");
    const filename = url.searchParams.get("filename") || "adventure.txt";
    const rec = await d.adventures.create(body, filename, url.searchParams.get("name") ?? undefined);
    json<AdventureAnswer>(res, 201, { adventure: d.adventures.view(rec.id) });
  }],
  // Scenes built by hand get a record of their own, so they are kept in step like an adventure's.
  // The browser names the id: asking again (an answer lost on the way) finds the set made before.
  ["POST", "/api/adventures/by-hand", async ({ d, req, res }) => {
    const b = (await readJson(req)) as { id?: unknown; name?: unknown } | null;
    if (typeof b?.id !== "string" || !/^[\w-]{8,64}$/.test(b.id)) throw new HttpError(400, "id (8 to 64 letters, digits, - or _) required");
    const { created } = d.adventures.createByHand(b.id, typeof b.name === "string" ? b.name : "");
    json<AdventureAnswer>(res, created ? 201 : 200, { adventure: d.adventures.view(b.id) });
  }],
  ["GET", "/api/adventures/:id", ({ d, res }, id) => json<AdventureAnswer>(res, 200, { adventure: d.adventures.view(id) })],
  ["PATCH", "/api/adventures/:id", async ({ d, req, res }, id) => {
    const b = (await readJson(req)) as { name?: string; setting?: Record<string, unknown> };
    json<AdventureAnswer>(res, 200, { adventure: d.adventures.update(id, { name: b?.name, setting: b?.setting }) });
  }],
  ["DELETE", "/api/adventures/:id", ({ d, res }, id) => {
    d.adventures.remove(id);
    json<DeletedAnswer>(res, 200, { deleted: id });
  }],
  ["GET", "/api/adventures/:id/progress", ({ d, res }, id) => json<AdventureProgress>(res, 200, d.adventures.progress(id))],
  ["POST", "/api/adventures/:id/plan", ({ d, res }, id) => json<AdventureAnswer>(res, 202, { adventure: d.adventures.startPlanning(id) })],
  ["POST", "/api/adventures/:id/plan/cancel", async ({ d, res }, id) => json<AdventureAnswer>(res, 200, { adventure: await d.adventures.cancelPlanning(id) })],
  ["POST", "/api/adventures/:id/plan/undo", ({ d, res }, id) => json<AdventureAnswer>(res, 200, { adventure: d.adventures.undoPlan(id) })],
  ["POST", "/api/adventures/:id/cancel", ({ d, res }, id) => json<CancelAnswer>(res, 200, d.adventures.cancel(id))],
  ["POST", "/api/adventures/:id/generate", async ({ d, req, res }, id) => {
    const b = (await readJson(req)) as { items?: unknown; request_key?: unknown } | null;
    const items = Array.isArray(b?.items) ? b!.items.filter((x): x is string => typeof x === "string") : undefined;
    const view = d.adventures.view(id);
    const needs = (items?.length ? items : Object.keys(view.extras)).some((i) => (view.extras[i]?.credits ?? 0) + (view.extras[i]?.opener_credits ?? 0) > 0);
    if (!d.generatorReady && needs) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    json<OrderAnswer>(res, 202, d.adventures.generate(id, items, d.settings.budgetCreditsMonth, requestKey(b)));
  }],
  ["PATCH", "/api/adventures/:id/items/:item", async ({ d, req, res }, id, item) => {
    const { checked, status, ...b } = fields(await readJson(req), { status: "string", prompt: "string", label: "string", removed: "boolean", checked: "boolean", category: "string", mood: "string" });
    if (status !== undefined && !PLAN_STATUSES.includes(status as PlanStatus)) throw new HttpError(400, `status must be one of ${PLAN_STATUSES.join(", ")}`);
    json<AdventureAnswer>(res, 200, { adventure: d.adventures.patchItem(id, item, { ...b, status: status as PlanStatus | undefined, checked: checked || undefined }) });
  }],
  ["POST", "/api/adventures/:id/items/:item/takes", async ({ d, req, res }, id, item) => {
    if (!d.generatorReady) throw new HttpError(503, GENERATOR_OFF, "generator_off");
    json<OrderAnswer>(res, 202, d.adventures.anotherTake(id, item, requestKey(await readJson(req))));
  }],
  ["PATCH", "/api/adventures/:id/places/:place", async ({ d, req, res }, id, place) => {
    const body = await readJson(req);
    const b = fields(body, { mood: "string", name: "string", removed: "boolean" });
    json<AdventureAnswer>(res, 200, { adventure: d.adventures.patchPlace(id, place, { ...b, music: parsePlaylist((body as { music?: unknown }).music) }) });
  }],
];
