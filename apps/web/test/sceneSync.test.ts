import { beforeEach, describe, expect, it } from "vitest";
import { browser, FakeServer, pause, scene, serverAsset, sha, tab, use, type Tab } from "./browser";

let server: FakeServer;
beforeEach(() => { server = new FakeServer(); server.install(); });

const pinsHere = async (t: Tab, i = 0) => (await t.setupStore.get())!.scenes[i].slots[0].pins;
const titles = async (t: Tab) => (await pinsHere(t)).map((id) => t.lib.get(id)?.title ?? "?");
const pinsThere = () => server.doc.scenes![0].slots[0].pins;
const own = (t: Tab, title: string) => t.lib.add(new Blob([title]), "music", title, "imported", { format: "mp3", loudness_lufs: -20, audible_end_ms: 1 });
const addPin = (t: Tab, id: string) => t.setupStore.update((s) => { s.scenes[0].slots[0].pins.push(id); });
const start = (t: Tab, scenes = [scene("A")]) => t.setupStore.replace({ id: "current", name: "Adventure", scenes, adventure_id: "adv" });
/** The sync and what it starts beside itself (uploads, downloads) are through. */
const settled = async (t: Tab) => { await t.sync.settle(); await t.sync.files(); };

describe("an edit while a sync runs", () => {
  // Reproduced in the review: the sync checked, then listed the new files one by one, then wrote what it had read before.
  for (const by of ["screen", "live screen"] as const)
    it(`from the ${by} is kept, whenever it comes`, async () => {
      for (let delay = 0; delay < 12; delay++) {
        server = new FakeServer(); server.install();
        const t = await tab(browser());
        await start(t, [scene("A"), scene("B")]);
        server.add(serverAsset(50));
        const sound = (await t.lib.placeholder(serverAsset(50))).id;
        await t.sync.now();
        const pins = Array.from({ length: 12 }, (_, i) => { server.add(serverAsset(i + 1)); return sha(i + 1); });
        server.doc.scenes![1].slots[0].pins = pins;
        server.doc.version++;
        const run = t.sync.now();
        await pause(delay);
        await (by === "screen" ? t.setupStore.update((s) => { s.scenes[0].name = "EDITED"; }) : t.ctrl.assignPad(sound, "EDITED", 1, { sceneId: "A", state: "normal", scapeSceneId: "", soundscapeId: "" }));
        await run;
        await t.sync.now();
        const a = (await t.setupStore.get())!.scenes[0];
        expect(by === "screen" ? a.name : a.pads[0].label, `edit after ${delay} ms`).toBe("EDITED");
        expect(await pinsHere(t, 1)).toHaveLength(12);
      }
    });
});

describe("two tabs of one browser", () => {
  it("a file added in one tab is not removed by a sync of the other", async () => {
    const b = browser();
    const A = await tab(b);
    await start(A);
    await A.sync.now();
    const B = await tab(b);
    await B.sync.now();
    const song = await own(A, "New song");
    await addPin(A, song.id);
    await settled(A);
    expect(pinsThere()).toHaveLength(1);
    await B.sync.now();
    expect(pinsThere()).toHaveLength(1);
    expect(await titles(A)).toEqual(["New song"]);
  });

  it("nor when the other tab never heard of it", async () => {
    const b = browser();
    const A = await tab(b);
    await start(A);
    const song = await own(A, "New song");
    await addPin(A, song.id);
    await settled(A);
    const B = await tab(b);
    // The catalogue of B lost the file, in memory and in storage (a failed write, a part of the data gone).
    (B.lib as unknown as { map: Map<string, unknown> }).map.clear();
    await B.db.assets.delete(song.id);
    await B.sync.now();
    expect(pinsThere()).toHaveLength(1);
    // And with a base from before file names were kept in it.
    const key = B.db.syncBaseKey("adv"), base = JSON.parse(b.ls.getItem(key)!);
    delete base.refs;
    b.ls.setItem(key, JSON.stringify(base));
    await addPin(B, "lost-id");
    await B.sync.now();
    expect(pinsThere()).toHaveLength(1);
  });
});

