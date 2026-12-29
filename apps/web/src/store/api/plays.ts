// What was played goes to the server, which then prefers tracks not heard for a while.

import * as db from "../db";
import type { Library } from "../library";
import { call } from "./client";

const SYNC_KEY = "moodforge.server.playsSyncedUntil";
const PENDING_KEY = "moodforge.server.playsPending";
const DAY = 24 * 60 * 60_000;

/**
 * Reports which library files played in which session, so the server can count exposure across
 * evenings (music wear-out). Goes with the scene sync. A play of a file the server does not have yet
 * waits until the file is there; plays that are sent are dropped here after half a year.
 */
export async function syncPlays(lib: Library): Promise<number> {
  let since = 0;
  let pending = new Set<string>();
  try {
    since = Number(localStorage.getItem(SYNC_KEY)) || 0;
    pending = new Set(JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]") as string[]);
  } catch { /* private mode */ }
  const all = (await db.events.all()).filter((e) => e.event.type === "play");
  const events = all.filter((e) => e.at > since || pending.has(e.id));
  const wait: string[] = [];
  const plays = events.flatMap((e) => {
    const a = e.event.type === "play" ? lib.get(e.event.asset_id) : undefined;
    if (a?.sha256) return [{ sha256: a.sha256, session_id: e.session_id, at: new Date(e.at).toISOString() }];
    // Test tones never go to the server, and a deleted file has nothing left to report.
    if (a && a.source !== "test_tone" && Date.now() - e.at < 120 * DAY) wait.push(e.id);
    return [];
  });
  // The server takes 5000 in one call, and no body over 1 MB.
  for (let i = 0; i < plays.length; i += 4000) await call("/api/plays", { method: "POST", body: JSON.stringify({ plays: plays.slice(i, i + 4000) }) });
  try {
    localStorage.setItem(SYNC_KEY, String(events.reduce((m, e) => Math.max(m, e.at), since)));
    localStorage.setItem(PENDING_KEY, JSON.stringify(wait));
  } catch { /* private mode */ }
  const old = all.filter((e) => e.at < Date.now() - 180 * DAY && !wait.includes(e.id));
  if (old.length) await db.events.delete(old.map((e) => e.id));
  return plays.length;
}
