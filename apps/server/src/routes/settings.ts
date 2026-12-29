// The settings page and what was used this month.

import type { ServerSettings, Usage } from "@moodforge/domain";
import { json, readJson } from "../http/body";
import type { ApiDeps, Route } from "../http/routes";

const server = (d: ApiDeps) => ({ ...d.info, backup: d.backup.status(), queue: d.gen.status() });

export const settingsRoutes: Route[] = [
  ["GET", "/api/settings", ({ d, res }) => json<ServerSettings>(res, 200, { ...d.settings.view(), server: server(d) })],
  ["PATCH", "/api/settings", async ({ d, req, res }) => {
    const v = d.settings.update(((await readJson(req)) ?? {}) as Record<string, unknown>);
    json<ServerSettings>(res, 200, { ...v, server: server(d) });
  }],
  ["GET", "/api/usage", ({ d, res, url }) => {
    const month = url.searchParams.get("month") ?? new Date().toISOString().slice(0, 7);
    const u = d.db.usage(month);
    json<Usage>(res, 200, {
      month, ...u, cap: d.settings.budgetCreditsMonth, left: d.settings.budgetCreditsMonth ? d.settings.budgetCreditsMonth - u.spent - u.reserved : null,
      // The planner's model is paid in dollars, separately from ElevenLabs credits; this month only.
      planner: d.plannerBudget.usage(),
    });
  }],
];
