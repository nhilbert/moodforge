import { describe, expect, it } from "vitest";
import type { Asset } from "@moodforge/domain";
import { activeFilters, canShare, deletedEntries, filterEntries, libraryEntries, NO_FILTERS, sortEntries, stateOf, usage, type Entry, type Filters } from "../src/store/libraryView";
import { scene, serverAsset, sha } from "./browser";

const here = (id: string, over: Partial<Asset> = {}): Asset => ({ ...serverAsset(0), id, title: id, sha256: undefined, source: "imported", ...over });
const lib = (...all: Asset[]) => ({ byKind: (...k: string[]) => all.filter((a) => k.includes(a.kind) && a.status === "active") });
const entries = (local: Asset[], server: Asset[] = []) => libraryEntries(lib(...local), server);
const keys = (l: Entry[]) => l.map((e) => e.key);
const titles = (l: Entry[]) => l.map((e) => e.a.title);

describe("this browser's files and the server's as one list", () => {
  it("shows a file that both have once, with this browser's labels", () => {
    const l = entries([here("a", { sha256: sha(1), title: "Mine" }), here("b")], [serverAsset(1), serverAsset(2)]);
    expect(keys(l)).toEqual([sha(1), "l:b", sha(2)]);
    expect(l.map((e) => [e.a.title, e.local?.id, e.server?.id])).toEqual([["Mine", "a", "srv1"], ["b", "b", undefined], ["Song 2", undefined, "srv2"]]);
  });
  it("leaves out what is not active, and tells files without a hash apart by where they are", () => {
    expect(keys(entries([here("x"), here("gone", { status: "archived" })], [serverAsset(1, { id: "x", sha256: undefined })]))).toEqual(["l:x", "s:x"]);
  });
  it("offers for upload what only this browser has, but no test tones", () => {
    expect(entries([here("own"), here("both", { sha256: sha(1) }), here("tone", { source: "test_tone" })], [serverAsset(1), serverAsset(2)]).filter(canShare).map((e) => e.a.id)).toEqual(["own"]);
  });
});

it("the state a track was made for comes from its role, kind or tag", () => {
  const of = (over: Partial<Asset>) => stateOf(here("x", over));
  expect([of({ role: "opener" }), of({ role: "bed" }), of({ kind: "stinger" }), of({ tags: ["wind", "state:normal"] }), of({ tags: ["state:lunch"] }), of({})])
    .toEqual(["fight", "fight", "success", "normal", undefined, undefined]);
});

it("knows the scenes that use a file as music, opener, ambience or sound, each once", () => {
  const u = usage([
    scene("A", {
      slots: [{ state: "normal", pins: ["m"], mode: "shuffle" }, { state: "fight", pins: ["m"], opener: "o", mode: "shuffle" }],
      soundscapes: [{ id: "s", name: "s", elements: [{ id: "e", label: "", type: "continuous", assets: ["w", "m"], default_on: true, level: 1 }] }],
      pads: [{ key: 1, label: "", asset_id: "p" }, { key: 2, label: "", asset_id: null }],
    }),
    scene("B", { slots: [{ state: "normal", pins: ["m"], mode: "shuffle" }] }),
  ]);
  expect(Object.fromEntries(u)).toEqual({ m: ["A", "B"], o: ["A"], w: ["A"], p: ["A"] });
});

