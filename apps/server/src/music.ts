// The small jobs of the planner's model: a music prompt for a scene, and moods for tracks that have none.

import type { MoodTagsAnswer } from "@moodforge/domain";
import type { Db } from "./db";
import { Conflict } from "./errors";
import type { LibraryService } from "./library";
import type { PlannerBudget } from "./planner/budget";
import { PlannerError, type LlmPlanner, type MoodItem, type MoodResult, type MusicPromptInput } from "./planner/types";

export class MusicService {
  /** Ends the calls that run when the server stops. */
  private readonly closing = new AbortController();

  constructor(
    private readonly db: Db,
    private readonly lib: LibraryService,
    private readonly planner: LlmPlanner | null,
    private readonly budget: PlannerBudget,
  ) {}

  stop() { this.closing.abort(); }

  /** A music prompt for a hand-built scene (Scenes tab), written by the planner's model. */
  async prompt(input: MusicPromptInput): Promise<string> {
    if (!this.planner) throw new Conflict("No planner configured: set ANTHROPIC_API_KEY for the server.");
    const release = this.budget.reserve(0, this.planner.smallCallUsd ?? 0);
    try {
      return await this.planner.musicPrompt(input, AbortSignal.any([this.closing.signal, AbortSignal.timeout(60_000)]));
    } catch (e) {
      if (e instanceof PlannerError) throw new Conflict(e.message);
      throw e;
    } finally {
      release();
    }
  }

  /** Moods for tracks, judged by the planner's model (see LlmPlanner.musicMoods). */
  private async moods(items: MoodItem[]): Promise<MoodResult> {
    if (!this.planner) throw new Conflict("No planner configured: set ANTHROPIC_API_KEY for the server.");
    if (!items.length) return { moods: {} };
    const most = this.planner.smallCallUsd ?? 0;
    const release = this.budget.reserve(0, most);
    try {
      return await this.planner.musicMoods(items, AbortSignal.any([this.closing.signal, AbortSignal.timeout(5 * 60_000)]), () => this.budget.refusal(0, most));
    } catch (e) {
      if (e instanceof PlannerError) throw new Conflict(e.message);
      throw e;
    } finally {
      release();
    }
  }

  /**
   * Music made before tracks carried a mood: the planner's model tags it from its prompt. Tracks with
   * a mood keep it. `extra` are files only a browser has; their moods are returned, not stored.
   */
  async tagMoods(extra: MoodItem[]): Promise<MoodTagsAnswer> {
    const untagged = this.db.assets().filter((a) => (a.kind === "music" || a.kind === "stinger") && a.status !== "rejected" && !a.moods?.length);
    const items = [
      ...untagged.map((a) => ({ key: `s:${a.id}`, text: a.description || a.title })),
      ...extra.map((x) => ({ key: `x:${x.key}`, text: x.text.slice(0, 400) })),
    ];
    const { moods: got, problem } = await this.moods(items);
    let tagged = 0;
    for (const a of untagged) {
      const mood = got[`s:${a.id}`];
      if (mood && this.lib.update(a.id, { moods: [mood] })) tagged++;
    }
    const extraMoods = Object.fromEntries(extra.flatMap((x) => (got[`x:${x.key}`] ? [[x.key, got[`x:${x.key}`]]] : [])));
    return { tagged, untagged: untagged.length - tagged, extra: extraMoods, problem };
  }
}
