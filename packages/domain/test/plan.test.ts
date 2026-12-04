import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildPlan, buildScenes, changePlaylist, checkRawPlan, rawPlanSchema, soundCategoryList, locateQuote, findQuotePage, paragraphs, itemRequest, expandRequest,
  neededItems, titleFromText, DEFAULT_SETTING, type Asset, type RawPlan,
} from "../src";

const fx = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8"));
const pages: string[] = fx("mill-pages.json");
const raw: RawPlan = fx("mill-raw.json");
let n = 0;
const ctx = (over = {}) => ({ pages, setting: { ...DEFAULT_SETTING }, newId: () => `id${++n}`, provider: "test", model: "m", ...over });

describe("quotes", () => {
  it("finds quotes across line breaks, hyphenation and quote marks", () => {
    expect(locateQuote(pages[2], "Ratten huschen über die Fässer.")).not.toBeNull();
    expect(locateQuote(pages[2], "ein langsames Schnarchen")).not.toBeNull();
    expect(locateQuote("Er sagt: „Einen Ring kann man nicht essen.“", "Einen Ring kann man nicht essen")).not.toBeNull();
    expect(locateQuote(pages[2], "Der Wurm brüllt.")).toBeNull();
  });
  it("maps back to the original text", () => {
    const t = "Mehlstaub hängt in der\nLuft, und irgendwo tropft es.";
    const [a, b] = locateQuote(t, "in der Luft")!;
    expect(t.slice(a, b)).toBe("in der\nLuft");
  });
  it("finds the page even when the planner's page is off", () => {
    expect(findQuotePage(pages, "Ist er wach, ein nasses Zischen.", 2)).toBe(3);
    expect(findQuotePage(pages, "nirgends", 2)).toBe(0);
  });
  it("joins hard-wrapped lines into paragraphs", () => {
    const p = paragraphs(pages[2]);
    expect(p.some((x) => x.includes("über die Fässer."))).toBe(true);
    expect(p.some((x) => x.includes("Schnarchen."))).toBe(true);
  });
});