describe("filters", () => {
  const all = entries([
    here("Tavern", { moods: ["Calm"], tags: ["state:normal", "lute"], sha256: sha(1) }),
    here("Ambush", { role: "bed", description: "drums in the dark" }),
    here("Wind", { kind: "ambience_bed", category: "amb-forest", aliases: ["breeze"] }),
    here("Door", { kind: "fx" }),
  ], [serverAsset(1), serverAsset(2, { title: "Far away", kind: "stinger" })]);
  const used = new Map([["Tavern", ["A"]], ["Door", ["A", "B"]]]);
  const shown = (f: Partial<Filters>, kept?: Set<string>) => titles(filterEntries(all, { ...NO_FILTERS, group: "all", ...f }, used, kept));

  it("by kind; a row just filed as another kind stays", () => {
    expect(shown({})).toHaveLength(5);
    expect(shown({ group: "music" })).toEqual(["Tavern", "Ambush", "Far away"]);
    expect(shown({ group: "ambience" })).toEqual(["Wind"]);
    expect(shown({ group: "fx" }, new Set(["l:Wind"]))).toEqual(["Wind", "Door"]);
  });
  it("by mood and by the state it was made for", () => {
    expect(shown({ mood: "Calm" })).toEqual(["Tavern"]);
    expect(shown({ group: "music", mood: "none" })).toEqual(["Ambush", "Far away"]);
    expect(shown({ state: "fight" })).toEqual(["Ambush"]);
  });
  it("a state chosen for music does not empty the sounds and ambience", () => {
    expect(shown({ group: "fx", state: "fight" })).toEqual(["Door"]);
    expect(shown({ group: "ambience", state: "fight" })).toEqual(["Wind"]);
  });
  it("by where a file is and whether scenes use it", () => {
    expect(shown({ where: "browser" })).toEqual(["Tavern", "Ambush", "Wind", "Door"]);
    expect(shown({ where: "server" })).toEqual(["Far away"]);
    expect(shown({ use: "used" })).toEqual(["Tavern", "Door"]);
    expect(shown({ use: "unused" })).toEqual(["Ambush", "Wind", "Far away"]);
  });
  it("by words in any order, in names, prompts, moods, tags and category", () => {
    expect(shown({ q: " DARK  ambush " })).toEqual(["Ambush"]);
    expect(shown({ q: "lute calm" })).toEqual(["Tavern"]);
    expect(shown({ q: "amb-forest" })).toEqual(["Wind"]);
    expect(shown({ q: "breeze" })).toEqual([]); // other phrasings are not searched here
  });
  it("deleted files: by name or prompt, whatever the use filter says", () => {
    const gone = deletedEntries([serverAsset(3, { title: "Old song", tags: ["lute"] })]);
    const find = (q: string) => keys(filterEntries(gone, { ...NO_FILTERS, group: "music", where: "deleted", use: "used", q }, used));
    expect(find("old  song")).toEqual(["d:srv3"]);
    expect(find("lute")).toEqual([]);
  });
  it("counts what is on, without the kind", () => {
    expect(activeFilters({ ...NO_FILTERS, group: "fx", q: "  " })).toBe(0);
    expect(activeFilters({ q: "x", group: "music", mood: "Calm", state: "fight", where: "browser", use: "used" })).toBe(5);
    expect(activeFilters({ ...NO_FILTERS, group: "fx", state: "fight" })).toBe(0); // only music shows that choice
  });
});

it("sorts by date, name (numbers as numbers), length and use, without changing the list it is given", () => {
  const all = entries([
    here("Song 10", { created_at: "2026-01-03", duration_ms: 5 }), here("song 2", { created_at: "2026-01-01" }), here("Alarm", { created_at: "2026-01-02", duration_ms: 9 }),
  ]);
  const before = [...all], by = (s: Parameters<typeof sortEntries>[1]) => titles(sortEntries(all, s, new Map([["song 2", ["A"]]])));
  expect(by("new")).toEqual(["Song 10", "Alarm", "song 2"]);
  expect(by("old")).toEqual(["song 2", "Alarm", "Song 10"]);
  expect(by("az")).toEqual(["Alarm", "song 2", "Song 10"]);
  expect(by("za")).toEqual(["Song 10", "song 2", "Alarm"]);
  // A file of unknown length comes last either way.
  expect(by("long")).toEqual(["Alarm", "Song 10", "song 2"]);
  expect(by("short")).toEqual(["Song 10", "Alarm", "song 2"]);
  expect(by("used")).toEqual(["song 2", "Alarm", "Song 10"]);
  expect(all).toEqual(before);
});
