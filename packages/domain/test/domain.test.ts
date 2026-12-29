import { describe, expect, it } from "vitest";
import {
  layerGain, gainToDisplay, LAYER_RANGE_DB,
  TRIANGLE, toPoint, toWeights, levels, faderToGain,
  pickNext, nextInSequence, moodFit, placeWithin, moveItem, openingMood, moodsInRow, assetTitle, freeAssetTitle, isDescriptionTitle, mergeScenes, emptyHistory, rating, score, waitCounts,
  nextSpotDelay, takeOrder, everyText, newId,
} from "../src";

const seq = (...xs: number[]) => { let i = 0; return () => xs[i++ % xs.length]; };

describe("balance triangle", () => {
  it("round-trips weights through points", () => {
    const w: [number, number, number] = [0.5, 0.3, 0.2];
    const [x, y] = toPoint(w);
    const back = toWeights(x, y);
    back.forEach((v, i) => expect(v).toBeCloseTo(w[i], 6));
  });
  it("vertices give a single layer", () => {
    expect(toWeights(...TRIANGLE[0])).toEqual([1, 0, 0]);
    const amb = toWeights(...TRIANGLE[1]);
    expect(amb[1]).toBeCloseTo(1);
  });
  it("clamps points outside the triangle", () => {
    const w = toWeights(-500, 900);
    expect(w.every((v) => v >= 0)).toBe(true);
    expect(w.reduce((a, b) => a + b)).toBeCloseTo(1);
  });
  it("centre means all layers at full level", () => {
    expect(levels([1 / 3, 1 / 3, 1 / 3])).toEqual([1, 1, 1]);
    expect(levels([0.5, 0.25, 0.25])).toEqual([1, 0.5, 0.5]);
  });
  it("fader taper: 0 is silent, 1 is unity, monotone", () => {
    expect(faderToGain(0)).toBe(0);
    expect(faderToGain(1)).toBeCloseTo(1);
    expect(faderToGain(0.5)).toBeLessThan(faderToGain(0.6));
    expect(faderToGain(0.5)).toBeCloseTo(Math.pow(10, -24 / 20));
  });
});

describe("layer gain (gentle triangle)", () => {
  const db = (g: number) => 20 * Math.log10(g);
  it("full level is unity, zero is silent", () => {
    expect(layerGain(1)).toBeCloseTo(1);
    expect(layerGain(0)).toBe(0);
  });
  it("a layer at a third of the loudest is still clearly audible (> -15 dB)", () => {
    expect(db(layerGain(1 / 3))).toBeGreaterThan(-15);
  });
  it("puck halfway from centre to the music corner keeps both other layers within 12 dB", () => {
    // centre (1/3,1/3,1/3) to vertex (1,0,0), halfway: (2/3,1/6,1/6) -> rel 0.25
    const w = [2 / 3, 1 / 6, 1 / 6] as const;
    const rel = w.map((x) => x / Math.max(...w));
    expect(db(layerGain(rel[1]))).toBeGreaterThan(-LAYER_RANGE_DB);
  });
  it("is monotone", () => {
    for (let r = 0.01; r < 1; r += 0.01) expect(layerGain(r + 0.01)).toBeGreaterThan(layerGain(r));
  });
  it("display follows a 40 dB scale", () => {
    expect(gainToDisplay(1)).toBe(100);
    expect(gainToDisplay(0.1)).toBe(50);
    expect(gainToDisplay(0)).toBe(0);
  });
});

