import { describe, expect, it } from "vitest";
import {
  expandRequest, generationPrompt, planRequest, matchAssets, textSimilarity,
  guessCategory, lengthInText, splitNegation, MUSIC_MOODS, type Asset,
} from "../src";

const asset = (p: Partial<Asset>): Asset => ({
  id: p.id ?? "A", kind: "fx", title: "x", source: "generated", file: "x.mp3", format: "mp3", bytes: 1,
  status: "active", created_at: "2026-12-01T00:00:00Z", ...p,
});

describe("lengthInText", () => {
  it("reads a length in seconds from a sound's description", () => {
    expect(lengthInText("rusty well chain, 6 s")).toBe(6);
    expect(lengthInText("creak 4.5 sec")).toBe(4.5);
    expect(lengthInText("Kette 3,5 Sekunden")).toBe(3.5);
    expect(lengthInText("10 seconds of rain")).toBe(10);
    expect(lengthInText("deep rusty chain")).toBeUndefined();
    expect(lengthInText("2 swords clash")).toBeUndefined();
    expect(lengthInText("60 s of rain")).toBe(60); // cut to what the generator can do where it is used
  });
  it("does not take a decade for a length", () => {
    expect(lengthInText("1920s car horn")).toBeUndefined();
    expect(lengthInText("80s synth stab")).toBeUndefined();
    expect(lengthInText("1920s car horn, 2 s")).toBe(2);
    expect(expandRequest({ kind: "fx", description: "1920s car horn" })[0].duration_s).toBeUndefined();
  });
  it("is used for sounds without a length, not for music, and clamped", () => {
    expect(expandRequest({ kind: "fx", description: "chain down a well, 6 s" })[0].duration_s).toBe(6);
    expect(expandRequest({ kind: "fx", description: "chain, 6 s", duration_s: 3 })[0].duration_s).toBe(3);
    expect(expandRequest({ kind: "fx", description: "long chain, 90 s" })[0].duration_s).toBe(30);
    expect(expandRequest({ kind: "music", description: "drone, 6 s" })[0].duration_s).toBe(240);
    expect(expandRequest({ kind: "fx", description: "chain" })[0].duration_s).toBeUndefined();
  });
});

describe("expandRequest", () => {
  it("splits fight music into one opener and several bed takes", () => {
    const [op, bed] = expandRequest({ kind: "music", state: "fight", description: "Fight in a collapsing mine" });
    expect(op).toMatchObject({ kind: "music", role: "opener", takes: 1, duration_s: 15, vocals: "none" });
    expect(bed).toMatchObject({ kind: "music", role: "bed", takes: 3, duration_s: 240 });
    expect(bed.tags).toContain("state:fight");
  });
  it("turns success into stingers; normal and fight takes are 4 minutes by default", () => {
    expect(expandRequest({ kind: "music", state: "success", description: "Victory" })[0]).toMatchObject({ kind: "stinger", takes: 2, duration_s: 30 });
    expect(expandRequest({ kind: "music", description: "Mine" })[0]).toMatchObject({ kind: "music", takes: 3, duration_s: 240 });
  });
  it("takes the music length per state from the settings, the opener stays 15 s", () => {
    const lengths = { normal_s: 180, fight_s: 120, success_s: 20 };
    expect(expandRequest({ kind: "music", description: "Mine" }, lengths)[0].duration_s).toBe(180);
    const [op, bed] = expandRequest({ kind: "music", state: "fight", description: "Fight" }, lengths);
    expect([op.duration_s, bed.duration_s]).toEqual([15, 120]);
    expect(expandRequest({ kind: "music", state: "success", description: "Win" }, lengths)[0].duration_s).toBe(20);
    // An explicit length on the request still wins
    expect(expandRequest({ kind: "music", description: "Mine", duration_s: 90 }, lengths)[0].duration_s).toBe(90);
  });
  it("ambience beds always loop and stay within the 30 s limit", () => {
    const [b] = expandRequest({ kind: "ambience_bed", description: "rain", duration_s: 90 });
    expect(b).toMatchObject({ loop: true, duration_s: 30, takes: 2 });
  });
  it("clamps takes", () => {
    expect(expandRequest({ kind: "fx", description: "door", takes: 50 })[0].takes).toBe(6);
  });
});

describe("generationPrompt", () => {
  it("asks the fight bed to stay steady and varies later takes", () => {
    const [, bed] = expandRequest({ kind: "music", state: "fight", description: "Fight in a mine" });
    const p0 = generationPrompt(bed, 0), p1 = generationPrompt(bed, 1);
    expect(p0).toMatch(/No build-up, no crescendo/);
    expect(p1).not.toBe(p0);
  });
  it("adds wordless choir guidance and exclusions", () => {
    const [s] = expandRequest({ kind: "music", description: "Dark hall", vocals: "wordless", exclude: ["instrumentation:drums"] });
    const p = generationPrompt(s);
    expect(p).toMatch(/no intelligible words/);
    expect(p).toMatch(/No drums\./);
  });
});