describe("a file whose upload broke off", () => {
  const POST = /^POST .*api\/assets/;
  /** An own file in the scenes whose upload failed, and the way to let the next one through. */
  const failedOnce = async (answer: () => Response) => {
    server.rules.push({ match: /api\/assets\?/, method: "POST", answer });
    const t = await tab(browser());
    await start(t);
    await addPin(t, (await own(t, "Own song")).id);
    await settled(t);
    expect(pinsThere()).toHaveLength(0);
    const tried = server.count(POST);
    await t.sync.now(); await t.sync.files();
    expect(server.count(POST), "not with every sync").toBe(tried);
    return { t, tried };
  };
  const cut = () => { throw new TypeError("fetch failed"); };
  const badGateway = () => new Response("<html>", { status: 502 });

  it("goes as soon as the server is back", async () => {
    const { t } = await failedOnce(cut);
    server.rules = [];
    t.sync.serverBack(0);
    await expect.poll(() => pinsThere().length).toBe(1);
  });

  it("goes when the scenes here are to make room for others", async () => {
    for (const answer of [cut, badGateway]) {
      server = new FakeServer(); server.install();
      const { t } = await failedOnce(answer);
      server.rules = [];
      expect(await t.sync.settle()).toBe(true);
      expect(pinsThere()).toHaveLength(1);
    }
  });

  it("is not sent over and over when a gateway refuses it and the server seems to come back each time", async () => {
    const { t, tried } = await failedOnce(badGateway);
    for (let i = 0; i < 3; i++) { t.sync.serverBack(0); await pause(5); await t.sync.now(); await t.sync.files(); }
    expect(server.count(POST)).toBe(tried);
  });
});