describe("buildPlan", () => {
  it("accepts the recorded plan", () => {
    expect(checkRawPlan(raw)).toEqual([]);
    expect(checkRawPlan({ places: [{}] }).length).toBeGreaterThan(0);
  });

  it("checks answers against the schema, strict where buildPlan has no fallback", () => {
    const bad = JSON.parse(JSON.stringify(raw));
    bad.places[0].music[0].state = "chase";
    bad.places[0].ambience[0].type = "loop";
    bad.places[0].sounds[0].duration_s = "2";
    delete bad.places[1].sounds[0].prompt;
    const problems = checkRawPlan(bad);
    expect(problems).toContain('plan.places[0].music[0].state is "chase", not one of normal, fight, success');
    expect(problems).toContain('plan.places[0].ambience[0].type is "loop", not one of continuous, occasional');
    expect(problems).toContain("plan.places[0].sounds[0].duration_s should be a number");
    expect(problems).toContain("plan.places[1].sounds[0].prompt missing");
    expect(problems).toHaveLength(4);

    // Fields with a fallback in buildPlan never cause a (costly) retry
    const odd = JSON.parse(JSON.stringify(raw));
    odd.places[0].mood = "Gloomy";
    odd.places[0].ambience[0].category = "made-up";
    odd.places[0].music[0].intensity = "extreme";
    odd.sections[0].kind = "map";
    odd.places[0].extra_field = true;
    expect(checkRawPlan(odd)).toEqual([]);
  });

  it("verifies quotes, links routes and fills sections", () => {
    const p = buildPlan(raw, ctx());
    const [mill, cellar] = p.places;
    expect(mill.routes[0].to).toBe(cellar.id);
    const rats = cellar.items.find((i) => i.key === "rats")!;
    expect(rats.source).toEqual({ page: 3, quote: "Ratten huschen über die Fässer.", verified: true });
    const roar = cellar.items.find((i) => i.key === "roar")!;
    expect(roar.source?.verified).toBe(false);
    expect(p.warnings.join(" ")).toMatch(/1 quoted passages/);
    const birds = mill.items.find((i) => i.key === "birds")!;
    expect(birds.guess).toBe(true);
    expect(birds.source).toBeNull();
    expect(mill.items.find((i) => i.key === "drip")!.element!.interval_s).toEqual([5, 20]);
    expect(cellar.items.find((i) => i.key === "snore")!.element!.condition).toBe("Schläft der Wurm");
    expect(p.sections[2].text).toContain("Salzkeller");
    expect(p.sections[1].place_id).toBe(mill.id);
    expect(p.defaults.map((d) => d.state)).toEqual(["fight", "success"]);
  });

  it("carries sound categories and music moods, with fallbacks", () => {
    const p = buildPlan(raw, ctx());
    const [mill, cellar] = p.places;
    const get = (pl: typeof mill, k: string) => pl.items.find((i) => i.key === k)!;
    expect(get(mill, "wheel").category).toBe("water-flow");
    expect(get(mill, "birds").category).toBeUndefined(); // the server guesses it from the description
    expect(get(mill, "mill-normal")).toMatchObject({ mood: "Calm", intensity: "low" });
    expect(get(cellar, "cellar-normal").mood).toBe("Horror"); // the place's mood
    expect(get(cellar, "cellar-fight").mood).toBe("Horror");
    expect(p.defaults.map((d) => d.mood)).toEqual(["Danger", "Triumphant"]);
    const schema = JSON.stringify(rawPlanSchema());
    expect(schema).toContain('"Triumphant"');
    expect(soundCategoryList()).toContain("water-drip:");
  });

  it("leaves out guessed ambience and sounds when only the text counts", () => {
    const p = buildPlan(raw, ctx({ setting: { ...DEFAULT_SETTING, literal_only: true } }));
    expect(p.places[0].items.some((i) => i.key === "birds")).toBe(false);
  });

  it("keeps ids, assets and edits on re-planning and marks dropped things removed", () => {
    const first = buildPlan(raw, ctx());
    const mill = first.places[0];
    const wheel = mill.items.find((i) => i.key === "wheel")!;
    wheel.asset_ids = ["a1"];
    const music = mill.items.find((i) => i.key === "mill-normal")!;
    Object.assign(music, { prompt: "My own prompt", status: "on_demand", edited: true, mood: "Melancholy" });
    const drip = mill.items.find((i) => i.key === "drip")!;
    Object.assign(drip, { category: "weather-rain", edited: true });

    const again: RawPlan = structuredClone(raw);
    again.places[0].ambience[0].key = "water-wheel"; // same label, new key
    again.places[1].sounds = again.places[1].sounds.filter((s) => s.key !== "barrel");
    const second = buildPlan(again, ctx(), first);

    expect(second.places.map((p) => p.id)).toEqual(first.places.map((p) => p.id));
    const wheel2 = second.places[0].items.find((i) => i.label === "Mill wheel creaking")!;
    expect(wheel2.id).toBe(wheel.id);
    expect(wheel2.asset_ids).toEqual(["a1"]);
    const music2 = second.places[0].items.find((i) => i.key === "mill-normal")!;
    expect(music2).toMatchObject({ id: music.id, prompt: "My own prompt", status: "on_demand", edited: true, mood: "Melancholy" });
    expect(second.places[0].items.find((i) => i.key === "drip")!.category).toBe("weather-rain");
    const barrel = second.places[1].items.find((i) => i.key === "barrel")!;
    expect(barrel.removed).toBe(true);
    expect(second.defaults.map((d) => d.id)).toEqual(first.defaults.map((d) => d.id));
    expect(second.sections.map((s) => s.id)).toEqual(first.sections.map((s) => s.id));
  });

  it("keeps what the GM did by hand when planning again", () => {
    const first = buildPlan(raw, ctx());
    const [mill] = first.places;
    const coins = mill.items.find((i) => i.key === "coins")!;
    Object.assign(coins, { removed: true, removed_by_gm: true, edited: true });
    const wheel = mill.items.find((i) => i.key === "wheel")!;
    Object.assign(wheel, { label: "Mühlrad (mein Name)", label_by_gm: true });
    Object.assign(mill, { name: "Meine Mühle", name_by_gm: true, mood: "Tense", mood_by_gm: true });
    const drip = mill.items.find((i) => i.key === "drip")!;
    drip.asset_ids = ["paid"];

    const again: RawPlan = structuredClone(raw);
    again.places[0].ambience.find((a) => a.key === "drip")!.status = "on_demand"; // the planner changes its mind
    const second = buildPlan(again, ctx(), first);
    const [mill2] = second.places;
    expect(mill2).toMatchObject({ id: mill.id, name: "Meine Mühle", mood: "Tense" });
    const coins2 = mill2.items.filter((i) => i.key === "coins");
    expect(coins2).toHaveLength(1);
    expect(coins2[0]).toMatchObject({ id: coins.id, removed: true, removed_by_gm: true });
    expect(neededItems(second).some((i) => i.id === coins.id)).toBe(false); // not generated
    expect(mill2.items.find((i) => i.key === "wheel")!.label).toBe("Mühlrad (mein Name)");
    expect(mill2.items.find((i) => i.key === "drip")).toMatchObject({ asset_ids: ["paid"], status: "generate" }); // its audio stays in play
    // Plans saved before the marks existed: removed and edited counts as taken out by the GM.
    const old = structuredClone(first);
    const c = old.places[0].items.find((i) => i.key === "coins")!;
    delete c.removed_by_gm;
    expect(buildPlan(raw, ctx(), old).places[0].items.find((i) => i.key === "coins")!.removed).toBe(true);
  });

  it("brings back a line the planner dropped and proposes again, also one the GM had edited", () => {
    const first = buildPlan(raw, ctx());
    const coins = first.places[0].items.find((i) => i.key === "coins")!;
    Object.assign(coins, { prompt: "GM's coins", edited: true });
    const wheel = first.places[0].items.find((i) => i.key === "wheel")!;
    Object.assign(wheel, { removed: true, removed_by_gm: true, edited: true });
    // The planner leaves both out once ...
    const without: RawPlan = structuredClone(raw);
    for (const list of ["music", "ambience", "sounds"] as const)
      (without.places[0] as unknown as Record<string, { key: string }[]>)[list] = without.places[0][list].filter((x) => x.key !== "coins" && x.key !== "wheel");
    const second = buildPlan(without, ctx(), first);
    // ... which removes the line and says it was not the GM. (Without the mark, "removed and
    // edited" read as taken out by the GM, and the line stayed out for good.)
    expect(second.places[0].items.find((i) => i.key === "coins")).toMatchObject({ id: coins.id, removed: true, removed_by_gm: false });
    expect(second.places[0].items.find((i) => i.key === "wheel")).toMatchObject({ removed: true, removed_by_gm: true });
    // ... and proposes them again: the edited line is back with the GM's text, the one the GM took out stays out.
    const third = buildPlan(raw, ctx(), second);
    const back = third.places[0].items.filter((i) => i.key === "coins");
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ id: coins.id, prompt: "GM's coins", edited: true });
    expect(back[0].removed).toBeFalsy();
    expect(neededItems(third).some((i) => i.id === coins.id)).toBe(coins.status !== "on_demand");
    expect(third.places[0].items.find((i) => i.key === "wheel")).toMatchObject({ id: wheel.id, removed: true, removed_by_gm: true });
    // A line dropped while it was already out by the old rule (a plan from before the marks) stays the GM's.
    const old = structuredClone(first);
    const c = old.places[0].items.find((i) => i.key === "coins")!;
    Object.assign(c, { removed: true });
    expect(buildPlan(without, ctx(), old).places[0].items.find((i) => i.key === "coins")).toMatchObject({ removed: true, removed_by_gm: true });
  });

  it("pairs every key first, so a line matched by name cannot take another line's record", () => {
    const first = buildPlan(raw, ctx());
    const coins = first.places[0].items.find((i) => i.key === "coins")!;
    Object.assign(coins, { asset_ids: ["coin-file"], prompt: "GM's coins", edited: true });
    const again: RawPlan = structuredClone(raw);
    // A new sound listed before the coins, with the coins' old label.
    again.places[0].sounds.unshift({ ...again.places[0].sounds[0], key: "knock", label: coins.label, prompt: "Knock on wood" });
    const items = buildPlan(again, ctx(), first).places[0].items;
    expect(items.find((i) => i.key === "coins")).toMatchObject({ id: coins.id, asset_ids: ["coin-file"], prompt: "GM's coins" });
    expect(items.find((i) => i.key === "knock")!.id).not.toBe(coins.id);
  });

  it("gives two places with one key their own ids, and keeps a guessed line's record when only the text counts", () => {
    const dup: RawPlan = structuredClone(raw);
    dup.places[1].key = dup.places[0].key;
    expect(new Set(buildPlan(dup, ctx()).places.map((p) => p.id)).size).toBe(2);

    const first = buildPlan(raw, ctx());
    const birds = first.places[0].items.find((i) => i.key === "birds")!;
    birds.asset_ids = ["bird-file"];
    const strict = buildPlan(raw, ctx({ setting: { ...DEFAULT_SETTING, literal_only: true } }), first);
    expect(strict.places[0].items.find((i) => i.key === "birds")).toMatchObject({ id: birds.id, removed: true, asset_ids: ["bird-file"] });
    const relaxed = buildPlan(raw, ctx(), strict);
    expect(relaxed.places[0].items.find((i) => i.key === "birds")).toMatchObject({ id: birds.id, asset_ids: ["bird-file"] });
  });
});

