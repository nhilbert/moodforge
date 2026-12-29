// The month's limit in US dollars for the planner's model (PLANNER_BUDGET_USD_MONTH): plans, music prompts, moods.

import { isDbError, type Db } from "../db";
import type { LlmUsage } from "./types";

/** The planner's monthly dollar limit is reached: no new call to the model this month. */
export class PlannerBudgetError extends Error {}

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

export class PlannerBudget {
  /** The most the calls now running can still cost. */
  private reservedUsd = 0;
  /** Costs that could not be written yet (a full disk). They count, and are written when it works again. */
  private readonly unwritten: LlmUsage[] = [];

  /** `capUsd`: 0 = no limit. */
  constructor(private readonly db: Db, private readonly capUsd = 0) {}

  /** Books what an answer cost. Never throws: the answer is paid for, a failed note must not lose it. */
  book(u: LlmUsage) {
    this.unwritten.push(u);
    this.flush();
  }

  /** Writes the costs that could not be written before. */
  flush() {
    while (this.unwritten.length) {
      try { this.db.logLlm(this.unwritten[0]); } catch (e) {
        if (isDbError(e)) return;
        throw e;
      }
      this.unwritten.shift();
    }
  }

  private spent() {
    this.flush();
    return this.db.llmSpent(new Date().toISOString().slice(0, 7)) + this.unwritten.reduce((n, u) => n + u.usd, 0);
  }

  /**
   * Why no new call to the planner's model may be made, or undefined. A call must fit into what is
   * left of the month's limit with the least it will probably cost, after what is spent and what
   * the calls now running can still cost at most. So a single call can pass the limit only by what
   * it writes beyond that, and calls side by side cannot pass it together.
   */
  refusal(least: number, own = 0): string | undefined {
    const cap = this.capUsd;
    if (!(cap > 0)) return undefined;
    const spent = this.spent();
    const held = Math.max(0, this.reservedUsd - own);
    const where = "(PLANNER_BUDGET_USD_MONTH on the server)";
    if (spent >= cap) return `The planner's budget for this month is used up: about ${usd(spent)} of ${usd(cap)} ${where}.`;
    if (spent + held >= cap || (held && spent + held + least > cap)) return `Another planner call is still running and may need the rest of this month's budget of ${usd(cap)} ${where}. Try again when it is done.`;
    if (spent + least > cap) return `This would cost about ${usd(least)} or more, and only ${usd(cap - spent)} of this month's planner budget of ${usd(cap)} is left ${where}.`;
    return undefined;
  }

  /** Holds back what a call can cost at most until the returned function is called; its true cost is booked when the answer is there (logLlm). */
  reserve(least: number, most: number): () => void {
    const no = this.refusal(least);
    if (no) throw new PlannerBudgetError(no);
    this.reservedUsd += most;
    let held = true;
    return () => { if (held) { held = false; this.reservedUsd = Math.max(0, this.reservedUsd - most); } };
  }

  /** What the planner's model cost this month, and its limit (0 = none). */
  usage() {
    return { spent_usd: this.spent(), cap_usd: this.capUsd, reserved_usd: Math.round(this.reservedUsd * 1000) / 1000 };
  }
}