describe("matching", () => {
  const lib = [
    asset({ id: "dog", description: "large dog barking twice outdoors", category: "animal-dog", tags: ["element:dog"], duration_ms: 2500 }),
    asset({ id: "door", description: "heavy wooden door slams shut", category: "door-wood", duration_ms: 2500 }),
    asset({ id: "bed", kind: "ambience_bed", description: "rain on wooden shutters", category: "weather-rain", loop: true }),
    asset({ id: "bed-noloop", kind: "ambience_bed", description: "rain on wooden shutters", category: "weather-rain" }),
    asset({ id: "gone", description: "large dog barking", category: "animal-dog", status: "rejected" }),
  ];

  it("reuses a near-certain match without asking and offers it first", () => {
    const [spec] = expandRequest({ kind: "fx", description: "a large dog barking twice", tags: ["element:dog"] });
    expect(spec.category).toBe("animal-dog");
    const plan = planRequest(spec, lib);
    expect(plan.matches[0].asset.id).toBe("dog");
    expect(plan.reuse).toEqual(["dog"]);
    expect(plan).toMatchObject({ generate: 0, estimated_credits: 0 });
  });
  it("offers weaker matches but generates unless the GM picks one", () => {
    const [spec] = expandRequest({ kind: "fx", description: "dog barks" });
    const plan = planRequest(spec, lib);
    expect(plan.matches.map((m) => m.asset.id)).toEqual(["dog"]);
    expect(plan.matches[0].score).toBeLessThan(0.8);
    expect(plan).toMatchObject({ reuse: [], generate: 1 });
    expect(planRequest(spec, lib, { choice: { use: ["dog"] } })).toMatchObject({ reuse: ["dog"], generate: 0 });
  });
  it("ignores picks that do not fit the request", () => {
    const [spec] = expandRequest({ kind: "fx", description: "dog barks" });
    expect(planRequest(spec, lib, { choice: { use: ["door", "gone"] } })).toMatchObject({ reuse: [], generate: 1 });
  });
  it("never offers rejected assets or non-looping beds", () => {
    const [spec] = expandRequest({ kind: "ambience_bed", description: "rain on shutters" });
    expect(matchAssets(spec, lib).map((m) => m.asset.id)).toEqual(["bed"]);
    const [fx] = expandRequest({ kind: "fx", description: "large dog barking" });
    expect(matchAssets(fx, lib).map((m) => m.asset.id)).not.toContain("gone");
  });
  it("respects policies", () => {
    const [gen] = expandRequest({ kind: "fx", description: "a large dog barking twice", policy: "generate" });
    expect(planRequest(gen, lib)).toMatchObject({ reuse: [], generate: 1 });
    const [only] = expandRequest({ kind: "fx", description: "wolf howl", policy: "match_only" });
    expect(planRequest(only, lib)).toMatchObject({ reuse: [], generate: 0 });
  });
  it("keeps fight openers and beds apart and requires the state tag", () => {
    const music = [
      asset({ id: "op", kind: "music", role: "opener", description: "mine fight", tags: ["state:fight"], vocals: "none" }),
      asset({ id: "fb", kind: "music", role: "bed", description: "mine fight", tags: ["state:fight"], vocals: "none" }),
      asset({ id: "calm", kind: "music", description: "mine fight", vocals: "none" }),
    ];
    const [op, bed] = expandRequest({ kind: "music", state: "fight", description: "mine fight" });
    expect(matchAssets(op, music).map((m) => m.asset.id)).toEqual(["op"]);
    expect(matchAssets(bed, music).map((m) => m.asset.id)).toEqual(["fb"]);
  });
  it("text similarity ignores stop words and plural endings", () => {
    expect(textSimilarity("the dogs bark", "a dog barks")).toBe(1);
    expect(textSimilarity("rain", "fire")).toBe(0);
  });
});

