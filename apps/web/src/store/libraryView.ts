// What the Library page shows: this browser's files and the server library's as one list, which of
// them the filters let through, and in what order. Pure: nothing here is fetched, stored or changed.

import { GAME_STATES, type Asset, type AssetKind, type GameState, type Scene } from "@moodforge/domain";
import type { Library } from "./library";
import { wholeLibrary } from "./variants";

export type Group = "all" | "music" | "ambience" | "fx";
export const GROUPS: Record<Exclude<Group, "all">, AssetKind[]> = {
  music: ["music", "stinger"], ambience: ["ambience_bed", "ambience_spot"], fx: ["fx"],
};
export const ALL_KINDS: AssetKind[] = ["music", "stinger", "ambience_bed", "ambience_spot", "fx"];

export interface Entry {
  key: string;
  /** This browser's copy, if any. */
  local?: Asset;
  /** The server library's copy, if any. */
  server?: Asset;
  /** The copy to show (local first: it carries this browser's edits). */
  a: Asset;
}

export const isMusicGroup = (g: Group) => g === "music" || g === "all";
export const groupOf = (k: AssetKind): Exclude<Group, "all"> => (k === "music" || k === "stinger" ? "music" : k === "fx" ? "fx" : "ambience");

/** Which game state a music track was made for: its role, kind or state tag. */
export function stateOf(a: Asset): GameState | undefined {
  if (a.role === "opener" || a.role === "bed") return "fight";
  if (a.kind === "stinger") return "success";
  const t = a.tags?.find((x) => x.startsWith("state:"))?.slice(6);
  return GAME_STATES.includes(t as GameState) ? (t as GameState) : undefined;
}

/** Scene names per local asset id: music slots, ambience parts and sounds. */
export function usage(scenes: Scene[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  const add = (id: string | null | undefined, name: string) => { if (!id) return; const l = m.get(id) ?? []; if (!l.includes(name)) l.push(name); m.set(id, l); };
  for (const sc of scenes) {
    for (const sl of sc.slots) { sl.pins.forEach((id) => add(id, sc.name)); add(sl.opener, sc.name); }
    for (const b of sc.soundscapes) for (const e of b.elements) e.assets.forEach((id) => add(id, sc.name));
    for (const p of sc.pads) add(p.asset_id, sc.name);
  }
  return m;
}

/** The active files of this browser and the server library; one that both have (by content) is one entry. */
export const libraryEntries = (lib: Pick<Library, "byKind">, server: Asset[]): Entry[] =>
  wholeLibrary(lib, server, ALL_KINDS).map(({ asset: a, ...copies }) => ({ key: a.sha256 ?? `${copies.local ? "l" : "s"}:${a.id}`, ...copies, a }));

/** Files marked deleted in the server library, as entries of their own. */
export const deletedEntries = (deleted: Asset[]): Entry[] => deleted.map((a) => ({ key: `d:${a.id}`, server: a, a }));

export interface Filters {
  /** Words to search for. */
  q: string;
  group: Group;
  /** A mood, "none" for music without one, or "" for any. */
  mood: string;
  /** The game state it was made for, or "" for any. */
  state: string;
  where: "" | "browser" | "server" | "deleted";
  use: "" | "used" | "unused";
}
export const NO_FILTERS: Omit<Filters, "group"> = { q: "", mood: "", state: "", where: "", use: "" };

/** How many filters are on; the kind is not one of them. */
export const activeFilters = ({ q, group, mood, state, where, use }: Filters) =>
  [q.trim(), mood, isMusicGroup(group) ? state : "", where, use].filter(Boolean).length;

/** The entries the filters let through. `kept` (keys) stay in although their kind is another one now. */
export function filterEntries(source: Entry[], { q, group, mood, state, where, use }: Filters, used: Map<string, string[]>, kept: Set<string> = new Set()): Entry[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return source.filter((e) => {
    const { a, local, server: s } = e;
    if (group !== "all" && !GROUPS[group].includes(a.kind) && !kept.has(e.key)) return false;
    if (mood === "none" ? a.moods?.length : mood && !a.moods?.includes(mood)) return false;
    // Offered for music only: a state chosen there must not empty the other kinds, where nothing shows it.
    if (state && isMusicGroup(group) && stateOf(a) !== state) return false;
    if (where === "browser" && !local) return false;
    if (where === "server" && local) return false;
    const u = local ? used.has(local.id) : false;
    if (where === "deleted") return [a.title, a.description ?? ""].join(" ").toLowerCase().includes(words.join(" "));
    if (use === "used" && !u) return false;
    if (use === "unused" && u) return false;
    const text = [a.title, a.description ?? "", ...(a.moods ?? []), ...(a.tags ?? []), a.category ?? ""].join(" ").toLowerCase();
    return words.every((w) => text.includes(w)) && (!!local || !!s);
  });
}

export type Sort = "new" | "old" | "az" | "za" | "long" | "short" | "used";

/** A sorted copy of the list. */
export function sortEntries(list: Entry[], sort: Sort, used: Map<string, string[]>): Entry[] {
  const nUsed = (e: Entry) => (e.local ? used.get(e.local.id)?.length ?? 0 : 0);
  const byName = (x: Entry, y: Entry) => x.a.title.localeCompare(y.a.title, undefined, { numeric: true, sensitivity: "base" });
  const byNew = (x: Entry, y: Entry) => y.a.created_at.localeCompare(x.a.created_at);
  return [...list].sort(
    sort === "old" ? (x, y) => -byNew(x, y)
    : sort === "az" ? byName
    : sort === "za" ? (x, y) => -byName(x, y)
    : sort === "long" ? (x, y) => (y.a.duration_ms ?? 0) - (x.a.duration_ms ?? 0) || byName(x, y)
    : sort === "short" ? (x, y) => (x.a.duration_ms ?? Infinity) - (y.a.duration_ms ?? Infinity) || byName(x, y)
    : sort === "used" ? (x, y) => nUsed(y) - nUsed(x) || byName(x, y)
    : byNew,
  );
}

/** Own and generated files the server has no copy of; the demo's test tones stay out of the library. */
export const canShare = (e: Entry) => !!e.local && !e.server && e.local.source !== "test_tone";
