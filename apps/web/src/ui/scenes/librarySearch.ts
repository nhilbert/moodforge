// What the add panel offers from the library: files that match the search and are not in the place
// yet, closest to the scene first, variants of one sound as one set. No interface.

import type { Asset } from "@moodforge/domain";
import { matchesQuery, variantSets, type Found, type VariantSet } from "../../store/variants";

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

/**
 * `context` is what the scene is about, in words: the more of them a file's title, description and
 * labels share, the higher it ranks; equals go by title. `there` counts matches in the place already.
 */
export function offers(library: Found[], { q, context, inScene }: { q: string; context: string; inScene: string[] }): { sets: VariantSet[]; there: number } {
  const ctx = words(context);
  const text = (a: Asset) => [a.title, a.description ?? "", ...(a.tags ?? []), ...(a.moods ?? []), a.category ?? ""].join(" ").toLowerCase();
  const found = library.filter((f) => matchesQuery(f.asset, q));
  // What is in the scene already is no choice here: counted, not listed.
  const free = found.filter((f) => !(f.local && inScene.includes(f.local.id)));
  const score = (f: Found) => [...words(text(f.asset))].filter((w) => ctx.has(w)).length;
  free.sort((x, y) => score(y) - score(x) || x.asset.title.localeCompare(y.asset.title, undefined, { numeric: true }));
  return { sets: variantSets(free), there: found.length - free.length };
}