describe("selection", () => {
  const c = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("never repeats the current track when there is another", () => {
    const h = emptyHistory();
    for (let i = 0; i < 50; i++) expect(pickNext(c, "Mystery", h, 0, "a")?.id).not.toBe("a");
  });
  it("excludes thumbed-down tracks", () => {
    const h = emptyHistory();
    h.excluded.add("b"); h.excluded.add("c");
    expect(pickNext(c, "Mystery", h, 0, "a")?.id).toBe("a");
    h.excluded.add("a");
    expect(pickNext(c, "Mystery", h, 0, "a")).toBeUndefined();
  });
  it("prefers tracks not played recently", () => {
    const h = emptyHistory();
    const now = 60 * 60 * 1000;
    h.played.push({ id: "b", at: now - 60_000 });
    // rng=0 picks the top-ranked candidate
    expect(pickNext(c, "Mystery", h, now, "a", () => 0)?.id).toBe("c");
  });
  it("prefers mood matches", () => {
    const h = emptyHistory();
    const m = [{ id: "x", moods: ["Horror"] }, { id: "y", moods: ["Epic"] }];
    expect(score(m[0], "Horror", h, 0)).toBeGreaterThan(score(m[1], "Horror", h, 0));
  });
  it("rating follows the formula and is clipped", () => {
    expect(rating({ ups: 1, downs: 0, skips: 0, plays: 1 })).toBeCloseTo(0.25);
    expect(rating({ ups: 0, downs: 9, skips: 0, plays: 0 })).toBe(-1);
  });
  it("sequence mode wraps and skips excluded pins", () => {
    const h = emptyHistory();
    h.excluded.add("b");
    expect(nextInSequence(["a", "b", "c"], h, "a")).toBe("c");
    expect(nextInSequence(["a", "b", "c"], h, "c")).toBe("a");
  });
  it("a mood leaves only the tracks tagged with it, else all of them", () => {
    const tags: Record<string, string[]> = { a: ["Mystery"], b: ["Sacred", "Calm"], c: [], d: ["Sacred"] };
    const of = (id: string) => tags[id];
    expect(moodFit(["a", "b", "c", "d"], of, "Sacred", new Set())).toEqual(["b", "d"]);
    // Untagged tracks do not fit; tracks set aside with a thumbs-down do not count.
    expect(moodFit(["a", "b", "c", "d"], of, "Sacred", new Set(["b", "d"]))).toEqual(["a", "b", "c", "d"]);
    expect(moodFit(["a", "c"], of, "Horror", new Set())).toEqual(["a", "c"]);
  });
  it("in order, a mood plays the next fitting track after the one playing", () => {
    const h = emptyHistory();
    expect(nextInSequence(["a", "b", "c", "d"], h, "b", new Set(["a", "d"]))).toBe("d");
    expect(nextInSequence(["a", "b", "c", "d"], h, "d", new Set(["a", "d"]))).toBe("a");
    expect(nextInSequence(["a", "b", "c", "d"], h, undefined, new Set(["c"]))).toBe("c");
  });
  it("the mood row shows the chosen mood and those with the most tracks that fit, the rest go behind More", () => {
    const m = (mood: string, count: number, width = 100) => ({ mood, count, width });
    const moods = [m("Light-hearted", 1, 140), m("Calm", 4), m("Mystery", 2), m("Tense", 1), m("Melancholy", 3, 130), m("Sacred", 1)];
    // Room for everything: all show, in their order.
    expect(moodsInRow(moods, "Calm", 900, 2, 90, true)).toEqual(moods.map((x) => x.mood));
    // 440 wide, More takes 90: Sacred (chosen), Calm (4), Melancholy (3) fit; Mystery (2) no longer does.
    expect(moodsInRow(moods, "Sacred", 440, 2, 90, true)).toEqual(["Calm", "Melancholy", "Sacred"]);
    // All would fit without More, and nothing else is behind it: no room is kept for it.
    expect(moodsInRow(moods.slice(1, 4), "Calm", 310, 2, 90, false)).toEqual(["Calm", "Mystery", "Tense"]);
    // However narrow, the chosen mood shows.
    expect(moodsInRow(moods, "Tense", 120, 2, 90, true)).toEqual(["Tense"]);
  });
  it("a scene opens on a mood its music has", () => {
    expect(openingMood("Light-hearted", [["Calm"], ["Calm"], ["Mystery"]])).toBe("Calm");
    expect(openingMood("Calm", [["Calm"], ["Mystery"], ["Mystery"]])).toBe("Calm");
    // No music, or none of it tagged: the scene's own mood stays.
    expect(openingMood("Horror", [])).toBe("Horror");
    expect(openingMood("Horror", [undefined, []])).toBe("Horror");
  });
  it("generated files are named after their plan line, else after their description", () => {
    const d = "Slow northern folk ambient with low bowed cello and soft frame drum";
    expect(assetTitle({ kind: "music", description: d, name: "Snow camp" }, 0)).toBe("Snow camp");
    expect(assetTitle({ kind: "music", description: d, name: "Snow camp" }, 2)).toBe("Snow camp #3");
    expect(assetTitle({ kind: "music", role: "opener", description: d, name: "Skirmish" }, 0)).toBe("Skirmish (fight opener)");
    expect(assetTitle({ kind: "stinger", description: "Short warm resolution" }, 1)).toBe("Short warm resolution (stinger) #2");
    // A take asked for alone is numbered past the takes there are.
    expect(freeAssetTitle({ kind: "music", description: d, name: "Snow camp" }, 0, ["Snow camp", "Snow camp #2"])).toBe("Snow camp #3");
    // Named after its description (cut at 48 characters), with or without role and number: nobody renamed it.
    const old = assetTitle({ kind: "music", role: "bed", description: d }, 3);
    expect(old).toBe("Slow northern folk ambient with low bowed cello… (fight) #4");
    expect(isDescriptionTitle(old, d)).toBe(true);
    expect(isDescriptionTitle("Birch Run (INC)", d)).toBe(false);
    expect(isDescriptionTitle("Snow camp #2", undefined)).toBe(false);
  });
  it("a thumbs-down on one device and one on another both hold after a sync", () => {
    const sc = (aside?: string[]) => [{ id: "s", name: "S", summary: "", default_mood: "Calm", slots: [{ state: "normal" as const, pins: ["a", "b", "c"], mode: "shuffle" as const, opener: null, ...(aside ? { aside } : {}) }], soundscapes: [], pads: [] }];
    const merged = mergeScenes(sc() as never, sc(["a"]) as never, sc(["b"]) as never);
    expect(merged[0].slots[0].aside?.sort()).toEqual(["a", "b"]);
    // Brought back here: it stays back although the other device still lists it.
    expect(mergeScenes(sc(["a"]) as never, sc() as never, sc(["a"]) as never)[0].slots[0].aside ?? []).toEqual([]);
  });
  it("a track dragged within one part of the playlist keeps its place among the others", () => {
    // Shown: fitting a c e, others b d. c dragged to the top of its part.
    expect(placeWithin(["a", "b", "c", "d", "e"], ["c", "a", "e"], "c")).toEqual(["c", "a", "b", "d", "e"]);
    // a dragged to the end of its part: right after e.
    expect(placeWithin(["a", "b", "c", "d", "e"], ["c", "e", "a"], "a")).toEqual(["b", "c", "d", "e", "a"]);
    expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  });
});

