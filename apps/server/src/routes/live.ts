// Online play, the GM's side. (Players ask for their pass without a token: api.ts.)

import type { LiveStarted, LiveView } from "@moodforge/domain";
import { json, readJson } from "../http/body";
import type { Route } from "../http/routes";

export const liveRoutes: Route[] = [
  ["GET", "/api/live", ({ d, res }) => json<LiveView>(res, 200, d.live.view())],
  // Goes online; body {new_link: true} for a new link.
  ["POST", "/api/live", async ({ d, req, res }) => {
    const b = (await readJson(req).catch(() => ({}))) as { new_link?: unknown } | null;
    json<LiveStarted>(res, 200, await d.live.start(b?.new_link === true));
  }],
  ["POST", "/api/live/stop", async ({ d, res }) => json<LiveView>(res, 200, await d.live.stop())],
];
