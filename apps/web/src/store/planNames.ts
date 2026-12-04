// Music made for an adventure is named after its plan line ("Dusty mill", "Dusty mill #2",
// "Skirmish (fight opener)"). Files made before 2026-12 carry the first 48 characters of their
// prompt instead, so the takes of one line read alike in the playlist. When the plan's files are
// put into this browser's scenes, such files take the line's name: here and in the server library.
// A file somebody renamed keeps its name. Every device comes to the same names by the same rule.

import { assetTitle, isDescriptionTitle, type AdventurePlan, type Asset } from "@moodforge/domain";
import type { Library } from "./library";
import { labelServerCopy } from "./server";

export async function nameTracksAfterPlan(
  lib: Library, plan: AdventurePlan, extras: Record<string, { assets: Asset[] }>, local: (serverId: string) => Asset | undefined,
): Promise<number> {
  const items = [...plan.places.filter((p) => !p.removed).flatMap((p) => p.items), ...plan.defaults]
    .filter((i) => i.layer === "music" && !i.removed && i.label.trim());
  let renamed = 0;
  for (const item of items) {
    // Takes are numbered per kind of file within the line: opener, fight takes, stingers.
    const count = new Map<string, number>();
    for (const sa of extras[item.id]?.assets ?? []) {
      const key = `${sa.kind}:${sa.role ?? ""}`;
      const n = count.get(key) ?? 0;
      count.set(key, n + 1);
      const a = local(sa.id);
      if (!a || !isDescriptionTitle(a.title, a.description ?? sa.description)) continue;
      const title = assetTitle({ name: item.label, kind: a.kind, role: a.role, description: "" }, n);
      if (title === a.title) continue;
      await lib.update({ ...a, title });
      renamed++;
      if (a.sha256) void labelServerCopy(a.sha256, { title }).catch(() => undefined);
    }
  }
  return renamed;
}
