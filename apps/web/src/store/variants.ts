// Finding sounds in the whole library (this browser and the server library) and grouping the
// variants of one sound into a set, so "fox" offers "Fox bark · 5 variants" to add in one go.

import type { Asset, AssetKind } from "@moodforge/domain";
import type { Library } from "./library";
import { assetsOfKind, download } from "./server";

/** A file as the search sees it: this browser's copy, the server's, or both. */
export interface Found {
  /** The copy to show: this browser's when there is one (it carries local edits). */
  asset: Asset;
  local?: Asset;
  server?: Asset;
}

export interface VariantSet {
  key: string;
  /** The common name: "Fox bark" for "Fox bark 1" to "Fox bark 5". */
  title: string;
  items: Found[];
}

const cache = new Map<AssetKind, { at: number; list: Asset[] }>();

/** The server library's active files of these kinds; asked again after half a minute. */
export async function serverLibrary(kinds: AssetKind[], maxAgeMs = 30_000): Promise<Asset[]> {
  const out: Asset[] = [];
  for (const k of kinds) {
    const c = cache.get(k);
    if (c && Date.now() - c.at < maxAgeMs) { out.push(...c.list); continue; }
    const list = await assetsOfKind(k);
    cache.set(k, { at: Date.now(), list });
    out.push(...list);
  }
  return out;
}

/** This browser's files and the server's as one list; a file in both appears once. */
export function wholeLibrary(lib: Pick<Library, "byKind">, server: Asset[], kinds: AssetKind[]): Found[] {
  const out = new Map<string, Found>();
  for (const a of lib.byKind(...kinds)) out.set(a.sha256 ?? `l:${a.id}`, { asset: a, local: a });
  for (const a of server) {
    if (!kinds.includes(a.kind) || a.status !== "active") continue;
    const k = a.sha256 ?? `s:${a.id}`;
    const e = out.get(k);
    if (e) e.server = a; else out.set(k, { asset: a, server: a });
  }
  return [...out.values()];
}

/** Title without its variant number: "Fox bark 3", "Fox bark #3" and "Fox bark (3)" give "Fox bark". */
export const titleStem = (t: string) => t.replace(/\s*(?:#\s*\d+|\(\d+\)|\d+)\s*$/u, "").replace(/[\s,·…-]+$/u, "").trim() || t;

const searchText = (a: Asset) => [a.title, a.description ?? "", ...(a.tags ?? []), ...(a.aliases ?? []), ...(a.moods ?? []), a.category ?? ""].join(" ").toLowerCase();

/** Every word of the query appears in the title, description, tags, other phrasings, mood or category. */
export const matchesQuery = (a: Asset, query: string) => {
  const text = searchText(a);
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w));
};

/**
 * Variants of one sound: takes generated together (same family and role), else files of the same
 * kind and category with the same description, else the same title apart from a number.
 * Sets keep the order in which their first member came; members are sorted by title.
 */
export function variantSets(items: Found[]): VariantSet[] {
  const sets = new Map<string, VariantSet>();
  for (const f of items) {
    const a = f.asset, d = a.description?.trim().toLowerCase();
    const key = a.family_id ? `f:${a.family_id}|${a.role ?? ""}` : d ? `d:${a.kind}|${a.category ?? ""}|${d}` : `t:${a.kind}|${titleStem(a.title).toLowerCase()}`;
    const s = sets.get(key);
    if (s) s.items.push(f); else sets.set(key, { key, title: a.title, items: [f] });
  }
  for (const s of sets.values()) {
    s.items.sort((x, y) => x.asset.title.localeCompare(y.asset.title, undefined, { numeric: true, sensitivity: "base" }));
    if (s.items.length > 1) s.title = titleStem(s.items[0].asset.title);
  }
  return [...sets.values()];
}

/** This browser's copy of a found file, downloaded from the server library when there is none yet. */
export const ensureLocal = async (lib: Library, f: Found): Promise<Asset> => f.local ?? download(lib, f.server!);
