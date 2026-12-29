import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildPlan, buildScenes, mergeBuiltScenes, noteRemovedPlaces, planChanges, readRawPlan, restorePlan, changePlaylist, checkRawPlan, rawPlanSchema, soundCategoryList, locateQuote, findQuotePage, paragraphs, itemRequest, expandRequest,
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

describe("quotes from badly extracted text", () => {
  it("are found with split umlauts, other dashes and over a page break", () => {
    const book = ["Seite eins.\nDie Mu\u0308hle – alt und schief – steht am Fluss. Das Rad knarrt bei jeder\n1", "2\nUmdrehung und der Mül-", "ler schläft. Der ﬁnstere Keller."];
    expect(findQuotePage(book, "Die Mühle - alt und schief — steht", 1)).toBe(1);
    expect(findQuotePage(book, "knarrt bei jeder Umdrehung", 2)).toBe(1);
    expect(findQuotePage(book, "der Müller schläft", 3)).toBe(2);
    expect(findQuotePage(book, "Der finstere Keller", 1)).toBe(3);
    expect(findQuotePage(book, "Der Drache brüllt", 1)).toBe(0);
    const t = "Alte Mu\u0308hlen klappern";
    const [a, b] = locateQuote(t, "Mühlen")!;
    expect(t.slice(a, b)).toBe("Mu\u0308hlen");
  });
  it("prefer the page given when a passage stands on several", () => {
    expect(findQuotePage(["Es regnet hier.", "Nichts.", "Es regnet hier.", "Es regnet hier."], "Es regnet hier", 4)).toBe(4);
    expect(findQuotePage(["Es regnet hier.", "Nichts.", "Es regnet hier."], "Es regnet hier", 2)).toBe(1);
  });
  it("are looked up quickly in a long book", () => {
    const book = Array.from({ length: 300 }, (_, i) => `Seite ${i} `.repeat(300));
    const long: RawPlan = structuredClone(raw);
    long.places[0].sounds = Array.from({ length: 100 }, (_, i) => ({ ...raw.places[0].sounds[0], key: `s${i}`, quote: `nicht im Text ${i} vorhanden` }));
    const t0 = process.cpuUsage(); // not the clock: another program on the machine would count as well
    buildPlan(long, ctx({ pages: book }));
    expect(process.cpuUsage(t0).user / 1000).toBeLessThan(3000); // took seven seconds
  });
});

describe("only what the text describes", () => {
  const strict = { setting: { ...DEFAULT_SETTING, literal_only: true } };
  it("keeps a line with an invented quote on demand and says so", () => {
    const odd: RawPlan = structuredClone(raw);
    odd.places[0].sounds.push({ ...odd.places[0].sounds[0], key: "dragon", label: "Dragon roar", prompt: "A dragon roars", quote: "Der Drache brüllt über dem Tal", guess: false, status: "generate" });
    const p = buildPlan(odd, ctx(strict));
    expect(p.places[0].items.find((i) => i.key === "dragon")).toMatchObject({ status: "on_demand", source: { verified: false } });
    expect(p.warnings.join("; ")).toMatch(/on demand: “Dragon roar”/);
    expect(p.places[0].items.find((i) => i.key === "coins")!.status).toBe("generate");
    expect(buildPlan(odd, ctx()).places[0].items.find((i) => i.key === "dragon")!.status).toBe("generate");
    // The GM's own decision counts more.
    p.places[0].items.find((i) => i.key === "dragon")!.status = "generate";
    p.places[0].items.find((i) => i.key === "dragon")!.edited = true;
    expect(buildPlan(odd, ctx(strict), p).places[0].items.find((i) => i.key === "dragon")!.status).toBe("generate");
  });
});