describe("a file that cannot be uploaded", () => {
  const refuse = () => server.rules.push({ match: /api\/assets\?/, method: "POST", answer: () => Response.json({ error: "The file is too large (limit 200 MB).", code: "too_large" }, { status: 413 }) });

  it("does not hold back the other changes, stays here, and is named", async () => {
    refuse();
    const t = await tab(browser());
    server.add(serverAsset(1));
    await start(t);
    await addPin(t, (await t.lib.placeholder(serverAsset(1))).id);
    const big = await own(t, "Big one");
    await addPin(t, big.id);
    await t.setupStore.update((s) => { s.scenes[0].summary = "unrelated"; });
    expect(await t.sync.settle()).toBe(false);
    expect(server.doc.scenes![0].summary).toBe("unrelated");
    expect(pinsThere()).toEqual([sha(1)]);
    expect(await titles(t)).toEqual(["Song 1", "Big one"]);
    expect(t.sync.stuck().map((x) => x.asset.title)).toEqual(["Big one"]);
    await t.sync.files();
    expect(t.sync.status.text).toContain("Big one");
    // Too large stays too large: it is not sent again with every sync.
    const n = server.count(/^POST .*api\/assets/);
    await t.sync.now(); await t.sync.files(); await t.sync.now(); await t.sync.files();
    expect(server.count(/^POST .*api\/assets/)).toBe(n);
  });

  it("is never lost to what another browser does, and arrives there once it can be sent", async () => {
    refuse();
    const ba = browser(), bb = browser();
    server.add(serverAsset(1), new Blob(["abcd"])); server.add(serverAsset(2), new Blob(["abcd"]));
    const A = await tab(ba);
    const s1 = await A.lib.placeholder(serverAsset(1));
    await start(A, [scene("A", {
      slots: [{ state: "normal", pins: [s1.id], mode: "shuffle" }, { state: "fight", pins: [], mode: "shuffle", opener: s1.id }],
      pads: scene("A").pads.map((p) => (p.key === 1 ? { key: 1, label: "Door", asset_id: s1.id } : p)),
    })]);
    await settled(A);
    const B = await tab(bb);
    await start(B, []);
    await B.sync.now();

    use(ba);
    const big = await own(A, "Big one");
    await A.setupStore.update((s) => {
      const a = s.scenes[0];
      a.slots[0].pins.push(big.id);
      a.slots[1].opener = big.id;
      a.pads[0] = { key: 1, label: "Big", asset_id: big.id };
      a.soundscapes.push({ id: "bed", name: "Bed", elements: [{ id: "el", label: "Rain", type: "continuous", assets: [big.id], default_on: true, level: 1 }] });
    });
    await A.sync.settle();
    // What it replaced stays on the server until the new file is there.
    expect(server.doc.scenes![0].slots[1].opener).toBe(sha(1));
    expect(server.doc.scenes![0].pads[0].asset_id).toBe(sha(1));

    use(bb);
    await B.sync.now();
    const s2 = await B.lib.placeholder(serverAsset(2));
    await B.setupStore.update((s) => { s.scenes[0].name = "Named by B"; s.scenes[0].slots[0].pins.push(s2.id); });
    await B.sync.now();

    const check = async (n: number) => {
      const a = (await A.setupStore.get())!.scenes[0];
      expect(a.name).toBe("Named by B");
      expect(a.slots[0].pins.map((id) => A.lib.get(id)?.title).sort()).toEqual(["Big one", "Song 1", "Song 2"]);
      expect([a.slots[1].opener, a.pads[0].asset_id, a.pads[0].label, a.soundscapes[0].elements[0].assets], `round ${n}`).toEqual([big.id, big.id, "Big", [big.id]]);
    };
    use(ba);
    for (let i = 0; i < 4; i++) { await A.sync.now(); await check(i); }
    const v = server.doc.version;
    await A.sync.now();
    expect(server.doc.version, "nothing new, nothing sent").toBe(v);

    server.rules = [];
    expect(await A.sync.retryStuck()).toBe(true);
    await check(9);
    use(bb);
    await B.sync.now();
    const there = (await B.setupStore.get())!.scenes[0];
    const name = (id?: string | null) => B.lib.get(id)?.title;
    expect([name(there.slots[1].opener), name(there.pads[0].asset_id), name(there.soundscapes[0].elements[0].assets[0])]).toEqual(["Big one", "Big one", "Big one"]);
    expect(there.slots[0].pins.map(name).sort()).toEqual(["Big one", "Song 1", "Song 2"]);
  });

  it("missing from this browser: the scenes go all the same", async () => {
    const t = await tab(browser());
    await start(t);
    const gone = await own(t, "Gone");
    await t.db.files.delete(gone.file);
    await addPin(t, gone.id);
    await t.sync.settle();
    expect(server.doc.scenes).toHaveLength(1);
    expect(t.sync.stuck()[0].text).toMatch(/missing/);
  });

  it("taken out of the scenes, it leaves no trace of the problem", async () => {
    refuse();
    const t = await tab(browser());
    await start(t);
    const big = await own(t, "Big one");
    await addPin(t, big.id);
    await t.sync.settle();
    await t.sync.takeOut(big.id);
    expect(await pinsHere(t)).toEqual([]);
    expect(await t.sync.settle()).toBe(true);
    expect(t.sync.stuck()).toEqual([]);
  });
});

describe("scenes from the server", () => {
  it("keep a file the server cannot name, instead of reporting it as removed", async () => {
    server.doc = { version: 3, scenes: [scene("A", { slots: [{ state: "normal", pins: [sha(77)], mode: "shuffle" }] })] };
    const t = await tab(browser());
    await start(t, []);
    await t.sync.now();
    await t.setupStore.update((s) => { s.scenes[0].name = "x"; });
    await t.sync.now();
    expect(server.doc.scenes![0].name).toBe("x");
    expect(pinsThere()).toEqual([sha(77)]);
  });

  it("the last scene removed by hand stays removed; an empty browser removes nothing", async () => {
    server.doc = { version: 3, scenes: [scene("A")] };
    const t = await tab(browser());
    await start(t, []);
    await t.sync.now();
    expect((await t.setupStore.get())!.scenes).toHaveLength(1);
    await t.setupStore.update((s) => { s.scenes = []; s.emptied_by_gm = true; });
    await t.sync.now();
    expect(server.doc.scenes).toEqual([]);
  });

  it("built by hand get an id of their own with the first sync", async () => {
    const t = await tab(browser());
    let made = "";
    server.name = undefined as never;
    server.rules.push({ match: /by-hand/, answer: (i) => { const b = JSON.parse(i.body as string); made = b.id; server.name = b.name; return Response.json({ adventure: b }); } });
    await t.setupStore.replace({ id: "current", name: "Mine", scenes: [scene("A")] });
    await t.sync.now();
    const s = (await t.setupStore.get())!;
    expect(s.by_hand && s.adventure_id === made && !!made).toBe(true);
    expect(server.doc.scenes).toHaveLength(1);
  });
});

