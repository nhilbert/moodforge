// Settings the GM changes in the app (settings page): the monthly credit budget and the
// defaults for new adventures. The environment (.env) gives the starting values; a value
// saved in the app wins until it is reset. Keys stay in the environment and are never sent.

import { DEFAULT_SETTING, type AdventureSetting, type Vocals } from "@moodforge/domain";
import type { Db } from "./db";

export interface SettingsView {
  budget: { credits_month: number; source: "app" | "env"; env_credits_month: number };
  defaults: AdventureSetting;
}

const VOCALS: Vocals[] = ["none", "wordless", "lyrics"];

export class SettingsError extends Error {}

export class ServerSettings {
  constructor(private readonly db: Db, private readonly envBudget: number) {}

  get budgetCreditsMonth(): number {
    return this.db.setting<number>("budget_credits_month") ?? this.envBudget;
  }

  get defaults(): AdventureSetting {
    return { ...DEFAULT_SETTING, ...(this.db.setting<Partial<AdventureSetting>>("adventure_defaults") ?? {}) };
  }

  view(): SettingsView {
    const saved = this.db.setting<number>("budget_credits_month");
    return {
      budget: { credits_month: this.budgetCreditsMonth, source: saved === undefined ? "env" : "app", env_credits_month: this.envBudget },
      defaults: this.defaults,
    };
  }

  /** budget: a number of credits (0 = no cap) or null to go back to the environment value. */
  update(b: { budget_credits_month?: unknown; defaults?: unknown }): SettingsView {
    if (b.budget_credits_month !== undefined) {
      const v = b.budget_credits_month;
      if (v === null) this.db.putSetting("budget_credits_month", undefined);
      else if (typeof v === "number" && Number.isFinite(v) && v >= 0) this.db.putSetting("budget_credits_month", Math.round(v));
      else throw new SettingsError("budget_credits_month must be a number of credits (0 = no cap) or null");
    }
    if (b.defaults !== undefined) {
      if (!b.defaults || typeof b.defaults !== "object") throw new SettingsError("defaults must be an object");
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
