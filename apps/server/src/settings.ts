// Settings the GM changes in the app (settings page): the monthly credit budget and the
// defaults for new adventures. The environment (.env) gives the starting values; a value
// saved in the app wins until it is reset. Keys stay in the environment and are never sent.
//
// A monthly budget set in the environment (BUDGET_CREDITS_MONTH) is a ceiling: the app can set a
// lower cap, never a higher one and never "no cap". Whoever holds the token cannot lift it.

import { DEFAULT_MUSIC_LENGTHS, DEFAULT_SETTING, MUSIC_MAX_S, MUSIC_MIN_S, type AdventureSetting, type MusicLengths, type Vocals } from "@moodforge/domain";
import type { Db } from "./db";

export interface SettingsView {
  /** env_credits_month > 0 is the ceiling the app cannot go above (0 = none). */
  budget: { credits_month: number; source: "app" | "env"; env_credits_month: number };
  defaults: AdventureSetting;
  /** Length of one music take per state, in seconds; the music model takes 10 to 300 s. */
  music_lengths: MusicLengths & { min_s: number; max_s: number };
}

const VOCALS: Vocals[] = ["none", "wordless", "lyrics"];

export class SettingsError extends Error {}

export class ServerSettings {
  constructor(private readonly db: Db, private readonly envBudget: number) {}

  get budgetCreditsMonth(): number {
    const saved = this.db.setting<number>("budget_credits_month");
    if (this.envBudget > 0) return saved && saved > 0 ? Math.min(saved, this.envBudget) : this.envBudget;
    return saved ?? 0;
  }

  get defaults(): AdventureSetting {
    return { ...DEFAULT_SETTING, ...(this.db.setting<Partial<AdventureSetting>>("adventure_defaults") ?? {}) };
  }

  get musicLengths(): MusicLengths {
    return { ...DEFAULT_MUSIC_LENGTHS, ...(this.db.setting<Partial<MusicLengths>>("music_lengths") ?? {}) };
  }

  view(): SettingsView {
    const saved = this.db.setting<number>("budget_credits_month");
    return {
      budget: { credits_month: this.budgetCreditsMonth, source: saved === undefined ? "env" : "app", env_credits_month: this.envBudget },
      defaults: this.defaults,
      music_lengths: { ...this.musicLengths, min_s: MUSIC_MIN_S, max_s: MUSIC_MAX_S },
    };
  }

  /** budget: a number of credits (0 = no cap) or null to go back to the environment value. */
  update(b: { budget_credits_month?: unknown; defaults?: unknown; music_lengths?: unknown }): SettingsView {
    // Everything is checked before anything is saved: a refused request changes nothing.
    if (b.budget_credits_month !== undefined) {
      const v = b.budget_credits_month;
      if (v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < 0))
        throw new SettingsError("budget_credits_month must be a whole number of credits (0 = no cap) or null");
      if (typeof v === "number" && this.envBudget > 0 && (v === 0 || v > this.envBudget))
        throw new SettingsError(`The server allows at most ${this.envBudget} credits per month (BUDGET_CREDITS_MONTH); the cap can only be set lower.`);
    }
    if (b.defaults !== undefined && (!b.defaults || typeof b.defaults !== "object")) throw new SettingsError("defaults must be an object");
    let lengths: MusicLengths | undefined;
    if (b.music_lengths !== undefined) {
      if (!b.music_lengths || typeof b.music_lengths !== "object") throw new SettingsError("music_lengths must be an object");
      const m = b.music_lengths as Record<string, unknown>;
      const next = { ...this.musicLengths };
      for (const k of ["normal_s", "fight_s", "success_s"] as const) {
        if (m[k] === undefined) continue;
        const v = m[k];
        if (typeof v !== "number" || !Number.isFinite(v) || v < MUSIC_MIN_S || v > MUSIC_MAX_S)
          throw new SettingsError(`${k} must be between ${MUSIC_MIN_S} and ${MUSIC_MAX_S} seconds`);
        next[k] = Math.round(v);
      }
      lengths = next;
    }
    if (lengths) this.db.putSetting("music_lengths", lengths);
    if (b.budget_credits_month !== undefined) this.db.putSetting("budget_credits_month", b.budget_credits_month === null ? undefined : b.budget_credits_month);
    if (b.defaults !== undefined) {
      const d = b.defaults as Record<string, unknown>;
      const cur = this.defaults;
      this.db.putSetting("adventure_defaults", {
        name: typeof d.name === "string" ? d.name.slice(0, 200) : cur.name,
        sound: typeof d.sound === "string" ? d.sound.slice(0, 2000) : cur.sound,
        vocals_default: VOCALS.includes(d.vocals_default as Vocals) ? d.vocals_default : cur.vocals_default,
        literal_only: typeof d.literal_only === "boolean" ? d.literal_only : cur.literal_only,
        reuse_library: typeof d.reuse_library === "boolean" ? d.reuse_library : cur.reuse_library,
      });
    }
    return this.view();
  }
}