describe("planning again", () => {
  it("keeps what the GM did to the fallback music", () => {
    const first = buildPlan(raw, ctx());
    Object.assign(first.defaults[0], { removed: true, removed_by_gm: true, edited: true });
    Object.assign(first.defaults[1], { label: "Hurra", label_by_gm: true, mood: "Epic", edited: true, asset_ids: ["s1"] });
    const second = buildPlan(raw, ctx(), first);
    expect(second.defaults[0]).toMatchObject({ id: first.defaults[0].id, removed: true, removed_by_gm: true });
    expect(neededItems(second).some((i) => i.id === first.defaults[0].id)).toBe(false);
    expect(second.defaults[1]).toMatchObject({ id: first.defaults[1].id, label: "Hurra", mood: "Epic", asset_ids: ["s1"] });
  });

  it("does not give a line the files of another kind of sound", () => {
    const first = buildPlan(raw, ctx());
    const wheel = first.places[0].items.find((i) => i.key === "wheel")!;
    wheel.asset_ids = ["bed"];
    const again: RawPlan = structuredClone(raw);
    Object.assign(again.places[0].ambience.find((a) => a.key === "wheel")!, { label: "Dog bark", prompt: "One dog barks in the yard", type: "occasional", interval_min_s: 8, interval_max_s: 20 });
    const second = buildPlan(again, ctx(), first);
    const bark = second.places[0].items.find((i) => i.label === "Dog bark")!;
    expect(bark.asset_ids).toEqual([]);
    expect(bark.id).not.toBe(wheel.id);
    expect(second.places[0].items.find((i) => i.id === wheel.id)).toMatchObject({ removed: true, removed_by_gm: false, asset_ids: ["bed"] });
    expect(second.warnings.join()).toMatch(/another kind of line/);
    // Planned as before again, the old line is back with its file.
    expect(buildPlan(raw, ctx(), second).places[0].items.filter((i) => i.key === "wheel" && !i.removed)).toMatchObject([{ id: wheel.id, asset_ids: ["bed"] }]);
  });

  it("asks for a listen when the same kind of line describes something else", () => {
    const first = buildPlan(raw, ctx());
    first.places[0].items.find((i) => i.key === "wheel")!.asset_ids = ["bed"];
    const again: RawPlan = structuredClone(raw);
    Object.assign(again.places[0].ambience.find((a) => a.key === "wheel")!, { label: "Rain", prompt: "Steady rain on leaves" });
    expect(buildPlan(again, ctx(), first).places[0].items.find((i) => i.key === "wheel")).toMatchObject({ asset_ids: ["bed"], file_check: true });
    expect(buildPlan(raw, ctx(), first).places[0].items.find((i) => i.key === "wheel")!.file_check).toBeUndefined();
  });

  it("pairs the backgrounds of a place by key before by name", () => {
    const a: RawPlan = structuredClone(raw), b: RawPlan = structuredClone(raw);
    a.places[0].soundscapes = [{ key: "hall", name: "Hall" }, { key: "gate", name: "Gate" }];
    b.places[0].soundscapes = [{ key: "old-hall", name: "Gate" }, { key: "gate", name: "Outer gate" }];
    const first = buildPlan(a, ctx()), second = buildPlan(b, ctx(), first);
    expect(second.places[0].soundscapes[1].id).toBe(first.places[0].soundscapes[1].id);
    expect(second.places[0].soundscapes[0].id).not.toBe(first.places[0].soundscapes[1].id);
  });
});

describe("a place the GM took out", () => {
  it("is known from the saved scenes and stays out: no scene, no sounds, also after planning again", () => {
    const plan = buildPlan(raw, ctx());
    const [mill, cellar] = plan.places;
    const needed = neededItems(plan).length;
    expect(noteRemovedPlaces(plan, [mill.id, cellar.id, "own"], [mill.id])).toBe(true);
    expect(cellar).toMatchObject({ removed: true, removed_by_gm: true });
    expect(neededItems(plan).length).toBeLessThan(needed);
    expect(buildScenes(plan, () => undefined).map((s) => [s.id, s.routes])).toEqual([[mill.id, []]]);
    const again = buildPlan(raw, ctx(), plan);
    expect(again.places.find((p) => p.id === cellar.id)).toMatchObject({ removed: true, removed_by_gm: true });
    // A plan that leaves it out and a later one that has it change nothing about that.
    const without: RawPlan = { ...structuredClone(raw), places: [structuredClone(raw.places[0])] };
    const later = buildPlan(raw, ctx(), buildPlan(without, ctx(), again));
    expect(mergeBuiltScenes([], buildScenes(later, () => undefined)).map((s) => s.id)).toEqual([mill.id]);
    // A place that never had a scene is not taken for removed; a scene that is there again is back.
    expect(noteRemovedPlaces(later, [mill.id], [mill.id])).toBe(false);
    expect(noteRemovedPlaces(later, [mill.id], [mill.id, cellar.id])).toBe(true);
    expect(buildScenes(later, () => undefined)).toHaveLength(2);
  });
});