describe("plan items as requests and scenes", () => {
  const plan = buildPlan(raw, ctx());
  const [mill, cellar] = plan.places;

  it("maps items to library requests", () => {
    const fight = cellar.items.find((i) => i.key === "cellar-fight")!;
    const specs = expandRequest(itemRequest(fight, cellar, DEFAULT_SETTING));
    expect(specs.map((s) => s.role)).toEqual(["opener", "bed"]);
    const drip = mill.items.find((i) => i.key === "drip")!;
    expect(itemRequest(drip, mill, DEFAULT_SETTING)).toMatchObject({ kind: "ambience_spot", tags: ["place:mill", "mood:light-hearted"], policy: "auto", category: "water-drip" });
    const music = mill.items.find((i) => i.key === "mill-normal")!;
    expect(expandRequest(itemRequest(music, mill, DEFAULT_SETTING))[0]).toMatchObject({ mood: "Calm", intensity: "low" });
    const birds = mill.items.find((i) => i.key === "birds")!;
    expect(expandRequest(itemRequest(birds, mill, DEFAULT_SETTING))[0].category).toBe("animal-bird");
    expect(itemRequest(drip, mill, { ...DEFAULT_SETTING, reuse_library: false }).policy).toBe("generate");
  });

  it("counts on-demand items as not needed", () => {
    const needed = neededItems(plan);
    expect(needed.some((i) => i.key === "hiss")).toBe(false);
    expect(needed.some((i) => i.key === "default-fight")).toBe(true);
  });

  it("builds live scenes with defaults for missing fight music", () => {
    const assets = new Map<string, Asset>();
    let k = 0;
    const give = (key: string, role?: "opener" | "bed") => {
      const item = [...plan.places.flatMap((p) => p.items), ...plan.defaults].find((i) => i.key === key)!;
      const id = `s${++k}`;
      item.asset_ids.push(id);
      assets.set(id, { id: `local-${id}`, kind: "music", title: key, source: "generated", file: "", format: "mp3", bytes: 1, status: "active", created_at: "", role });
    };
    give("mill-normal"); give("cellar-fight", "opener"); give("cellar-fight", "bed"); give("default-fight", "opener"); give("default-fight", "bed");
    give("wheel"); give("coins"); give("hiss");
    const scenes = buildScenes(plan, (id) => assets.get(id));
    const [s1, s2] = scenes;
    expect(s1.id).toBe(mill.id);
    expect(s1.slots.find((s) => s.state === "fight")).toMatchObject({ pins: ["local-s5"], opener: "local-s4" });
    expect(s2.slots.find((s) => s.state === "fight")).toMatchObject({ pins: ["local-s3"], opener: "local-s2" });
    expect(s1.soundscapes[0].elements.map((e) => e.label)).toEqual(["Mill wheel creaking"]);
    expect(s1.pads[0]).toMatchObject({ key: 1, label: "Coins on a table", asset_id: "local-s7" });
    expect(s2.soundscapes[0].elements).toEqual([]); // hiss is on demand
    expect(s1.routes).toEqual([cellar.id]);
  });
});

