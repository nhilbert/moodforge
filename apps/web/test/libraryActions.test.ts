import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset } from "@moodforge/domain";
import type { Desk } from "../src/store/libraryActions";
import { browser, FakeServer, pause, scene, serverAsset, sha, tab } from "./browser";

let server: FakeServer;
/** What was sent as JSON, in order: changes of labels, and of the adventure plan. */
let sent: { url: string; body: Record<string, unknown> }[];
const toPlan = () => sent.filter((s) => s.url.includes("/api/adventures/")).map((s) => s.body.music);
beforeEach(() => {
  server = new FakeServer();
  server.install();
  sent = [];
  // Labels of a file on the server, as the real one keeps them; and a plan that takes every change.
  server.rules.push({ match: /api\/assets\/sha256\//, method: "PATCH", answer: () => {
    const { url, body } = sent.at(-1)!, a = server.assets.get(url.split("/").at(-1)!);
    return a ? Response.json({ asset: structuredClone(Object.assign(a, body)) }) : Response.json({ error: "not found", code: "not_found" }, { status: 404 });
  } }, { match: /api\/adventures\//, answer: () => Response.json({ adventure: {} }) });
  const answer = globalThis.fetch;
  globalThis.fetch = (url, init = {}) => {
    if (typeof init.body === "string") sent.push({ url: String(url), body: JSON.parse(init.body) });
    return answer(url, init);
  };
});
const fail = (match: RegExp) => server.rules.unshift({ match, answer: () => Response.json({ error: "broken", code: "internal" }, { status: 500 }) });

/** The page: one song that this browser and the server have, used in two scenes; `over` changes the page. */
async function page(over: Partial<Desk> = {}, inScenes = true) {
  const t = await tab(browser());
  const { libraryActions } = await import("../src/store/libraryActions");
  const view = await import("../src/store/libraryView");
  server.add(serverAsset(1), new Blob(["song"]));
  const song = await t.lib.add(new Blob(["song"]), "music", "Song 1", "generated", { format: "mp3", sha256: sha(1), loudness_lufs: -20, audible_end_ms: 1 });
  const pin = [{ state: "normal" as const, pins: [song.id, "other"], mode: "shuffle" as const }];
  await t.setupStore.replace({
    id: "current", name: "x", adventure_id: "adv",
    scenes: inScenes ? [scene("A", { slots: pin }), scene("B", { slots: pin, pads: [{ key: 1, label: "Song 1", asset_id: song.id }] })] : [scene("A")],
  });
  const setup = (await t.setupStore.get())!;
  const seen = { active: [...server.assets.values()] as Asset[], deleted: [] as Asset[], errors: [] as string[] };
  const mayDelete = vi.fn<Desk["mayDelete"]>(async () => true), mayRefile = vi.fn<Desk["mayRefile"]>(async () => true);
  const act = libraryActions({
    lib: t.lib, setup, used: view.usage(setup.scenes), online: true, mayDelete, mayRefile,
    onServer: (f) => { seen.active = f(seen.active); }, onDeleted: (f) => { seen.deleted = f(seen.deleted); },
    onError: (x) => seen.errors.push((x as Error).message), ...over,
  });
  const entry = () => view.libraryEntries(t.lib, seen.active)[0];
  const scenes = async () => (await t.setupStore.get())!.scenes;
  const inUse = async () => [...view.usage(await scenes()).keys()].includes(song.id);
  return { ...t, act, seen, song, entry, scenes, inUse, mayDelete, mayRefile };
}

describe("deleting a file that scenes use", () => {
  it("asks with the scenes' names, then takes it out of scenes, plan, browser and server library", async () => {
    const p = await page(), e = p.entry();
    await p.act.remove(e);
    expect(p.mayDelete).toHaveBeenCalledWith(e, ["A", "B"], true);
    const [a, b] = await p.scenes();
    expect([a.slots[0].pins, b.slots[0].pins, b.pads[0].asset_id]).toEqual([["other"], ["other"], null]);
    expect([p.lib.get(p.song.id), await p.db.files.get(p.song.file)]).toEqual([undefined, undefined]);
    expect([server.assets.get(sha(1))!.status, p.seen.active, p.seen.errors]).toEqual(["archived", [], []]);
    await pause(20);
    expect(toPlan()).toEqual([{ state: "normal", remove: [sha(1)] }, { state: "normal", remove: [sha(1)] }]);
  });

  it("changes nothing when the answer is no", async () => {
    const p = await page({ mayDelete: async () => false });
    await p.act.remove(p.entry());
    expect([await p.inUse(), !!p.lib.get(p.song.id), sent]).toEqual([true, true, []]);
  });

  it("when the server fails, the file is gone here, stays in the server library, and the page says so", async () => {
    const p = await page();
    fail(/sha256/);
    await p.act.remove(p.entry());
    expect([await p.inUse(), p.lib.get(p.song.id)]).toEqual([false, undefined]);
    expect(p.seen.active.map((a) => a.status)).toEqual(["active"]);
    expect(p.seen.errors).toHaveLength(1);
    expect([p.entry().key, p.entry().local]).toEqual([sha(1), undefined]);
  });

  it("when the scenes cannot be stored, the file stays everywhere", async () => {
    const p = await page();
    vi.spyOn(p.setupStore, "update").mockRejectedValue(new Error("no room"));
    await p.act.remove(p.entry());
    expect([p.seen.errors, !!p.lib.get(p.song.id), server.assets.get(sha(1))!.status]).toEqual([["no room"], true, "active"]);
  });

  it("says when only the plan could not be changed", async () => {
    const p = await page();
    fail(/adventures/);
    await p.act.remove(p.entry());
    await pause(20);
    expect(p.lib.get(p.song.id)).toBeUndefined();
    expect(p.seen.errors).toHaveLength(2);
    expect(p.seen.errors[0]).toMatch(/adventure plan could not be updated/);
  });

  it("without a server only this browser's copy goes", async () => {
    const p = await page({ online: false });
    await p.act.remove(p.entry());
    expect([p.lib.get(p.song.id), sent.filter((s) => /sha256/.test(s.url)), p.seen.errors]).toEqual([undefined, [], []]);
  });
});

describe("a scene that starts to use the file while the question is open", () => {
  it("loses it as well", async () => {
    const p = await page({}, false);
    p.mayDelete.mockImplementation(async () => { await p.setupStore.update((s) => { s.scenes[0].pads[0].asset_id = p.song.id; }); return true; });
    await p.act.remove(p.entry());
    expect(await p.inUse()).toBe(false);
  });
});

describe("restoring a deleted file", () => {
  it("moves it from the deleted files back to the library", async () => {
    const p = await page({}, false);
    await p.act.remove(p.entry());
    p.seen.deleted = [server.assets.get(sha(1))!];
    const e = { key: "d:srv1", server: p.seen.deleted[0], a: p.seen.deleted[0] };
    fail(/sha256/);
    await p.act.restore(e);
    expect([p.seen.deleted.length, p.seen.active.length, p.seen.errors.length]).toEqual([1, 0, 1]);
    server.rules.shift();
    await p.act.restore(e);
    expect([p.seen.deleted, p.seen.active.map((a) => [a.id, a.status])]).toEqual([[], [["srv1", "active"]]]);
  });
});

describe("filing a file as another kind", () => {
  it("takes it out of the scenes after asking, and gives it what the new kind needs", async () => {
    const p = await page();
    expect(await p.act.refile(p.entry(), "ambience_bed")).toBe(true);
    expect(p.mayRefile.mock.calls[0].slice(1)).toEqual(["ambience_bed", ["A", "B"]]);
    expect(await p.inUse()).toBe(false);
    expect(p.lib.get(p.song.id)).toMatchObject({ kind: "ambience_bed", loop: true, category: expect.any(String) });
    expect(p.seen.active[0].kind).toBe("ambience_bed");
  });
  it("stays as it is when the answer is no; within the same group there is no question", async () => {
    const p = await page({ mayRefile: async () => false });
    expect(await p.act.refile(p.entry(), "fx")).toBe(false);
    expect(p.lib.get(p.song.id)!.kind).toBe("music");
    expect(await p.act.refile(p.entry(), "stinger")).toBe(true);
    expect([p.lib.get(p.song.id)!.kind, await p.inUse()]).toEqual(["stinger", true]);
  });
  it("a label the server does not take is kept here, and the page says so", async () => {
    const p = await page();
    fail(/sha256/);
    await p.act.label(p.entry(), { moods: ["Calm"] });
    expect([p.lib.get(p.song.id)!.moods, p.seen.active[0].moods, p.seen.errors.length]).toEqual([["Calm"], undefined, 1]);
  });
});

describe("adding to a scene", () => {
  it("does not touch the scene when the download fails", async () => {
    const p = await page({}, false);
    const e = { key: sha(2), server: serverAsset(2), a: serverAsset(2) };
    await expect(p.act.add(e, "A", { state: "fight" })).rejects.toThrow();
    expect((await p.scenes())[0].slots.map((s) => s.state)).toEqual(["normal"]);
  });
  it("puts it in and tells the plan", async () => {
    const p = await page({}, false);
    await p.act.add(p.entry(), "A", { state: "fight" });
    await pause(20);
    expect((await p.scenes())[0].slots[1]).toMatchObject({ state: "fight", pins: [p.song.id] });
    expect(toPlan().at(-1)).toEqual({ state: "fight", add: [sha(1)] });
  });
});

describe("uploading files only this browser has", () => {
  const three = async () => {
    const p = await page({}, false), own: Asset[] = [];
    for (const n of ["one", "two", "three"]) own.push(await p.lib.add(new Blob([n]), "fx", n, "imported", { format: "mp3", loudness_lufs: -20 }));
    server.rules.unshift({ match: /title=two/, answer: () => Response.json({ error: "broken", code: "internal" }, { status: 500 }) });
    return { p, own };
  };
  it("on request: ends at the first failure and shows it", async () => {
    const { p, own } = await three(), said: string[] = [];
    await p.act.share(own.map((a) => ({ key: a.id, local: a, a })), (s) => said.push(s));
    expect(said).toEqual(["uploading 1 of 3…", "uploading 2 of 3…"]);
    expect([p.seen.active.map((a) => a.title), p.seen.errors.length]).toEqual([["Song 1", "one"], 1]);
  });
  it("after adding them: goes on, and counts what arrived", async () => {
    const { p, own } = await three();
    expect(await p.act.shareAdded(own, () => undefined)).toBe(2);
    expect([p.seen.active.map((a) => a.title), p.seen.errors]).toEqual([["Song 1", "one", "three"], []]);
  });
});