describe("going back to an earlier version", () => {
  /** The server's side of a restore: the old content as the next version. */
  const restorable = () => {
    const kept: { version: number; scenes: unknown }[] = [];
    server.rules.push({ match: /versions\/\d+\/restore/, answer: () => {
      kept.push(structuredClone(server.doc));
      server.doc = { version: server.doc.version + 1, scenes: structuredClone(first) };
      return Response.json({ version: server.doc.version, restored: 1 });
    } });
    let first = null as typeof server.doc.scenes;
    return { kept, asFirst: () => { first = structuredClone(server.doc.scenes); } };
  };

  it("is taken over here as it was; what was not sent yet is a version of its own, not mixed in", async () => {
    const t = await tab(browser());
    const { restoreScenes } = await import("../src/store/kept");
    const v = restorable();
    await start(t, [scene("A"), scene("B")]);
    await t.sync.now();
    v.asFirst();
    await t.setupStore.update((s) => { s.scenes = [{ ...s.scenes[0], name: "Renamed" }, scene("C")]; }); // B gone, C new, A renamed; not synced yet
    await restoreScenes(t.sync, "adv", 1);
    expect((v.kept[0].scenes as { name: string }[]).map((s) => s.name)).toEqual(["Renamed", "C"]);
    expect((await t.setupStore.get())!.scenes.map((s) => s.name)).toEqual(["A", "B"]);
    expect(server.doc.scenes!.map((s) => s.name)).toEqual(["A", "B"]);
    // And it stays: the next syncs have nothing to say.
    const puts = server.count(/^PUT/);
    await t.sync.now();
    expect(server.count(/^PUT/)).toBe(puts);
  });

  it("does nothing while changes here cannot be sent", async () => {
    const t = await tab(browser());
    const { restoreScenes } = await import("../src/store/kept");
    await start(t);
    await t.sync.now();
    await t.setupStore.update((s) => { s.scenes[0].name = "Edited"; });
    server.rules.push({ match: /api\/scenes/, method: "PUT", answer: () => { throw new TypeError("no network"); } });
    await expect(restoreScenes(t.sync, "adv", 1)).rejects.toThrow(/nothing was changed/);
    expect(server.count(/restore/)).toBe(0);
    expect((await t.setupStore.get())!.scenes[0].name).toBe("Edited");
  });
});

describe("a deleted adventure", () => {
  it("leaves this device too when it is open here, and is not made again", async () => {
    const t = await tab(browser());
    const { deleteAdventure } = await import("../src/store/kept");
    server.rules.push({ match: /adventures\/adv$/, method: "DELETE", answer: () => Response.json({ deleted: "adv" }) });
    await start(t);
    await t.sync.now();
    const puts = server.count(/^PUT/);
    expect(await deleteAdventure("other").catch(() => "failed")).toBe("failed");
    expect((await t.setupStore.get())!.scenes).toHaveLength(1);
    expect(await deleteAdventure("adv")).toBe(true);
    await t.sync.now();
    expect(await t.setupStore.get()).toMatchObject({ scenes: [] });
    expect((await t.setupStore.get())!.adventure_id).toBeUndefined();
    expect(server.count(/^PUT|by-hand/)).toBe(puts);
  });

  it("is said on another device that still has it open, whose scenes stay there", async () => {
    const t = await tab(browser());
    await start(t);
    await t.sync.now();
    server.rules.push({ match: /api\/scenes/, answer: () => Response.json({ error: "This adventure was deleted on the server.", code: "deleted" }, { status: 410 }) });
    await t.sync.now();
    expect(t.sync.status).toEqual({ state: "error", text: "This adventure was deleted on the server." });
    expect((await t.setupStore.get())!.scenes).toHaveLength(1);
    expect(server.count(/by-hand/)).toBe(0);
  });
});

