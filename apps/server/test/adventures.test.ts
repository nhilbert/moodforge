// Adventure planning and generation against a recorded planner answer and the fake generator.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { TAKE_VARIATIONS, type RawPlan } from "@moodforge/domain";
import { createApp, dbPath, type App } from "../src/app";
import { Db } from "../src/db";
import { readConfig } from "../src/config";
import { extractPages } from "../src/extract";
import { PlannerBudget } from "../src/planner/budget";
import { RecordedPlanner } from "../src/planner/recorded";
import { userMessage } from "../src/planner/prompt";
import { GenerationError } from "../src/elevenlabs";
import { FakeGenerator, wav } from "./helpers";

const fixture = (f: string) => readFileSync(new URL(`../../../packages/domain/test/fixtures/${f}`, import.meta.url), "utf8");
const pages: string[] = JSON.parse(fixture("mill-pages.json"));
const raw: RawPlan = JSON.parse(fixture("mill-raw.json"));
// Plain text with form feeds keeps the fixture's pages.
const text = pages.join("\f");

let dir: string, app: App, base: string, fake: FakeGenerator, planner: RecordedPlanner;

const api = async (path: string, init: { method?: string; json?: unknown; body?: string | Buffer } = {}) => {
  const res = await fetch(base + path, {
    method: init.method ?? (init.json !== undefined || init.body ? "POST" : "GET"),
    headers: init.json !== undefined ? { "content-type": "application/json" } : {},
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  return { status: res.status, body: (await res.json()) as any };
};

async function start(env: Record<string, string> = {}) {
  app = await createApp(readConfig({ DATA_DIR: dir, ...env }), { generator: fake, planner, generation: { backoffMs: () => 10, log: () => undefined } });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

async function planned() {
  const created = await api("/api/adventures?filename=mill.txt", { body: text });
  expect(created.status).toBe(201);
  const id = created.body.adventure.id;
  await api(`/api/adventures/${id}`, { method: "PATCH", json: { setting: { name: "Test world", sound: "Folk, sparse" } } });
  const started = await api(`/api/adventures/${id}/plan`, { method: "POST", json: {} });
  expect(started.status).toBe(202);
  await app.adventures.whenPlanned(id);
  return (await api(`/api/adventures/${id}`)).body.adventure;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "moodforge-adv-"));
  fake = new FakeGenerator(5);
  planner = new RecordedPlanner(raw);
  await start();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("adventures", () => {
  it("takes a new name, keeps it when planned again, and hands it out with the scenes", async () => {
    const a = await planned();
    expect(a.name).toBe("mill");
    // Before a device saved scenes there is no document yet, but the name is known.
    expect((await api(`/api/scenes/${a.id}`)).body).toMatchObject({ version: 0, scenes: null, name: "mill" });

    const renamed = await api(`/api/adventures/${a.id}`, { method: "PATCH", json: { name: "  Die Mühle im Nebel  " } });
    expect(renamed.body.adventure.name).toBe("Die Mühle im Nebel");
    expect((await api("/api/adventures")).body.adventures.map((x: any) => x.name)).toEqual(["Die Mühle im Nebel"]);
    // An empty name is not one: the adventure keeps what it is called.
    expect((await api(`/api/adventures/${a.id}`, { method: "PATCH", json: { name: "   " } })).body.adventure.name).toBe("Die Mühle im Nebel");

    await api(`/api/adventures/${a.id}/plan`, { method: "POST", json: {} });
    await app.adventures.whenPlanned(a.id);
    expect((await api(`/api/adventures/${a.id}`)).body.adventure.name).toBe("Die Mühle im Nebel");

    // The other devices learn the name where they sync their scenes, also in the answer to a refused save.
    await api(`/api/scenes/${a.id}`, { method: "PUT", json: { base: 0, scenes: [{ id: "camp" }] } });
    expect((await api(`/api/scenes/${a.id}`)).body).toMatchObject({ version: 1, name: "Die Mühle im Nebel" });
    const late = await api(`/api/scenes/${a.id}`, { method: "PUT", json: { base: 0, scenes: [] } });
    expect(late.status).toBe(409);
    expect(late.body.name).toBe("Die Mühle im Nebel");
    // Scenes that belong to no adventure on this server have no name to give.
    expect((await api("/api/scenes/some-other-key")).body.name).toBeUndefined();
  });

  it("splits text at form feeds and reads PDF pages", async () => {
    expect((await extractPages(Buffer.from(text), "x.txt")).pages).toHaveLength(3);
    const long = Array.from({ length: 30 }, (_, i) => `Absatz ${i} `.repeat(30)).join("\n\n");
    expect((await extractPages(Buffer.from(long), "x.md")).pages.length).toBeGreaterThan(3);
  });

  it("refuses files without text", async () => {
    const r = await api("/api/adventures?filename=empty.txt", { body: "   " });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe("invalid_file");
  });

  it("explains files it cannot read", async () => {
    const docx = Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(400, 7)]);
    const w = await api("/api/adventures?filename=adventure.docx", { body: docx });
    expect(w.status).toBe(422);
    expect(w.body.error).toMatch(/Save the adventure as PDF/);
    const pdf = await api("/api/adventures?filename=broken.pdf", { body: Buffer.from("%PDF-1.7 garbage") });
    expect(pdf.status).toBe(422);
    expect(pdf.body.error).toMatch(/could not be read/);
  });

  it("plans with the setting and keeps ids on a second run", async () => {
    const a = await planned();
    expect(a.planning.status).toBe("idle");
    expect(planner.calls[0].setting).toMatchObject({ name: "Test world", sound: "Folk, sparse" });
    expect(a.plan.places.map((p: any) => p.name)).toEqual(["Die Mühle am Fluss", "Der Salzkeller"]);
    const wheel = a.plan.places[0].items.find((i: any) => i.key === "wheel");
    expect(a.extras[wheel.id].credits).toBeGreaterThan(0);

    await api(`/api/adventures/${a.id}/items/${wheel.id}`, { method: "PATCH", json: { prompt: "Old wooden wheel, slow" } });
    await api(`/api/adventures/${a.id}/plan`, { method: "POST", json: {} });
    await app.adventures.whenPlanned(a.id);
    const b = (await api(`/api/adventures/${a.id}`)).body.adventure;
    expect(planner.calls[1].previous?.places).toHaveLength(2);
    expect(userMessage(planner.calls[1])).toContain("ambience wheel: Mill wheel creaking");
    const wheel2 = b.plan.places[0].items.find((i: any) => i.key === "wheel");
    expect(wheel2).toMatchObject({ id: wheel.id, prompt: "Old wooden wheel, slow", edited: true });
  });

  it("generates one place only, then reuses the library for the same plan elsewhere", async () => {
    const a = await planned();
    const mill = a.plan.places[0];
    const needed = mill.items.filter((i: any) => i.status !== "on_demand").map((i: any) => i.id);
    const g = await api(`/api/adventures/${a.id}/generate`, { json: { items: needed } });
    expect(g.status).toBe(202);
    await app.gen.whenIdle();
    const after = (await api(`/api/adventures/${a.id}`)).body.adventure;
    for (const id of needed) {
      expect(after.extras[id].progress.state).toBe("ready");
      expect(after.extras[id].assets.length).toBeGreaterThan(0);
    }
    const cellar = after.plan.places[1];
    expect(cellar.items.every((i: any) => !i.asset_ids.length)).toBe(true);
    const generated = fake.calls.length;
    expect(generated).toBe(2 + 2 + 3 + 1); // music takes, wheel bed takes, drip spot takes, coins
  });

  it("keeps a line the GM removed out of the plan when planning again, and does not generate it", async () => {
    const a = await planned();
    const coins = a.plan.places[0].items.find((i: any) => i.key === "coins");
    await api(`/api/adventures/${a.id}/items/${coins.id}`, { method: "PATCH", json: { removed: true } });
    await api(`/api/adventures/${a.id}/places/${a.plan.places[0].id}`, { method: "PATCH", json: { name: "Meine Mühle", mood: "Tense" } });
    await api(`/api/adventures/${a.id}/plan`, { method: "POST", json: {} });
    await app.adventures.whenPlanned(a.id);
    expect(userMessage(planner.calls[1])).toContain("coins: Coins on a table (taken out by the game master");
    const b = (await api(`/api/adventures/${a.id}`)).body.adventure;
    expect(b.plan.places[0]).toMatchObject({ name: "Meine Mühle", mood: "Tense" });
    expect(b.plan.places[0].items.find((i: any) => i.key === "coins")).toMatchObject({ id: coins.id, removed: true });
    await api(`/api/adventures/${a.id}/generate`, { json: {} }); // everything needed
    await app.gen.whenIdle();
    expect(fake.calls.some((c) => /coin/i.test((c.params as { text?: string }).text ?? ""))).toBe(false);
  });

  it("makes another take from the line as it is now, and one at a time", async () => {
    const a = await planned();
    const coins = a.plan.places[0].items.find((i: any) => i.key === "coins");
    await api(`/api/adventures/${a.id}/generate`, { json: { items: [coins.id] } });
    await app.gen.whenIdle();
    await api(`/api/adventures/${a.id}/items/${coins.id}`, { method: "PATCH", json: { prompt: "A single heavy iron key dropped on stone" } });
    const take = () => api(`/api/adventures/${a.id}/items/${coins.id}/takes`, { json: {} });
    const both = await Promise.all([take(), take()]); // a double click
    expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(2);
    expect((fake.calls[1].params as { text: string }).text).toContain("iron key");
    const after = (await api(`/api/adventures/${a.id}`)).body.adventure;
    expect(after.extras[coins.id].assets).toHaveLength(2);
  });

  it("makes another music take at today's length, and says what it costs", async () => {
    const a = await planned();
    const music = a.plan.places[0].items.find((i: any) => i.layer === "music" && i.state === "normal");
    await api(`/api/adventures/${a.id}/generate`, { json: { items: [music.id] } });
    await app.gen.whenIdle();
    await api("/api/settings", { method: "PATCH", json: { music_lengths: { normal_s: 60 } } });
    const view = (await api(`/api/adventures/${a.id}`)).body.adventure;
    expect(view.extras[music.id].take_credits).toBe(1600);
    const calls = fake.calls.length;
    expect((await api(`/api/adventures/${a.id}/items/${music.id}/takes`, { json: {} })).status).toBe(202);
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(calls + 1);
    expect((fake.calls.at(-1)!.params as { length_ms: number }).length_ms).toBe(60_000);
    expect(app.db.usage(new Date().toISOString().slice(0, 7)).spent).toBeGreaterThan(0);
  });

  it("makes each further take differ from the ones the line has: its own title, its own prompt line, the same family", async () => {
    const a = await planned();
    const music = a.plan.places[0].items.find((i: any) => i.layer === "music" && i.state === "normal");
    await api(`/api/adventures/${a.id}/generate`, { json: { items: [music.id] } });
    await app.gen.whenIdle();
    const first = (await api(`/api/adventures/${a.id}`)).body.adventure.extras[music.id].assets;
    expect(first).toHaveLength(2); // the plan asks for two takes
    for (let k = 0; k < 2; k++) {
      expect((await api(`/api/adventures/${a.id}/items/${music.id}/takes`, { json: {} })).status).toBe(202);
      await app.gen.whenIdle();
    }
    const all = (await api(`/api/adventures/${a.id}`)).body.adventure.extras[music.id].assets;
    expect(all).toHaveLength(4);
    expect(new Set(all.map((x: any) => x.title)).size).toBe(4); // once, every further take was named like the first
    expect(all.map((x: any) => x.title.match(/#(\d+)$/)?.[1] ?? "1").sort()).toEqual(["1", "2", "3", "4"]);
    expect(new Set(all.map((x: any) => x.family_id)).size).toBe(1);
    const prompts = fake.calls.filter((c) => c.kind === "music").map((c) => (c.params as { prompt: string }).prompt);
    expect(prompts).toHaveLength(4);
    expect(new Set(prompts).size).toBe(4); // and was asked for with the first take's prompt, word for word
    expect(TAKE_VARIATIONS.filter((v) => prompts[2].includes(v))).toHaveLength(1);
    expect(TAKE_VARIATIONS.filter((v) => prompts[3].includes(v))).toHaveLength(1);
  });

  it("says when a further take failed although the line has files, and that stopped takes are not failures", async () => {
    const a = await planned();
    const coins = a.plan.places[0].items.find((i: any) => i.key === "coins");
    await api(`/api/adventures/${a.id}/generate`, { json: { items: [coins.id] } });
    await app.gen.whenIdle();
    fake.failures.push(new GenerationError("ElevenLabs answered 500", false, 500));
    await api(`/api/adventures/${a.id}/items/${coins.id}/takes`, { json: {} });
    await app.gen.whenIdle();
    const p = (await api(`/api/adventures/${a.id}`)).body.adventure.extras[coins.id];
    // The line still has its first take and plays; the order for one more ended without one.
    expect(p.assets).toHaveLength(1);
    expect(p.progress).toMatchObject({ state: "ready", done: 0, total: 1, error: expect.stringMatching(/500/) });
    expect(p.progress.cancelled).toBeUndefined();
  });

  it("refuses new planner calls once this month's planner budget is spent, and reports what it cost", async () => {
    await app.close();
    await start({ PLANNER_BUDGET_USD_MONTH: "2" });
    const a = await planned(); // under the limit: plans
    app.db.logLlm({ purpose: "plan", model: "claude-opus-5-5", input_tokens: 100000, output_tokens: 60000, usd: 2.5 });
    const again = await api(`/api/adventures/${a.id}/plan`, { method: "POST", json: {} });
    expect(again.status).toBe(402);
    expect(again.body).toMatchObject({ code: "budget", error: expect.stringMatching(/PLANNER_BUDGET_USD_MONTH/) });
    expect(planner.calls).toHaveLength(1);
    const prompt = await api("/api/music-prompt", { json: { scene: "Mill", state: "normal" } });
    expect(prompt.status).toBe(402);
    expect((await api("/api/usage")).body.planner).toEqual({ spent_usd: 2.5, cap_usd: 2, reserved_usd: 0 });
  });

  it("cancels what waits in the queue on Stop and when a line is removed; running takes finish", async () => {
    await app.close();
    fake = new FakeGenerator(150);
    await start();
    const a = await planned();
    const mill = a.plan.places[0];
    const needed = mill.items.filter((i: any) => i.status !== "on_demand").map((i: any) => i.id);
    await api(`/api/adventures/${a.id}/generate`, { json: { items: needed } });
    // 2 music takes and 6 sound takes; two of each lane start at once, four sound takes wait.
    const stop = await api(`/api/adventures/${a.id}/cancel`, { json: {} });
    expect(stop.status).toBe(200);
    expect(stop.body.cancelled).toBe(4);
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(4);
    expect(app.db.jobs("failed")).toHaveLength(4);
    expect(app.db.jobs("failed").every((j) => /Cancelled/.test(j.error ?? ""))).toBe(true);
    expect((await api("/api/usage")).body.reserved).toBe(0);
    // The lines whose takes were all stopped say so: the page must not show them as failures.
    const stoppedView = (await api(`/api/adventures/${a.id}`)).body.adventure;
    const stoppedLines = needed.map((id: string) => stoppedView.extras[id].progress).filter((p: any) => p.state === "failed");
    expect(stoppedLines.length).toBeGreaterThan(0);
    expect(stoppedLines.every((p: any) => p.cancelled === true && /Cancelled/.test(p.error))).toBe(true);
    expect(needed.map((id: string) => stoppedView.extras[id].progress).filter((p: any) => p.state === "ready").every((p: any) => !p.cancelled)).toBe(true);

    // Removing a line cancels its takes that wait.
    const cellar = a.plan.places[1].items.filter((i: any) => i.layer !== "music" && i.status !== "on_demand");
    const calls = fake.calls.length;
    await api(`/api/adventures/${a.id}/generate`, { json: { items: cellar.map((i: any) => i.id) } });
    const last = cellar.at(-1);
    await api(`/api/adventures/${a.id}/items/${last.id}`, { method: "PATCH", json: { removed: true } });
    await app.gen.whenIdle();
    const made = fake.calls.slice(calls).map((c) => (c.params as { text: string }).text);
    expect(made.some((t) => t.includes(last.prompt))).toBe(false);
  });

  it("marks plan items found in the library as library", async () => {
    const a = await planned();
    const coins = a.plan.places[0].items.find((i: any) => i.key === "coins");
    await api(`/api/adventures/${a.id}/generate`, { json: { items: [coins.id] } });
    await app.gen.whenIdle();
    // A second adventure from the same text finds the coins in the library.
    const b = await planned();
    const coins2 = b.plan.places[0].items.find((i: any) => i.key === "coins");
    expect(coins2.status).toBe("library");
    expect(b.extras[coins2.id]).toMatchObject({ credits: 0 });
    expect(b.extras[coins2.id].assets[0].category).toBe("coins");
    // Another kind of sound no longer fits what the library had.
    const patched = await api(`/api/adventures/${b.id}/items/${coins2.id}`, { method: "PATCH", json: { category: "glass" } });
    const coins3 = patched.body.adventure.plan.places[0].items.find((i: any) => i.key === "coins");
    expect(coins3).toMatchObject({ category: "glass", status: "generate", asset_ids: [], edited: true });
  });

  it("refuses a batch over the budget before submitting anything", async () => {
    await app.close();
    await start({ BUDGET_CREDITS_MONTH: "100" });
    const a = await planned();
    const r = await api(`/api/adventures/${a.id}/generate`, { json: {} });
    expect(r.status).toBe(402);
    expect(fake.calls).toHaveLength(0);
  });

  it("frees an adventure whose planning a restart interrupted", async () => {
    // A planner that never answers, then the server goes away mid-run (deploy, crash)
    await app.close();
    const cost = { low: 0.5, high: 1, max: 3, known: true };
    const hanging = { provider: "test", model: "hang", plan: () => new Promise<never>(() => {}), estimate: () => cost };
    app = await createApp(readConfig({ DATA_DIR: dir }), { generator: fake, planner: hanging as never, generation: { backoffMs: () => 10, log: () => undefined } });
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const id = (await api("/api/adventures?filename=mill.txt", { body: text })).body.adventure.id;
    await api(`/api/adventures/${id}/plan`, { method: "POST", json: {} });
    expect((await api(`/api/adventures/${id}`)).body.adventure.planning.status).toBe("running");
    // As after a crash: the mark is still there, and nobody could book what the run cost.
    const crashed = app.db.adventure(id)!;
    await app.close();
    const left = new Db(dbPath(readConfig({ DATA_DIR: dir })));
    left.putAdventure({ ...left.adventure(id)!, planning: crashed.planning });
    left.close();
    app = await createApp(readConfig({ DATA_DIR: dir }), { generator: fake, planner: hanging as never, generation: { backoffMs: () => 10, log: () => undefined } });
    expect(app.plannerBudget.usage().spent_usd).toBe(0.5);
    await app.close();

    await start(); // same data directory, working planner; the run is counted once
    expect(app.plannerBudget.usage().spent_usd).toBe(0.5);
    const after = (await api(`/api/adventures/${id}`)).body.adventure;
    expect(after.planning).toMatchObject({ status: "failed", error: expect.stringMatching(/interrupted by a server restart/) });
    expect((await api(`/api/adventures/${id}/plan`, { method: "POST", json: {} })).status).toBe(202);
    await app.adventures.whenPlanned(id);
    const done = (await api(`/api/adventures/${id}`)).body.adventure;
    expect(done.planning.status).toBe("idle");
    expect(done.plan.places).toHaveLength(2);
  });

  it("reports a missing planner", async () => {
    await app.close();
    planner = undefined as unknown as RecordedPlanner;
    app = await createApp(readConfig({ DATA_DIR: dir }), { generator: fake, planner: null });
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const created = await api("/api/adventures?filename=mill.txt", { body: text });
    const r = await api(`/api/adventures/${created.body.adventure.id}/plan`, { method: "POST", json: {} });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/ANTHROPIC_API_KEY/);
  });
});

describe("a planner run", () => {
  /** A planner the test answers by hand; `max` is what one plan reserves. */
  function byHand(max = 3) {
    const calls: { signal: AbortSignal; mayGoOn: () => string | undefined; answer: (r?: RawPlan) => void }[] = [];
    return { calls, provider: "test", model: "hand", smallCallUsd: 0.1, estimate: () => ({ low: 0.5, high: 1, max, known: true }), musicPrompt: async () => "x",
      plan: (_i: unknown, _p: unknown, signal: AbortSignal, mayGoOn: () => string | undefined) => new Promise((ok, no) => {
        signal.addEventListener("abort", () => no(new Error("late")), { once: true });
        calls.push({ signal, mayGoOn, answer: (r = raw) => ok({ raw: structuredClone(r) }) });
      }) };
  }
  const upload = async () => (await api("/api/adventures?filename=mill.txt", { body: text })).body.adventure.id as string;
  const restart = async (p: unknown, env = {}) => { await app.close(); planner = p as RecordedPlanner; await start(env); };

  it("can be stopped: the plan there was stays, and a new run can start", async () => {
    const hand = byHand();
    await restart(hand);
    const id = await upload();
    expect((await api(`/api/adventures/${id}`)).body.adventure.plan_cost).toEqual({ low: 0.5, high: 1, max: 3 });
    await api(`/api/adventures/${id}/plan`, { json: {} });
    const r = await api(`/api/adventures/${id}/plan/cancel`, { json: {} });
    expect(r.status).toBe(200);
    expect(r.body.adventure.planning).toEqual({ status: "idle", stopped: true });
    expect(hand.calls[0].signal.aborted).toBe(true);
    await api(`/api/adventures/${id}/plan`, { json: {} });
    hand.calls[1].answer();
    await app.adventures.whenPlanned(id);
    const a = (await api(`/api/adventures/${id}`)).body.adventure;
    expect(a.planning).toEqual({ status: "idle" });
    expect(a.plan.places).toHaveLength(2);
    // Nothing runs: stopping changes nothing.
    expect((await api(`/api/adventures/${id}/plan/cancel`, { json: {} })).body.adventure.planning).toEqual({ status: "idle" });
  });

  it("is stopped with the server", async () => {
    const hand = byHand();
    await restart(hand);
    const id = await upload();
    await api(`/api/adventures/${id}/plan`, { json: {} });
    await restart(hand);
    expect(hand.calls[0].signal.aborted).toBe(true);
    expect((await api(`/api/adventures/${id}`)).body.adventure.planning).toMatchObject({ status: "failed", error: expect.stringMatching(/server restart/) });
  });

  it("ends at the deadline with a reason", async () => {
    const { AdventureService } = await import("../src/adventures");
    const s = new AdventureService(app.db, app.gen, byHand() as never, new PlannerBudget(app.db), () => undefined, undefined, 20);
    const id = await upload();
    s.startPlanning(id);
    await s.whenPlanned(id);
    expect(s.view(id).planning).toMatchObject({ status: "failed", error: expect.stringMatching(/took longer than/) });
  });

  it("holds back what running calls can cost, so that two together cannot pass the limit", async () => {
    const hand = byHand(3);
    await restart(hand, { PLANNER_BUDGET_USD_MONTH: "3.2" });
    const [a, b] = [await upload(), await upload()];
    expect((await api(`/api/adventures/${a}/plan`, { json: {} })).status).toBe(202);
    const second = await api(`/api/adventures/${b}/plan`, { json: {} });
    expect(second).toMatchObject({ status: 402, body: { error: expect.stringMatching(/still running/) } });
    // Its own reservation does not stand in the way of a second attempt; what was booked meanwhile does.
    expect(hand.calls[0].mayGoOn()).toBeUndefined();
    app.db.logLlm({ purpose: "plan", model: "m", input_tokens: 1, output_tokens: 1, usd: 2.9 });
    expect(hand.calls[0].mayGoOn()).toMatch(/only \$0.30 of this month/);
    hand.calls[0].answer();
    await app.adventures.whenPlanned(a);
    // Less left than a plan needs at least: refused before anything is paid.
    expect((await api(`/api/adventures/${b}/plan`, { json: {} })).body.error).toMatch(/about \$0.50 or more/);
    expect(app.plannerBudget.usage()).toMatchObject({ spent_usd: 2.9, reserved_usd: 0 });
  });
});

describe("a place taken out by the GM", () => {
  const save = (id: string, version: number, ids: string[]) => api(`/api/scenes/${id}`, { method: "PUT", json: { base: version, scenes: ids.map((x) => ({ id: x, name: x })) } });

  it("is remembered when its scene is gone, also after planning again, until it is put back", async () => {
    const a = await planned();
    const [mill, cellar] = a.plan.places.map((p: { id: string }) => p.id);
    expect((await save(a.id, 0, [mill])).status).toBe(200); // the cellar never had a scene here: not taken out
    expect((await api(`/api/adventures/${a.id}`)).body.adventure.plan.places[1].removed).toBeFalsy();
    await save(a.id, 1, [mill, cellar]);
    await save(a.id, 2, [mill]);
    await api(`/api/adventures/${a.id}/plan`, { json: {} });
    await app.adventures.whenPlanned(a.id);
    let v = (await api(`/api/adventures/${a.id}`)).body.adventure;
    expect(v.plan.places.find((p: { id: string }) => p.id === cellar)).toMatchObject({ removed: true, removed_by_gm: true });
    expect(userMessage(planner.calls[1])).toContain("place taken out by the game master");
    v = (await api(`/api/adventures/${a.id}/places/${cellar}`, { method: "PATCH", json: { removed: false } })).body.adventure;
    expect(v.plan.places.find((p: { id: string }) => p.id === cellar).removed).toBeUndefined();
    await save(a.id, 3, [mill]); // before the live screen was opened again: still in
    expect((await api(`/api/adventures/${a.id}`)).body.adventure.plan.places.every((p: { removed?: boolean }) => !p.removed)).toBe(true);
  });
});

describe("undoing a replan", () => {
  it("goes back and forward between the two plans", async () => {
    const a = await planned();
    expect(a.other_plan).toBeUndefined();
    expect((await api(`/api/adventures/${a.id}/plan/undo`, { json: {} })).status).toBe(409);
    const one = structuredClone(raw);
    one.places = [one.places[0]];
    one.places[0].routes = [];
    await app.close();
    planner = new RecordedPlanner(one);
    await start();
    await api(`/api/adventures/${a.id}/plan`, { json: {} });
    await app.adventures.whenPlanned(a.id);
    const v = (await api(`/api/adventures/${a.id}`)).body.adventure;
    expect(v.previous_plan).toBeUndefined();
    expect(v.other_plan).toMatchObject({ newer: false, changes: { places_dropped: [a.plan.places[1].name], places_added: [] } });
    const live = (x: { plan: { places: { id: string; removed?: boolean }[] } }) => x.plan.places.filter((p) => !p.removed).map((p) => p.id);
    expect(live(v)).toHaveLength(1);
    const back = (await api(`/api/adventures/${a.id}/plan/undo`, { json: {} })).body.adventure;
    expect(live(back)).toEqual(live(a));
    expect(back.other_plan.newer).toBe(true);
    expect(live((await api(`/api/adventures/${a.id}/plan/undo`, { json: {} })).body.adventure)).toEqual(live(v));
  });
});

describe("a place's playlist set by hand", () => {
  it("takes library music by content, orders it, guards it and keeps it when planning again", async () => {
    const adv = await planned();
    const place = adv.plan.places[0];
    const up = async (kind: string, f: number) => (await api(`/api/assets?kind=${kind}&filename=own${f}.wav`, { body: wav(0.3, f) })).body.asset;
    const a = await up("music", 700), b = await up("music", 710), knock = await up("fx", 720);
    const url = `/api/adventures/${adv.id}/places/${place.id}`;
    const patch = (music: object) => api(url, { method: "PATCH", json: { music } });
    const byHand = (r: any) => r.body.adventure.plan.places[0].items.find((i: any) => i.manual);

    let r = await patch({ state: "normal", add: [a.sha256, b.sha256] });
    expect(r.status).toBe(200);
    const line = byHand(r);
    expect(line).toMatchObject({ layer: "music", state: "normal", status: "library", asset_ids: [a.id, b.id] });
    // The browser finds the files to store through the line, like for any other line of the plan.
    expect(r.body.adventure.extras[line.id].assets.map((x: any) => x.id)).toEqual([a.id, b.id]);

    r = await patch({ state: "normal", order: [b.sha256, a.sha256], mode: "sequence" });
    expect(r.body.adventure.plan.places[0].music.normal).toMatchObject({ order: [b.id, a.id], mode: "sequence" });

    expect((await patch({ state: "normal", add: ["0".repeat(64)] })).status).toBe(409); // not in the library
    expect((await patch({ state: "normal", add: [knock.sha256] })).status).toBe(409); // not music
    expect((await patch({ state: "battle" })).status).toBe(400);
    expect((await api(`/api/adventures/${adv.id}/items/${line.id}/takes`, { json: {} })).status).toBe(409); // nothing to generate from
    // Its description cannot be edited into a generation request.
    r = await api(`/api/adventures/${adv.id}/items/${line.id}`, { method: "PATCH", json: { prompt: "something else", status: "generate" } });
    expect(byHand(r)).toMatchObject({ status: "library", asset_ids: [a.id, b.id] });

    await api(`/api/adventures/${adv.id}/plan`, { json: {} });
    await app.adventures.whenPlanned(adv.id);
    const again = (await api(`/api/adventures/${adv.id}`)).body.adventure.plan.places[0];
    expect(again.items.find((i: any) => i.manual)).toMatchObject({ id: line.id, asset_ids: [a.id, b.id] });
    expect(again.music.normal).toMatchObject({ order: [b.id, a.id], mode: "sequence" });
    expect(planner.calls.at(-1)!.previous!.places[0].items.some((i) => i.manual)).toBe(true);
    // The planner is not shown the line: it is not the planner's to keep, rename or drop.
    expect(userMessage(planner.calls.at(-1)!)).not.toContain("Added by hand");

    r = await patch({ state: "normal", remove: [a.sha256] });
    expect(byHand(r).asset_ids).toEqual([b.id]);
    expect(r.body.adventure.plan.places[0].music.normal.hidden).toEqual([a.id]);
  });
});

describe("music prompt", () => {
  it("writes a prompt for a scene and checks the input", async () => {
    const r = await api("/api/music-prompt", { json: { scene: "Mine, north", summary: "Ice-bound dwarf gate", state: "fight", mood: "Danger" } });
    expect(r.status).toBe(200);
    expect(r.body.prompt).toMatch(/percussion/i);
    expect(r.body.prompt).toContain("Danger");
    expect((await api("/api/music-prompt", { json: { scene: "x", state: "battle" } })).status).toBe(400);
    expect((await api("/api/music-prompt", { json: { scene: "x", state: "normal", mood: "Sleepy" } })).status).toBe(400);
  });

  it("says when no planner is configured", async () => {
    await app.close();
    app = await createApp(readConfig({ DATA_DIR: dir }), { generator: fake, planner: null });
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const r = await api("/api/music-prompt", { json: { scene: "x", state: "normal" } });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/ANTHROPIC_API_KEY/);
  });
});

describe("mood tags", () => {
  it("tags untagged music in the library and judges browser-only files, keeping existing moods", async () => {
    const up = (q: string, f: number) => api(`/api/assets?kind=music&${q}`, { body: wav(0.3, f) });
    const calm = (await up("filename=a.wav&description=soft%20quiet%20harp", 300)).body.asset;
    const fight = (await up("filename=b.wav&description=driving%20percussion%20battle", 310)).body.asset;
    const kept = (await up("filename=c.wav&description=quiet%20harp&moods=Sacred", 320)).body.asset;
    const vague = (await up("filename=d.wav&description=track%20one", 330)).body.asset;
    const r = await api("/api/library/tag-moods", { json: { extra: [{ key: "own1", text: "eerie haunted crypt drone" }, { key: "own2", text: "" }] } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ tagged: 2, untagged: 1, extra: { own1: "Horror" } });
    const moods = async (id: string) => (await api(`/api/assets/${id}`)).body.asset.moods;
    expect(await moods(calm.id)).toEqual(["Calm"]);
    expect(await moods(fight.id)).toEqual(["Danger"]);
    expect(await moods(kept.id)).toEqual(["Sacred"]);
    expect(await moods(vague.id)).toBeUndefined();
  });
});

describe("going back to an earlier version of the scenes", () => {
  it("counts like a save: a place whose scene is back is in the plan again", async () => {
    const a = await planned();
    const [one, two] = a.plan.places.filter((p: any) => !p.removed).map((p: any) => p.id) as string[];
    const removed = async (id: string) => (await api(`/api/adventures/${a.id}`)).body.adventure.plan.places.find((p: any) => p.id === id).removed ?? false;
    const v1 = (await api(`/api/scenes/${a.id}`, { method: "PUT", json: { base: 0, scenes: [{ id: one, name: "One" }, { id: two, name: "Two" }] } })).body.version;
    const v2 = (await api(`/api/scenes/${a.id}`, { method: "PUT", json: { base: v1, scenes: [{ id: one, name: "One" }] } })).body.version;
    expect(await removed(two)).toBe(true);
    expect((await api(`/api/scenes/${a.id}/versions/${v1}/restore`, { method: "POST" })).body).toMatchObject({ version: v2 + 1, restored: v1 });
    expect(await removed(two)).toBe(false);
    await api(`/api/scenes/${a.id}/versions/${v2}/restore`, { method: "POST" });
    expect(await removed(two)).toBe(true);
  });
});

describe("deleting an adventure", () => {
  const PASSAGE = "lantern swings above the seventh stair";
  it("removes text, plan, scenes and versions, also from the files; the library stays", async () => {
    const a = await planned();
    await api("/api/assets?kind=fx&filename=knock.wav", { body: wav(0.2, 300) });
    const gone = (await api("/api/adventures?filename=secret.txt", { body: `${PASSAGE}. `.repeat(400) })).body.adventure;
    await api(`/api/scenes/${gone.id}`, { method: "PUT", json: { base: 0, scenes: [{ id: "s1", name: PASSAGE }] } });
    await api(`/api/scenes/${gone.id}`, { method: "PUT", json: { base: 1, scenes: [] } });
    const answers = join(dir, "planner-answers");
    mkdirSync(answers, { recursive: true });
    writeFileSync(join(answers, "1.txt"), JSON.stringify({ quote: PASSAGE }));
    writeFileSync(join(answers, "2.txt"), JSON.stringify({ quote: "a passage from another book" }));

    expect(await api(`/api/adventures/${gone.id}`, { method: "DELETE" })).toEqual({ status: 200, body: { deleted: gone.id } });
    expect((await api(`/api/adventures/${gone.id}`)).status).toBe(404);
    expect((await api("/api/adventures")).body.adventures.map((x: any) => x.id)).toEqual([a.id]);
    expect((await api(`/api/scenes/${gone.id}/versions`)).body.versions ?? []).toEqual([]);
    expect(app.db.assets()).toHaveLength(1);
    expect(readdirSync(answers)).toEqual(["2.txt"]);
    // Not only marked as free: no file of the data folder holds the text any more.
    for (const f of readdirSync(dir).filter((x) => x.startsWith("moodforge.sqlite"))) expect(readFileSync(join(dir, f)).includes(PASSAGE), f).toBe(false);
    expect((await api(`/api/adventures/${gone.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("is not undone by a device that still has its scenes open", async () => {
    const id = "hand-set-0001";
    await api("/api/adventures/by-hand", { json: { id, name: "Harbour" } });
    await api(`/api/scenes/${id}`, { method: "PUT", json: { base: 0, scenes: [{ id: "s1" }] } });
    await api(`/api/adventures/${id}`, { method: "DELETE" });
    const deleted = { status: 410, body: { code: "deleted", error: expect.stringMatching(/deleted on the server/) } };
    expect(await api(`/api/scenes/${id}`)).toMatchObject(deleted);
    expect(await api(`/api/scenes/${id}`, { method: "PUT", json: { base: 0, scenes: [{ id: "s1" }] } })).toMatchObject(deleted);
    expect(await api("/api/adventures/by-hand", { json: { id, name: "Harbour" } })).toMatchObject(deleted);
    expect(app.db.adventures()).toHaveLength(0);
  });

  it("waits until planning is over, and takes back what is still queued", async () => {
    const a = await planned();
    planner = Object.assign(new RecordedPlanner(raw, 50_000));
    await app.close();
    await start();
    await api(`/api/adventures/${a.id}/plan`, { json: {} });
    expect((await api(`/api/adventures/${a.id}`, { method: "DELETE" })).status).toBe(409);
    await api(`/api/adventures/${a.id}/plan/cancel`, { json: {} });
    await api(`/api/adventures/${a.id}/generate`, { json: {} });
    await api(`/api/adventures/${a.id}`, { method: "DELETE" });
    expect(app.db.jobs("queued")).toHaveLength(0);
  });
});

describe("pdf text", () => {
  it("drops running headers and footers", async () => {
    const { stripRunningLines } = await import("../src/extract");
    const body = ["The mill.", "The cellar.", "The river.", "The road."];
    const pages = body.map((b, n) => `${n + 1}Guide · Draft 3\n${b}\nSection 1 of 4 continues\nFooter line`);
    // Repeating edge lines go, digits ignored; the body stays.
    expect(stripRunningLines(pages)).toEqual(body);
  });
});

describe("a database that cannot be written while a plan is made", () => {
  const readOnly = (on: boolean) => app.db.sql.exec(`PRAGMA query_only = ${on ? "ON" : "OFF"}`);
  /** An adventure whose planning waits for `answer`. */
  async function planning() {
    const id = (await api("/api/adventures?filename=mill.txt", { body: text })).body.adventure.id;
    app.adventures.retryMs = 20;
    let answer = () => {}, fail = (_: Error) => {};
    const plan = planner.plan.bind(planner);
    planner.plan = async (...a) => { await new Promise<void>((y, n) => { answer = y; fail = n; }); return plan(...a); };
    app.adventures.startPlanning(id);
    return { id, answer: () => answer(), fail: (e: Error) => fail(e) };
  }

  it("keeps the finished plan and stores it later", async () => {
    const p = await planning();
    readOnly(true);
    p.answer();
    await new Promise((r) => setTimeout(r, 80));
    expect(app.adventures.view(p.id).plan ?? null).toBeNull();
    readOnly(false);
    await app.adventures.whenPlanned(p.id);
    expect(app.adventures.view(p.id)).toMatchObject({ planning: { status: "idle" }, plan: { places: [expect.anything(), expect.anything()] } });
  });

  it("notes a failure later, without ending the server", async () => {
    const p = await planning();
    readOnly(true);
    p.fail(new Error("odd"));
    await app.adventures.whenPlanned(p.id); // an unhandled rejection here would fail the test run
    readOnly(false);
    await expect.poll(() => app.adventures.view(p.id).planning.status).toBe("failed");
  });

  it("does not hold back budget for a planning that could not start", async () => {
    await app.close();
    Object.assign(planner, { estimate: () => ({ low: 1, high: 2, max: 5, known: true }) });
    await start({ PLANNER_BUDGET_USD_MONTH: "4" });
    const id = (await api("/api/adventures?filename=mill.txt", { body: text })).body.adventure.id;
    readOnly(true);
    expect(() => app.adventures.startPlanning(id)).toThrow();
    readOnly(false);
    expect(app.plannerBudget.usage().reserved_usd).toBe(0);
  });

  it("counts a cost it cannot write yet, and writes it later", () => {
    const b = new PlannerBudget(app.db, 4);
    readOnly(true);
    b.book({ purpose: "plan", model: "m", input_tokens: 1, output_tokens: 1, usd: 3.5 } as never);
    expect(b.usage().spent_usd).toBe(3.5);
    expect(b.refusal(1)).toMatch(/Only|only|left/);
    readOnly(false);
    expect(b.usage().spent_usd).toBe(3.5);
    expect(app.db.llmSpent(new Date().toISOString().slice(0, 7))).toBe(3.5);
  });
});

describe("a change with a value of the wrong kind", () => {
  it("is refused with its reason, not taken as done", async () => {
    const a = await planned(), item = a.plan.places[0].items[0].id, place = a.plan.places[0].id;
    const patch = (path: string, json: unknown) => api(`/api/adventures/${a.id}/${path}`, { method: "PATCH", json });
    expect(await patch(`items/${item}`, { removed: "yes" })).toMatchObject({ status: 400, body: { error: "removed must be true or false" } });
    expect((await patch(`items/${item}`, { status: "later" })).body.error).toMatch(/status must be one of library, generate, on_demand/);
    expect((await patch(`places/${place}`, { name: 7 })).status).toBe(400);
    expect((await patch(`items/${item}`, { label: "Renamed", prompt: null })).status).toBe(200);
  });
});
