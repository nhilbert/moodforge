import type { PlanChanges } from "@moodforge/domain";

/** "2 places new (Mill, Cellar), 1 line gone", for the GM who planned again. */
export function changesText(c: PlanChanges): string {
  const names = (l: string[]) => ` (${l.slice(0, 4).join(", ")}${l.length > 4 ? ", …" : ""})`;
  const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`;
  return [
    c.places_added.length && `${n(c.places_added.length, "place")} new${names(c.places_added)}`,
    c.places_dropped.length && `${n(c.places_dropped.length, "place")} gone${names(c.places_dropped)}`,
    c.lines_added && `${n(c.lines_added, "line")} new`,
    c.lines_dropped && `${n(c.lines_dropped, "line")} gone`,
  ].filter(Boolean).join(", ") || "the same places and lines";
}