describe("a deleted browser", () => {
  it("is not filled again by a sync that was running", async () => {
    const t = await tab(browser());
    await start(t);
    await t.sync.now();
    for (let i = 1; i <= 20; i++) server.add(serverAsset(i));
    server.doc.scenes![0].slots[0].pins = Array.from({ length: 20 }, (_, i) => sha(i + 1));
    server.doc.version++;
    const run = t.sync.now();
    await pause(1);
    t.sync.stop();
    await t.lib.clear();
    await t.setupStore.replace({ id: "current", name: "My adventure", scenes: [] });
    await run;
    await pause(20);
    expect(t.lib.size).toBe(0);
    expect(await t.db.assets.all()).toEqual([]);
    expect((await t.setupStore.get())!.scenes).toEqual([]);
  });
});

describe("the play log", () => {
  it("goes with the sync; a play whose file has no hash yet is sent later, not skipped", async () => {
    const t = await tab(browser());
    await start(t);
    const known = await t.lib.placeholder(serverAsset(1));
    const mine = await own(t, "Mine");
    const played = (id: string, at: number) => t.db.events.add({ id: `e${at}`, session_id: "s", at, event: { type: "play", asset_id: id, scene_id: "A", layer: "music", played_ms: 1 } });
    const now = Date.now();
    await played(mine.id, now - 2000); await played(known.id, now - 1000);
    const sent: string[] = [];
    server.rules.push({ match: /api\/plays/, answer: (i) => { sent.push(...JSON.parse(i.body as string).plays.map((p: { sha256: string }) => p.sha256)); return Response.json({}); } });
    await t.sync.now();
    expect(sent).toEqual([sha(1)]);
    await t.lib.update({ ...mine, sha256: sha(5) });
    await t.server.syncPlays(t.lib);
    expect(sent).toEqual([sha(1), sha(5)]);
    await t.server.syncPlays(t.lib);
    expect(sent).toHaveLength(2);
  });
});

describe("a save that arrived although its answer got lost", () => {
  /** The next PUT reaches the server; what it answers does not come back. */
  const loseAnswer = () => {
    const real = globalThis.fetch;
    let once = true;
    globalThis.fetch = (async (u: string, i: RequestInit = {}) => {
      const res = await real(u, i);
      if (once && i.method === "PUT") { once = false; throw new TypeError("answer lost"); }
      return res;
    }) as typeof fetch;
  };

  it("does not bring back what is removed here afterwards", async () => {
    const t = await tab(browser());
    t.sync.request = () => undefined;
    await start(t);
    await t.sync.now();
    server.add(serverAsset(1));
    const id = (await t.lib.placeholder(serverAsset(1))).id;
    loseAnswer();
    await t.setupStore.update((s) => { s.scenes[0].slots[0].pins.push(id); s.scenes.push(scene("NEW")); });
    await t.sync.now();
    expect(server.doc.scenes).toHaveLength(2);
    expect(t.sync.unsent(await t.setupStore.get())).toBe(true); // as far as this browser knows
    await t.setupStore.update((s) => { s.scenes[0].slots[0].pins = []; s.scenes.pop(); });
    await t.sync.now();
    expect((await t.setupStore.get())!.scenes.map((s) => s.id)).toEqual(["A"]);
    expect(await pinsHere(t)).toEqual([]);
    expect(server.doc.scenes!.map((s) => s.id)).toEqual(["A"]);
  });

  it("does not undo what another device had added to it", async () => {
    const t = await tab(browser());
    t.sync.request = () => undefined;
    await start(t);
    await t.sync.now();
    server.doc = { ...server.doc, version: server.doc.version + 1, scenes: [...server.doc.scenes!, scene("PHONE")] };
    loseAnswer();
    await t.setupStore.update((s) => { s.scenes[0].name = "Renamed"; });
    await t.sync.now(); // merged with the phone's scene and sent, but this browser never heard
    await t.sync.now();
    expect(server.doc.scenes!.map((s) => s.name)).toEqual(["Renamed", scene("PHONE").name]);
    expect((await t.setupStore.get())!.scenes.map((s) => s.id)).toEqual(["A", "PHONE"]);
  });
});
