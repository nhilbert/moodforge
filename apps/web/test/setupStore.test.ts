import { beforeEach, expect, it, vi } from "vitest";
import { browser, FakeServer, pause, scene, serverAsset, tab } from "./browser";

beforeEach(() => new FakeServer().install());
const at = { sceneId: "A", state: "normal" as const, scapeSceneId: "", soundscapeId: "" };

it("two sounds generated at once are both saved, and stay on the live screen", async () => {
  const t = await tab(browser());
  await t.setupStore.replace({ id: "current", name: "x", scenes: [scene("A")] });
  const one = await t.lib.placeholder(serverAsset(1)), two = await t.lib.placeholder(serverAsset(2, { kind: "fx" }));
  await Promise.all([t.ctrl.addTake(one.id, { ...at, state: "fight" }), t.ctrl.assignPad(two.id, "Door", 1, at)]);
  for (const s of [(await t.setupStore.get())!.scenes[0], t.ctrl.scenes[0]]) {
    expect(s.slots.find((x) => x.state === "fight")?.pins).toEqual([one.id]);
    expect(s.pads[0].asset_id).toBe(two.id);
  }
});

it("changes in two tabs at once are both kept, and each tab shows the other's", async () => {
  const b = browser();
  const A = await tab(b);
  await A.setupStore.replace({ id: "current", name: "x", scenes: [scene("A"), scene("B")] });
  const B = await tab(b);
  await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? A : B).setupStore.update((s) => { s.scenes[i % 2].summary += "+"; })));
  expect((await A.setupStore.get())!.scenes.map((s) => s.summary)).toEqual(["+++++", "+++++"]);
  await pause(30);
  expect(A.ctrl.scenes.map((s) => s.summary)).toEqual(["+++++", "+++++"]);
  expect(B.ctrl.scenes.map((s) => s.summary)).toEqual(["+++++", "+++++"]);
});

it("a change that throws or says no leaves everything as it was", async () => {
  const t = await tab(browser());
  await t.setupStore.replace({ id: "current", name: "x", scenes: [scene("A")] });
  await expect(t.setupStore.update((s) => { s.name = "y"; throw new Error("no"); })).rejects.toThrow("no");
  await t.setupStore.update((s) => { s.name = "z"; return false; });
  expect((await t.setupStore.get())!.name).toBe("x");
});

it("says when a change could not be stored", async () => {
  const t = await tab(browser());
  await t.setupStore.replace({ id: "current", name: "x", scenes: [scene("A")] });
  const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  try {
    await expect(t.setupStore.update((s) => { s.name = "y"; })).rejects.toThrow(/no room left/);
    await t.ctrl.assignPad("p", "Door", 1);
    expect(t.ctrl.t.toast?.text).toMatch(/Not saved/);
  } finally { put.mockRestore(); }
});

it("opens again after a failed start", async () => {
  const b = browser();
  const open = vi.spyOn(b.idb, "open").mockImplementationOnce(() => { throw new DOMException("denied", "SecurityError"); });
  await expect(tab(b)).rejects.toThrow("denied");
  const { setupStore } = await import("../src/store/setupStore");
  expect(await setupStore.get()).toBeUndefined();
  open.mockRestore();
});

it("a tab with a newer version can update the database while this one is open", async () => {
  const b = browser();
  const t = await tab(b);
  const said: string[] = [];
  t.db.onDbNotice((n) => said.push(n));
  await t.setupStore.replace({ id: "current", name: "x", scenes: [] });
  const newer = await new Promise<IDBDatabase>((res, rej) => { const r = b.idb.open("moodforge", 99); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  expect(said).toEqual(["outdated"]);
  newer.close();
});
