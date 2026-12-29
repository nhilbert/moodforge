// The logic behind the scenes tab: what the add panel offers from the library, and scenes from a type.
import { describe, expect, it } from "vitest";
import type { Asset } from "@moodforge/domain";
import type { Found } from "../src/store/variants";
import { offers } from "../src/ui/scenes/librarySearch";
import { TYPES, fromType } from "../src/ui/scenes/sceneTypes";

const local = (id: string, title: string, more: Partial<Asset> = {}): Found => {
  const asset = { id, title, kind: "music", ...more } as Asset;
  return { asset, local: asset };
};
const server = (id: string, title: string): Found => {
  const asset = { id, title, kind: "music" } as Asset;
  return { asset, server: asset };
};
const titles = (r: ReturnType<typeof offers>) => r.sets.map((s) => s.title);

describe("what the add panel offers", () => {
  const ask = { q: "", context: "The old harbour, Calm", inScene: [] as string[] };

  it("ranks by words shared with the scene, mood labels included, then by title with numbers in order", () => {
    const lib = [local("1", "Part 10 of the march", { description: "a" }), local("2", "Part 9 of the march", { description: "b" }), local("3", "Zither", { moods: ["Calm"] }), local("4", "Waves", { moods: ["Calm"], tags: ["harbour"] })];
    expect(titles(offers(lib, { ...ask, context: "Harbour Calm" }))).toEqual(["Waves", "Zither", "Part 9 of the march", "Part 10 of the march"]);
  });

  it("does not count words of one or two letters", () => {
    expect(titles(offers([local("1", "Ox on it"), local("2", "Anthem")], { ...ask, context: "ox on it" }))).toEqual(["Anthem", "Ox on it"]);
  });

  it("counts matches that are in the place already instead of listing them", () => {
    const lib = [local("1", "Fox bark"), local("2", "Fox howl"), local("3", "Owl")];
    const r = offers(lib, { ...ask, q: "fox", inScene: ["1", "3"] });
    expect(titles(r)).toEqual(["Fox howl"]);
    expect(r.there).toBe(1);
  });

  it("goes by this browser's id: a server file with the same id is still offered", () => {
    expect(offers([server("1", "Fox bark")], { ...ask, inScene: ["1"] })).toMatchObject({ there: 0, sets: [{ title: "Fox bark" }] });
  });

  it("gives variants of one sound as one set", () => {
    const r = offers([local("1", "Fox bark 2"), local("2", "Owl"), local("3", "Fox bark 1")], ask);
    expect(r.sets.map((s) => [s.title, s.items.length])).toEqual([["Fox bark", 2], ["Owl", 1]]);
  });
});

describe("a scene from a type", () => {
  it("has the type's parts and sound slots, all without files", () => {
    for (const t of TYPES) {
      const s = fromType(t);
      expect(s).toMatchObject({ name: t.name, summary: t.summary, default_mood: t.mood });
      expect(s.soundscapes[0].elements.map((e) => e.label)).toEqual(t.parts.map((p) => p.label));
      expect(s.soundscapes[0].elements.every((e) => !e.assets.length)).toBe(true);
      expect(s.pads.map((p) => p.label).filter(Boolean)).toEqual(t.pads);
    }
  });

  it("shares no ids with another scene of the same type", () => {
    const ids = [fromType(TYPES[0]), fromType(TYPES[0])].flatMap((s) => [s.id, s.soundscapes[0].id, ...s.soundscapes[0].elements.map((e) => e.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