describe("going back to the previous plan", () => {
  it("brings back places and lines, with files and GM changes made since", () => {
    const first = buildPlan(raw, ctx());
    const [mill, cellar] = first.places;
    const other: RawPlan = structuredClone(raw);
    other.places[1] = { ...structuredClone(raw.places[1]), key: "attic", name: "Attic" };
    other.places[0].sounds = other.places[0].sounds.filter((s) => s.key !== "coins");
    other.places[0].sounds.push({ ...raw.places[0].sounds[0], key: "bell", label: "Bell", prompt: "A small bell" });
    const second = buildPlan(other, ctx(), first);
    expect(planChanges(first, second)).toEqual({ places_added: ["Attic"], places_dropped: [cellar.name], lines_added: 1, lines_dropped: 1 });
    const now = second.places[0];
    now.items.find((i) => i.key === "wheel")!.asset_ids = ["made-since"];
    Object.assign(now.items.find((i) => i.key === "drip")!, { prompt: "GM drip", edited: true });
    changePlaylist(second, now, "normal", { add: ["own"] }, () => "manual");

    const back = restorePlan(first, second);
    const live = back.places.filter((p) => !p.removed);
    expect(live.map((p) => p.id)).toEqual([mill.id, cellar.id]);
    const items = live[0].items;
    expect(items.find((i) => i.key === "coins")!.removed).toBeFalsy();
    expect(items.find((i) => i.key === "bell")).toMatchObject({ removed: true, removed_by_gm: false });
    expect(items.find((i) => i.key === "wheel")!.asset_ids).toEqual(["made-since"]);
    expect(items.find((i) => i.key === "drip")!.prompt).toBe("GM drip");
    expect(items.find((i) => i.manual)!.asset_ids).toEqual(["own"]);
    // And forward again.
    const forward = restorePlan(second, back);
    expect(forward.places.filter((p) => !p.removed).map((p) => p.name)).toEqual([mill.name, "Attic"]);
    expect(forward.places[0].items.find((i) => i.key === "bell")!.removed).toBeFalsy();
  });
});

describe("readRawPlan", () => {
  it("reads the recorded plan unchanged in effect", () => {
    const r = readRawPlan(raw);
    expect(r).toMatchObject({ problems: [], warnings: [] });
    const strip = (p: unknown) => JSON.parse(JSON.stringify(p, (k, v) => (k === "id" || k === "to" || k === "soundscape_id" || k === "place_id" || k === "at" ? undefined : v)));
    expect(strip(buildPlan(r.plan!, ctx()))).toEqual(strip(buildPlan(raw, ctx())));
  });
  it("mends numbers and missing optional fields and leaves out only the lines it cannot read", () => {
    const odd = JSON.parse(JSON.stringify(raw));
    odd.places[0].planned_minutes = 7.5;
    odd.places[0].page_from = "1";
    delete odd.places[0].ambience[0].condition;
    delete odd.places[0].ambience[0].default_on;
    delete odd.places[0].routes;
    delete odd.defaults;
    odd.places[1].sounds[0].prompt = "";
    odd.places[1].music[0].state = "chase";
    odd.places.push("nonsense");
    const r = readRawPlan(odd);
    expect(r.problems).toEqual([]);
    expect(checkRawPlan({ ...r.plan, places: r.plan!.places.map((p) => ({ ...p, music: [] })) })).toEqual([]);
    expect(r.plan!.places[0]).toMatchObject({ planned_minutes: 8, page_from: 1, routes: [] });
    expect(r.plan!.places[0].ambience[0]).toMatchObject({ condition: "", default_on: true });
    expect(r.plan!.places[1].sounds).toHaveLength(raw.places[1].sounds.length - 1);
    expect(r.warnings).toHaveLength(2);
    expect(buildPlan(r.plan!, ctx({ notes: r.warnings })).warnings).toEqual(expect.arrayContaining(r.warnings));
  });
  it("refuses an answer without places, without lines, or mostly unreadable", () => {
    expect(readRawPlan({ ...raw, places: [] }).problems[0]).toMatch(/places is empty/);
    expect(checkRawPlan({ ...raw, places: [] })).toHaveLength(1);
    expect(readRawPlan([]).plan).toBeNull();
    expect(readRawPlan({ places: [{ name: "Mill" }] }).problems.length).toBeGreaterThan(0);
    const bad = JSON.parse(JSON.stringify(raw));
    for (const p of bad.places) for (const k of ["music", "ambience", "sounds"]) for (const i of p[k]) if (i.key !== "coins") delete i.prompt;
    expect(readRawPlan(bad).plan).toBeNull();
  });
});