// Shuffle: a playlist of equals (the same mood, or none). The picker once kept equals in list
// order: an evening began with one of the first three tracks, ran down the list, and in a long
// list never reached the end, because the first tracks counted as fresh again after 30 minutes.
describe("shuffle", () => {
  /** The same numbers every run, so a failure can be repeated. */
  const seeded = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const list = (n: number, moods?: (i: number) => string[] | undefined) => Array.from({ length: n }, (_, i) => ({ id: String(i + 1), moods: moods?.(i) }));
  /** An evening with one playlist, as the live screen plays it: the next track is picked when one ends. */
  function evening(cands: { id: string; moods?: string[] }[], trackMin: number, picks: number, rng: () => number, mood = "Calm") {
    const h = emptyHistory();
    const order: string[] = [];
    for (let k = 0, now = 0; k < picks; k++, now += trackMin * 60_000) {
      const id = pickNext(cands, mood, h, now, order.at(-1), rng)!.id;
      h.played.push({ id, at: now });
      order.push(id);
    }
    return order;
  }
  const plays = (order: string[], n: number) => Array.from({ length: n }, (_, i) => order.filter((x) => x === String(i + 1)).length);
  /** Fewest other tracks between two plays of the same track. */
  const closest = (order: string[]) => {
    let min = Infinity;
    const last = new Map<string, number>();
    order.forEach((id, k) => { if (last.has(id)) min = Math.min(min, k - last.get(id)! - 1); last.set(id, k); });
    return min;
  };

  it("any track can open the evening, wherever it is in the list", () => {
    const rng = seeded(1);
    const opened = plays(Array.from({ length: 1200 }, () => evening(list(12), 4, 1, rng)[0]), 12);
    for (const n of opened) { expect(n).toBeGreaterThan(60); expect(n).toBeLessThan(140); } // 100 each on average
  });

  it("plays a long list to its end: no track is left out, none gets far ahead", () => {
    // Three hours each. 12 tracks of 4 minutes and 20 of 3: longer than the 30 minutes after which a track counts as fresh again.
    for (const [n, min, picks] of [[12, 4, 45], [20, 3, 60]] as const) {
      for (let seed = 1; seed <= 20; seed++) {
        const p = plays(evening(list(n), min, picks, seeded(seed)), n);
        expect(Math.min(...p)).toBeGreaterThanOrEqual(Math.floor(picks / n) - 1);
        expect(Math.max(...p) - Math.min(...p)).toBeLessThanOrEqual(3);
      }
    }
  });

  it("every track is heard before one repeats", () => {
    for (const n of [2, 3, 4, 5, 6, 12, 20]) {
      const firstPasses = new Set<string>();
      for (let seed = 1; seed <= 30; seed++) {
        const first = evening(list(n), 3, n, seeded(seed));
        expect(new Set(first).size).toBe(n);
        firstPasses.add(first.join(" "));
      }
      // ... and not in the same order every evening.
      expect(firstPasses.size).toBeGreaterThan(1);
    }
  });

  it("a track comes back only after most of the others", () => {
    for (let seed = 1; seed <= 20; seed++) {
      expect(closest(evening(list(12), 4, 90, seeded(seed)))).toBeGreaterThanOrEqual(8);
      expect(closest(evening(list(6), 4, 90, seeded(seed)))).toBeGreaterThanOrEqual(3);
      expect(closest(evening(list(4), 4, 90, seeded(seed)))).toBeGreaterThanOrEqual(2);
    }
  });

  it("a list of three keeps no fixed order, and two tracks do not take turns for long", () => {
    let back = 0, picks = 0, longestWait = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const o = evening(list(3), 4, 45, seeded(seed));
      const last = new Map<string, number>();
      o.forEach((id, k) => {
        if (k >= 2) { picks++; if (o[k - 2] === id) back++; }
        if (last.has(id)) longestWait = Math.max(longestWait, k - last.get(id)! - 1);
        last.set(id, k);
      });
    }
    expect(back).toBeGreaterThan(0); // no fixed rotation
    expect(back / picks).toBeLessThan(0.25); // mostly the one that waited longer
    expect(longestWait).toBeLessThanOrEqual(6); // 2 would be a strict rotation
  });

  it("among equals, tracks not heard yet come first, then those that waited longest", () => {
    const c = list(5);
    const h = emptyHistory();
    // The first three were heard, the last two of the list not: only those two can be next.
    for (const id of ["1", "2", "3"]) h.played.push({ id, at: 0 });
    for (let i = 0; i < 60; i++) expect(["4", "5"]).toContain(pickNext(c, "Calm", h, 60_000, "3")!.id);
    // All heard: the next is one of the two that waited longest (half of the four to choose from).
    for (const id of ["4", "5"]) h.played.push({ id, at: 60_000 });
    const next = new Set(Array.from({ length: 200 }, () => pickNext(c, "Calm", h, 120_000, "5")!.id));
    expect([...next].sort()).toEqual(["1", "2"]);
  });

  it("still plays music of the current mood first", () => {
    // The two Calm tracks are at the end of the list; the others fit worse.
    const c = list(6, (i) => (i >= 4 ? ["Calm"] : ["Danger"]));
    const rng = seeded(7);
    const first = Array.from({ length: 300 }, () => evening(c, 4, 2, rng));
    // By weight, not by rule: a Calm track opens about 9 evenings in 10, and the other Calm one
    // follows in about 7 of 10 (one worse-fitting track is among the few to draw from).
    expect(first.filter((o) => +o[0] >= 5).length).toBeGreaterThan(240);
    expect(first.filter((o) => +o[0] >= 5 && +o[1] >= 5).length).toBeGreaterThan(160);
  });

  it("leaves out what was thumbed down, also in a long list", () => {
    const h = emptyHistory();
    h.excluded = new Set(["2", "7"]);
    const o: string[] = [];
    const rng = seeded(3);
    for (let k = 0; k < 40; k++) { const id = pickNext(list(10), "Calm", h, k * 240_000, o.at(-1), rng)!.id; h.played.push({ id, at: k * 240_000 }); o.push(id); }
    expect(o).not.toContain("2");
    expect(o).not.toContain("7");
    expect(new Set(o).size).toBe(8);
  });

  // What the GM does to track 1 each time it comes up, counted as the live screen counts it
  // (a skip and a thumbs-up are noted while the track plays, the play when it ends).
  function eveningWith(n: number, trackMin: number, hours: number, rng: () => number, does: (time: number) => "skip" | "up" | undefined) {
    const c = list(n);
    const h = emptyHistory();
    const order: string[] = [];
    for (let now = 0, came = 0; now < hours * 3_600_000;) {
      const id = pickNext(c, "Calm", h, now, order.at(-1), rng)!.id;
      h.played.push({ id, at: now });
      const act = id === "1" ? does(++came) : undefined;
      const st = h.stats.get(id) ?? { ups: 0, downs: 0, skips: 0, plays: 0 };
      if (act === "skip") st.skips++;
      if (act === "up") st.ups++;
      st.plays++;
      h.stats.set(id, st);
      order.push(id);
      now += act === "skip" ? 20_000 : trackMin * 60_000;
    }
    return order;
  }
  /** How many other tracks played between the first and the second time track 1 came up. */
  const backAfter = (order: string[]) => { const a = order.indexOf("1"), b = order.indexOf("1", a + 1); return b < 0 ? Infinity : b - a - 1; };
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

  it("a skipped track comes round again, later than the others", () => {
    // Once, the small minus of a skip put the track behind all its equals for the rest of the
    // evening: in a list longer than half an hour it was not played again.
    for (const [n, min] of [[12, 4], [20, 3]]) {
      const rng = seeded(n);
      const plain = Array.from({ length: 40 }, () => backAfter(eveningWith(n, min, 3, rng, () => undefined)));
      const skipped = Array.from({ length: 40 }, () => backAfter(eveningWith(n, min, 3, rng, (time) => (time === 1 ? "skip" : undefined))));
      expect(Math.max(...skipped)).toBeLessThan(2 * n); // back within two rounds, every evening
      expect(mean(skipped)).toBeGreaterThan(mean(plain) + n / 6); // and later than a track that was not skipped
      expect(Math.min(...skipped)).toBeGreaterThanOrEqual(n - 1); // never ahead of its turn
    }
  });

  it("a track skipped every time still gets its turn, less often", () => {
    const rng = seeded(5);
    let mine = 0, others = 0;
    for (let e = 0; e < 20; e++) {
      const p = plays(eveningWith(12, 4, 3, rng, () => "skip"), 12);
      expect(p[0]).toBeGreaterThanOrEqual(2);
      mine += p[0];
      others += mean(p.slice(1));
    }
    // About three times for every four of another track.
    expect(mine).toBeLessThan(0.85 * others);
    expect(mine).toBeGreaterThan(0.6 * others);
  });

  it("a skip weighs little in a short list", () => {
    const rng = seeded(9);
    const o = Array.from({ length: 30 }, () => eveningWith(3, 4, 3, rng, (time) => (time === 1 ? "skip" : undefined))).flat();
    const share = o.filter((id) => id === "1").length / o.length;
    expect(share).toBeGreaterThan(0.28);
    expect(share).toBeLessThan(1 / 3);
  });

  it("a thumbs-up brings a track back sooner", () => {
    const rng = seeded(11);
    const plain = Array.from({ length: 40 }, () => backAfter(eveningWith(12, 4, 3, rng, () => undefined)));
    const liked = Array.from({ length: 40 }, () => backAfter(eveningWith(12, 4, 3, rng, (time) => (time === 1 ? "up" : undefined))));
    expect(mean(liked)).toBeLessThan(mean(plain) - 1);
    expect(Math.min(...liked)).toBeGreaterThanOrEqual(7); // not within the half hour after it played
  });

  it("many liked tracks play more often and leave none of the others out", () => {
    const rng = seeded(21);
    const c = list(24), liked = new Set(c.slice(0, 12).map((x) => x.id));
    let up = 0, rest = 0;
    for (let e = 0; e < 20; e++) {
      const h = emptyHistory(), n = new Map<string, number>();
      let last: string | undefined;
      for (let k = 0; k < 60; k++) {
        last = pickNext(c, "Calm", h, k * 240_000, last, rng)!.id;
        h.played.push({ id: last, at: k * 240_000 });
        const st = h.stats.get(last) ?? { ups: 0, downs: 0, skips: 0, plays: 0 };
        if (liked.has(last) && !st.ups) st.ups = 1;
        st.plays++;
        h.stats.set(last, st);
        n.set(last, (n.get(last) ?? 0) + 1);
      }
      expect(n.size).toBe(24); // every track of the list was heard that evening
      for (const [id, k] of n) if (liked.has(id)) up += k; else rest += k;
    }
    expect(up).toBeGreaterThan(rest * 1.1);
  });

  it("what counts against a track shortens its wait, and never to nothing", () => {
    expect(waitCounts(undefined)).toBe(1);
    expect(waitCounts({ ups: 1, downs: 0, skips: 0, plays: 1 })).toBeCloseTo(2 ** 0.75); // liked: its turn comes sooner
    expect(waitCounts({ ups: 0, downs: 0, skips: 1, plays: 1 })).toBeCloseTo(Math.SQRT1_2); // one skip: waits 1.4 times as long
    expect(waitCounts({ ups: 0, downs: 0, skips: 3, plays: 3 })).toBeCloseTo(0.5);
    expect(waitCounts({ ups: 0, downs: 9, skips: 0, plays: 0 })).toBeCloseTo(1 / 16);
    // Neither a skip nor a thumbs-up changes the score.
    const h = emptyHistory();
    h.stats.set("a", { ups: 0, downs: 0, skips: 1, plays: 1 });
    h.stats.set("b", { ups: 1, downs: 0, skips: 0, plays: 1 });
    expect(score({ id: "a" }, "Calm", h, 0)).toBe(score({ id: "c" }, "Calm", h, 0));
    expect(score({ id: "b" }, "Calm", h, 0)).toBe(score({ id: "c" }, "Calm", h, 0));
  });
});

describe("ambience helpers", () => {
  it("spot delay stays in range", () => {
    expect(nextSpotDelay([4, 12], () => 0)).toBe(4);
    expect(nextSpotDelay([4, 12], () => 1)).toBe(12);
  });
  it("next take avoids the previous one", () => {
    expect(takeOrder(["a", "b"], "a", undefined, seq(0, 0.9))).toEqual(["b", "a"]);
    expect(takeOrder(["a"], "a")).toEqual(["a"]);
  });
  it("tries takes that are in memory before those still to be loaded, the previous one last", () => {
    for (const r of [0, 0.5, 0.99]) expect(takeOrder(["a", "b", "c"], "a", (id) => id !== "b", () => r)).toEqual(["c", "b", "a"]);
  });
  it("formats intervals", () => {
    expect(everyText([4, 12])).toBe("every 4–12 s");
    expect(everyText([60, 180])).toBe("every 1–3 min");
  });
  it("ids are 26 chars and time-sortable", () => {
    expect(newId(1)).toHaveLength(26);
    expect(newId(1000) < newId(2000)).toBe(true);
  });
});