describe("a place's playlist set by hand", () => {
  const plan = buildPlan(raw, ctx());
  const [mill] = plan.places;
  const normal = mill.items.find((i) => i.key === "mill-normal")!;
  normal.asset_ids = ["g1", "g2"];
  plan.defaults.find((d) => d.state === "fight")!.asset_ids = ["df1"];
  const local = (id: string): Asset => ({ id: `L${id}`, kind: "music", title: id, source: "generated", file: "", format: "mp3", bytes: 1, status: "active", created_at: "" });
  const slot = (st: string, of = plan) => buildScenes(of, local)[0].slots.find((s) => s.state === st)!;
  const id = () => `m${++n}`;

  it("adds tracks, takes tracks out, orders them and sets shuffle or in order", () => {
    changePlaylist(plan, mill, "normal", { add: ["own1", "own2", "g1"] }, id);
    // g1 is the plan's own track: no second copy. The others form one line "added by hand".
    expect(mill.items.find((i) => i.manual)).toMatchObject({ layer: "music", state: "normal", status: "library", asset_ids: ["own1", "own2"] });
    expect(slot("normal")).toMatchObject({ pins: ["Lg1", "Lg2", "Lown1", "Lown2"], mode: "shuffle" });

    changePlaylist(plan, mill, "normal", { remove: ["g2", "own1"] }, id);
    expect(slot("normal").pins).toEqual(["Lg1", "Lown2"]);

    changePlaylist(plan, mill, "normal", { order: ["own2", "g1"], mode: "sequence" }, id);
    expect(slot("normal")).toMatchObject({ pins: ["Lown2", "Lg1"], mode: "sequence" });

    // A take generated later joins at the end; nothing the GM set is lost.
    normal.asset_ids.push("g3");
    expect(slot("normal").pins).toEqual(["Lown2", "Lg1", "Lg3"]);
  });

  it("adopts what a browser still holds without bringing back what was taken out", () => {
    changePlaylist(plan, mill, "normal", { adopt: ["g2", "own1", "own3"] }, id);
    expect(slot("normal").pins).toEqual(["Lown2", "Lg1", "Lg3", "Lown3"]);
    changePlaylist(plan, mill, "normal", { add: ["g2"] }, id); // adding on purpose brings it back
    expect(slot("normal").pins).toContain("Lg2");
  });

  it("keeps the default fight music next to a fight track added by hand, and retires an emptied line", () => {
    changePlaylist(plan, mill, "fight", { add: ["ownf"] }, id);
    expect(slot("fight").pins).toEqual(["Ldf1", "Lownf"]);
    changePlaylist(plan, mill, "fight", { remove: ["ownf"] }, id);
    expect(slot("fight").pins).toEqual(["Ldf1"]);
    // Nothing left in the line: it must not count as something to generate or to store.
    expect(mill.items.find((i) => i.manual && i.state === "fight")!.removed).toBe(true);
    expect(neededItems(plan).some((i) => i.manual && i.state === "fight")).toBe(false);
  });

  it("survives planning again", () => {
    const again = buildPlan(raw, ctx(), plan);
    const line = again.places[0].items.find((i) => i.manual && i.state === "normal")!;
    expect(line).toMatchObject({ asset_ids: ["own2", "own3"], manual: true });
    expect(line.removed).toBeFalsy();
    expect(again.places[0].music?.normal).toMatchObject({ order: ["own2", "g1"], mode: "sequence" });
    expect(slot("normal", again).pins).toEqual(slot("normal").pins);
  });
});

describe("a pasted adventure's name", () => {
  it("is its first line, without heading marks", () => {
    expect(titleFromText("\n\n# Die Salzmühle · ein kurzes Testabenteuer\nOrte, kein Ablauf.")).toBe("Die Salzmühle · ein kurzes Testabenteuer");
    expect(titleFromText("**The Barrow**\n\nA cold wind.")).toBe("The Barrow");
  });
  it("is cut at a word when the first line is a paragraph, and has a fallback", () => {
    const t = titleFromText("The company arrives at the camp of the Lossoth on a wintry coast after many days of travel through the snow.");
    expect(t.endsWith("…")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(61);
    expect(t).toBe("The company arrives at the camp of the Lossoth on a wintry…");
    expect(titleFromText("  \n --- \n")).toBe("Pasted adventure");
  });
});