describe("research cases (asset-reuse report, 2026-12-01)", () => {
  const fx = (id: string, description: string, kind: Asset["kind"] = "fx") =>
    asset({ id, kind, description, category: guessCategory(description, kind), loop: kind === "ambience_bed" || undefined });
  const ids = (kind: Asset["kind"], q: string, lib: Asset[]) => matchAssets(expandRequest({ kind, description: q })[0], lib).map((m) => m.asset.id);

  it("guesses categories that separate material and action", () => {
    expect(guessCategory("wooden door slam")).toBe("door-wood");
    expect(guessCategory("heavy metal door slam")).toBe("door-metal");
    expect(guessCategory("sword unsheathed")).toBe("weapon-unsheath");
    expect(guessCategory("sword clash")).toBe("weapon-sword");
    expect(guessCategory("hound baying in the distance")).toBe("animal-dog");
    // Ambience parts are elements of a place: both phrasings land in "crowd", so they can match.
    expect(guessCategory("tavern crowd chatter", "ambience_bed")).toBe("crowd");
    expect(guessCategory("busy inn, people talking", "ambience_bed")).toBe("crowd");
    expect(guessCategory("forest ambience at night, no birds", "ambience_bed")).toBe("amb-forest");
    expect(guessCategory("something indescribable")).toBe("other");
  });
  it("lets an animal named before any place or time decide, also for backgrounds", () => {
    expect(guessCategory("crickets chirping at night", "ambience_bed")).toBe("animal-insect");
    expect(guessCategory("horses grazing in a meadow", "ambience_bed")).toBe("animal-horse");
    expect(guessCategory("horses walking steadily, hoofbeats on a forest path", "ambience_bed")).toBe("animal-horse");
    expect(guessCategory("horses walking past on a forest path", "fx")).toBe("animal-horse");
    expect(guessCategory("husky barking and howling", "ambience_spot")).toBe("animal-dog");
    expect(guessCategory("riders arriving on horseback", "fx")).toBe("animal-horse");
    expect(guessCategory("travelling on horseback, steady hoofbeats", "ambience_bed")).toBe("animal-horse");
    expect(guessCategory("a fox calls in the woods", "ambience_spot")).toBe("animal-dog");
    expect(guessCategory("wolves howling in the wind", "ambience_spot")).toBe("animal-wolf");
    // A place or time named first stays the subject; animals are detail.
    expect(guessCategory("forest at night with owls and crickets", "ambience_bed")).toBe("amb-forest");
    expect(guessCategory("calm waves lapping on a shore with distant gulls", "ambience_bed")).toBe("amb-sea");
    expect(guessCategory("night camp, horses snorting nearby", "ambience_bed")).toBe("amb-night");
    expect(guessCategory("several people walking through crunching snow", "fx")).toBe("footsteps");
  });
  it("no longer reuses the wrong sound", () => {
    expect(ids("fx", "sword unsheathed", [fx("clash", "sword clash")])).toEqual([]);
    expect(ids("fx", "wooden door slam", [fx("metal", "heavy metal door slam")])).toEqual([]);
    expect(ids("ambience_bed", "calm forest ambience with birds", [fx("night", "forest ambience at night, no birds", "ambience_bed")])).toEqual([]);
  });
  it("still finds the right ones", () => {
    expect(ids("ambience_bed", "rain on shutters", [fx("rain", "heavy rain on wooden shutters", "ambience_bed")])).toEqual(["rain"]);
    expect(ids("ambience_bed", "forest at night without birds", [fx("night", "forest ambience at night, no birds", "ambience_bed")])).toEqual(["night"]);
  });
  it("splits negations", () => {
    const n = splitNegation("forest at night, no birds and wind");
    expect([...n.negated]).toEqual(["bird"]);
    expect(n.positive).toBe("forest at night and wind");
  });
  it("reuses the same sound planned for another place, and not a different sound of the same place", () => {
    // Generated assets carry the tags of the place they were planned for.
    const coins = { ...fx("coins", "A handful of coins dropped on a wooden table."), tags: ["place:mill", "mood:light-hearted"] };
    const creak = { ...fx("creak", "Heavy wooden door creaks open."), tags: ["place:mill", "mood:tense"] };
    const elsewhere = expandRequest({ kind: "fx", description: "A handful of coins dropped on a wooden table.", tags: ["place:cellar", "mood:tense"] })[0];
    expect(planRequest(elsewhere, [coins]).reuse).toEqual(["coins"]);
    const samePlace = expandRequest({ kind: "fx", description: "Heavy wooden door slams shut.", tags: ["place:mill", "mood:tense"] })[0];
    expect(planRequest(samePlace, [creak]).reuse).toEqual([]); // offered, but not reused without asking
    const tune = { ...asset({ id: "tune", kind: "music", description: "Light folk tune, fiddle and lute", moods: ["Calm"], vocals: "none" }), tags: ["place:mill", "state:normal"] };
    const again = expandRequest({ kind: "music", state: "normal", mood: "Calm", description: "Light folk tune, fiddle and lute", tags: ["place:cellar"], takes: 1 })[0];
    expect(planRequest(again, [tune]).reuse).toEqual(["tune"]);
  });
  it("does not call coins or footsteps a door because of a material", () => {
    expect(guessCategory("A handful of coins dropped on a wooden table.")).toBe("coins");
    expect(guessCategory("footsteps on a stone floor")).toBe("footsteps");
    expect(guessCategory("sword hits a wooden shield")).not.toMatch(/^door-/);
    expect(guessCategory("iron pot clatters on the floor")).not.toMatch(/^door-/);
    expect(guessCategory("the main gate opens")).toBe("door-metal");
    expect(guessCategory("a stone slab door grinds open")).toBe("door-stone");
  });
  it("negates every word joined by or/nor, and is not reused for the negated sound", () => {
    expect([...splitNegation("forest at night, no birds or insects").negated].sort()).toEqual(["bird", "insect"]);
    expect([...splitNegation("steady wind, no rain nor thunder").negated].sort()).toEqual(["rain", "thunder"]);
    expect(ids("ambience_bed", "forest at night, no birds or insects", [fx("buzz", "forest at night with insects buzzing", "ambience_bed")])).toEqual([]);
  });
  it("matches singular and plural, and -ing forms", () => {
    for (const [a, b] of [["horses", "horse"], ["waves", "wave"], ["trees", "tree"], ["flames", "flame"], ["voices", "voice"], ["wolves", "wolf"], ["dripping", "drip"], ["torches", "torch"], ["chiming", "chime"]])
      expect(textSimilarity(a, b)).toBe(1);
    expect(textSimilarity("falling", "fall")).toBe(1);
    expect(textSimilarity("hissing", "hiss")).toBe(1);
  });

  it("matches against accepted request texts (aliases)", () => {
    const hound = { ...fx("hound", "hound baying in the distance"), aliases: ["dog barking"] };
    const [spec] = expandRequest({ kind: "fx", description: "dog barking" });
    expect(matchAssets(spec, [hound])[0].score).toBe(1);
  });
});

