// The API as a table: each area has a file in routes/ that lists its calls. Who may call at all is
// decided before the table is asked (api.ts).

import type { IncomingMessage, ServerResponse } from "node:http";
import type { ServerInfo } from "@moodforge/domain";
import type { AdventureService } from "../adventures";
import type { Backup } from "../backup";
import type { Db } from "../db";
import type { GenerationService } from "../generation";
import type { LibraryService } from "../library";
import type { LiveService } from "../live";
import type { MusicService } from "../music";
import type { PlannerBudget } from "../planner/budget";
import type { ScenesService } from "../scenes";
import type { ServerSettings } from "../settings";

export interface ApiDeps {
  db: Db;
  lib: LibraryService;
  gen: GenerationService;
  adventures: AdventureService;
  scenes: ScenesService;
  music: MusicService;
  plannerBudget: PlannerBudget;
  settings: ServerSettings;
  live: LiveService;
  backup: Backup;
  token: string;
  /** What the settings page shows about the server. */
  info: ServerInfo;
  generatorReady: boolean;
  storageName: string;
  webDist?: string;
  /** Where the pages of online play connect to. */
  livekitUrl?: string;
  log: (m: string) => void;
}

export interface Call { d: ApiDeps; req: IncomingMessage; res: ServerResponse; url: URL }

/** Method, path (`:name` stands for an id: letters, digits, - and _) and what answers it; the ids follow the call. */
export type Route = readonly [method: string, path: string, handle: (c: Call, ...ids: string[]) => unknown];

/** Finds the call for a method and path; undefined when there is none. */
export function table(routes: Route[]) {
  const all = routes.map(([method, path, handle]) => ({ method, handle, re: new RegExp(`^${path.replace(/:\w+/g, "([\\w-]+)")}$`) }));
  return (method: string, path: string): ((c: Call) => unknown) | undefined => {
    for (const r of all) {
      const m = r.method === method && path.match(r.re);
      if (m) return (c) => r.handle(c, ...m.slice(1));
    }
    return undefined;
  };
}
