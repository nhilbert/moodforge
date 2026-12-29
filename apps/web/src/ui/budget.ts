// What a generation leaves of this month's credits: said in the question that asks before it, so that
// nobody has to look it up in Settings, and as a warning when the server is going to refuse it.

import { settings, type Usage } from "../store/server";
import { count } from "./format";


/** The line for a question about `credits` more. Empty without a monthly budget. */
export function leftAfter(u: Pick<Usage, "cap" | "left">, credits: number): string {
  if (!u.cap || u.left === null || u.left === undefined) return "";
  const left = Math.max(0, u.left);
  return credits > left
    ? `That is more than the ${count(left)} of ${count(u.cap)} credits left this month, so the server will refuse it. The limit is under Settings › Budget.`
    : `${count(left - credits)} of ${count(u.cap)} credits are left this month afterwards.`;
}

/** The planner is paid in dollars: what is left of its month, for beside "Read and plan". */
export function plannerLeft(u: Usage | null): string {
  const p = u?.planner;
  if (!p?.cap_usd) return "";
  const left = p.cap_usd - p.spent_usd;
  return left > 0 ? ` $${left.toFixed(2)} of $${p.cap_usd} left this month.` : ` This month's $${p.cap_usd} for the planner are used up: the server refuses until next month.`;
}

/** The credits left, asked from the server now; empty when it does not answer soon (the question is not held up by it). */
export async function budgetLine(credits: number): Promise<string> {
  const late = new Promise<null>((r) => setTimeout(r, 1500, null));
  const u = await Promise.race([settings.usage().catch(() => null), late]);
  return u ? leftAfter(u, credits) : "";
}

/** The lines about cost in a question before something is generated. */
export async function costLines(credits: number, before = ""): Promise<string[]> {
  return [`${before}About ${count(credits)} ElevenLabs credits (estimate).`, await budgetLine(credits)].filter(Boolean);
}