describe("music mood, intensity and wear-out", () => {
  const m = (id: string, moods: string[], intensity?: "low" | "mid" | "high") =>
    asset({ id, kind: "music", vocals: "none", description: "mine exploration low strings", moods, intensity });
  const lib = [m("myst", ["Mystery"], "low"), m("danger", ["Danger"], "high"), m("both", ["Mystery", "Tense"], "high")];

  it("filters by mood and keeps intensity within one step", () => {
    const [spec] = expandRequest({ kind: "music", description: "mine exploration low strings", mood: "Mystery", intensity: "low" });
    expect(matchAssets(spec, lib).map((x) => x.asset.id)).toEqual(["myst"]);
    const [any] = expandRequest({ kind: "music", description: "mine exploration low strings", mood: "Mystery" });
    expect(matchAssets(any, lib).map((x) => x.asset.id).sort()).toEqual(["both", "myst"]);
  });
  it("normal music may be untagged, but never fight music", () => {
    const tagged = [...lib, asset({ id: "fight", kind: "music", vocals: "none", description: "mine exploration low strings", moods: ["Mystery"], tags: ["state:fight"] })];
    const [spec] = expandRequest({ kind: "music", state: "normal", description: "mine exploration low strings", mood: "Mystery" });
    expect(matchAssets(spec, tagged).map((x) => x.asset.id).sort()).toEqual(["both", "myst"]);
  });
  it("ignores moods outside the fixed list", () => {
    expect(expandRequest({ kind: "music", description: "x", mood: "Spooky" })[0].mood).toBeUndefined();
    expect(MUSIC_MOODS).toContain("Mystery");
  });
  it("counts music heard in many sessions as half a take", () => {
    const [spec] = expandRequest({ kind: "music", description: "mine exploration low strings", mood: "Mystery", takes: 2 });
    const fresh = planRequest(spec, lib, { choice: { use: ["myst", "both"] } });
    expect(fresh).toMatchObject({ generate: 0, worn: [] });
    const worn = planRequest(spec, lib, { choice: { use: ["myst", "both"] }, exposure: new Map([["myst", 6], ["both", 5]]) });
    expect(worn).toMatchObject({ generate: 1, worn: ["myst", "both"] });
  });
});

describe("a line with many takes", () => {
  it("is filled from the library when that has enough", () => {
    const spec = expandRequest({ kind: "music", description: "Slow northern folk, bowed cello", takes: 5 })[0];
    const lib = Array.from({ length: 5 }, (_, i): Asset => ({
      id: `t${i}`, kind: "music", title: `t${i}`, source: "generated", description: spec.description, vocals: "none", file: "", format: "mp3", bytes: 1, status: "active", created_at: "",
    }));
    const p = planRequest(spec, lib);
    expect(p.reuse).toHaveLength(5);
    expect(p).toMatchObject({ generate: 0, estimated_credits: 0 });
    expect(p.matches).toHaveLength(3); // the picker still shows the best three
  });
});
