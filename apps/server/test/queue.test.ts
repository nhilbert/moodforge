// The generation queue when things go wrong: storage, database and disk out of order, limits of the
// provider, stops in the middle, calls repeated by the browser. Fake generator, no credits.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { RawPlan } from "@moodforge/domain";
import { createApp, type App } from "../src/app";
import { readConfig } from "../src/config";
import { GenerationError } from "../src/elevenlabs";
import { INTERRUPTED, type GenerationOptions } from "../src/generation";
import { RecordedPlanner } from "../src/planner/recorded";
import { StorageError } from "../src/store/types";
import { FakeGenerator } from "./helpers";

let dir: string, app: App, fake: FakeGenerator, base: string;

async function start(generation: Partial<GenerationOptions> = {}, env: Record<string, string> = {}, planner?: RecordedPlanner) {
  app = await createApp(readConfig({ DATA_DIR: dir, ...env }), {
    generator: fake, planner, log: () => undefined, backupDelayMs: 60_000,
    generation: { backoffMs: () => 10, probeMs: 10, ...generation },
  });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}
const api = async (path: string, json?: unknown, method = json === undefined ? "GET" : "POST") => {
  const res = await fetch(base + path, { method, ...(json !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(json) } : {}) });
  return { status: res.status, body: (await res.json()) as any };
};
const order = async (description: string, more: object = {}) => (await api("/api/requests", { kind: "fx", description, policy: "generate", ...more })).body.requests[0].id as string;
const spool = () => (existsSync(join(dir, "spool")) ? readdirSync(join(dir, "spool")) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "moodforge-queue-"));
  fake = new FakeGenerator(10);
  await start();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a finished take that cannot be stored", () => {
  it("is kept, holds the queue, and is stored once storage works; nothing is made twice", async () => {
    await app.close();
    await start({ sfxConcurrency: 1 });
    const put = app.lib.store.put.bind(app.lib.store);
    let broken = true;
    app.lib.store.put = async (...a) => { if (broken) throw new StorageError("the bucket cannot be reached"); return put(...a); };
    const ids = [await order("a heavy bell"), await order("a wooden wheel"), await order("a torn cloth")];
    await expect.poll(async () => (await api("/api/health")).body.generation_paused).toBe(true);
    await sleep(200); // several probes later
    expect(fake.calls).toHaveLength(1); // no more is bought while it could not be kept
    const { queue } = (await api("/api/settings")).body.server;
    expect(queue).toMatchObject({ problems: [expect.stringMatching(/bucket cannot be reached/)], queued: 2, unstored: 1 });
    const first = (await api(`/api/requests/${ids[0]}`)).body.request;
    expect(first).toMatchObject({ status: "generating", error: expect.stringMatching(/Made and paid for, but not stored yet/) });
    expect((await api("/api/usage")).body.spent).toBe(28);

    broken = false;
    await expect.poll(async () => (await api(`/api/requests/${ids[2]}`)).body.request.status, { timeout: 15_000 }).toBe("ready");
    const done = (await api(`/api/requests/${ids[0]}`)).body.request;
    expect(done).toMatchObject({ status: "ready", assets: [{ provenance: { credits: 28 } }] });
    expect(done.error).toBeUndefined();
    expect(fake.calls).toHaveLength(3);
    expect((await api("/api/usage")).body.spent).toBe(84);
    await expect.poll(spool).toEqual([]);
    expect((await api("/api/health")).body.generation_paused).toBe(false);
  }, 20_000);

  it("survives a stop: the next start stores it, also when the job was still marked as running", async () => {
    app.lib.store.put = async () => { throw new StorageError("down"); };
    const id = await order("a heavy bell");
    await expect.poll(() => app.db.jobs("storing").length).toBe(1);
    const job = app.db.jobs("storing")[0];
    await app.close();
    expect(spool()).toHaveLength(2);
    await start();
    await expect.poll(async () => (await api(`/api/requests/${id}`)).body.request.status).toBe("ready");
    expect(fake.calls).toHaveLength(1);

    // A crash right after the file was written, before the job said so.
    app.lib.store.put = async () => { throw new StorageError("down"); };
    const second = await order("a wooden wheel");
    await expect.poll(() => app.db.jobs("storing").length).toBe(1);
    const { credits: _, credits_source: __, ...j } = app.db.jobs("storing")[0];
    await app.close();
    const { Db } = await import("../src/db");
    const db = new Db(join(dir, "moodforge.sqlite"));
    db.putJob({ ...j, status: "running", finished_at: undefined });
    db.close();
    await start();
    await expect.poll(async () => (await api(`/api/requests/${second}`)).body.request.status).toBe("ready");
    expect(app.db.job(job.id)?.status).toBe("done");
    expect((await api("/api/usage")).body.spent).toBe(56);
    expect(fake.calls).toHaveLength(2);
  });
});

describe("a server disk that takes nothing", () => {
  it("puts a paid take into object storage when the server stops, and fetches it at the next start", async () => {
    const put = app.lib.store.put.bind(app.lib.store);
    writeFileSync(join(dir, "spool"), "a file where the folder should be: nothing can be written there");
    app.lib.store.put = async (k, ...a) => { if (k.startsWith("audio/")) throw new StorageError("down"); return put(k, ...a); };
    const id = await order("a heavy bell");
    await expect.poll(() => app.db.jobs("storing").length).toBe(1);
    await app.close();
    rmSync(join(dir, "spool"));
    await start();
    await expect.poll(async () => (await api(`/api/requests/${id}`)).body.request.status).toBe("ready");
    expect(fake.calls).toHaveLength(1);
    expect((await api("/api/usage")).body.spent).toBe(28);
    await app.close();
    await start();
    await expect.poll(() => app.lib.store.list("unsaved/")).toEqual([]); // cleared once it is in the library
  });
});

describe("a database that cannot be written", () => {
  it("does not end the server; the outcome is written later and the queue goes on", async () => {
    await app.close();
    await start({ sfxConcurrency: 1 });
    let bothOrdered = () => {};
    const ordered = new Promise<void>((r) => { bothOrdered = r; });
    const sfx = fake.sfx.bind(fake);
    fake.sfx = async (p, signal) => {
      fake.sfx = sfx;
      await ordered;
      app.db.sql.exec("PRAGMA query_only = ON"); // while the take is made: every write fails, as with a full disk
      return sfx(p, signal);
    };
    const id = await order("a heavy bell");
    const next = await order("a wooden wheel");
    bothOrdered();
    await expect.poll(async () => (await api("/api/health")).body.generation_paused).toBe(true);
    await sleep(60);
    expect(fake.calls).toHaveLength(1);
    expect((await api("/api/assets")).status).toBe(200); // the library is still there
    app.db.sql.exec("PRAGMA query_only = OFF");
    await expect.poll(async () => (await api(`/api/requests/${next}`)).body.request.status, { timeout: 10_000 }).toBe("ready");
    expect((await api(`/api/requests/${id}`)).body.request).toMatchObject({ status: "ready", assets: [expect.anything()] });
    expect(fake.calls).toHaveLength(2);
  }, 15_000);

  it("buys nothing while the disk is almost full", async () => {
    await app.close();
    let free = 1024;
    await start({ freeBytes: () => free });
    const id = await order("a heavy bell");
    await sleep(80);
    expect(fake.calls).toHaveLength(0);
    expect((await api("/api/settings")).body.server.queue.problems[0]).toMatch(/disk is almost full/);
    free = 1e9;
    await expect.poll(async () => (await api(`/api/requests/${id}`)).body.request.status, { timeout: 10_000 }).toBe("ready");
  }, 15_000);
});

describe("what the provider says", () => {
  it("lets the whole lane wait as long as it asks after too many requests", async () => {
    fake.failures.push(new GenerationError("too many", true, 429, { retryAfterMs: 400 }));
    await app.close();
    await start({ sfxConcurrency: 1 });
    const ids = [await order("a heavy bell"), await order("a wooden wheel")];
    await expect.poll(() => fake.calls.length).toBe(1);
    await sleep(250);
    expect(fake.calls).toHaveLength(1);
    expect((await api("/api/settings")).body.server.queue.problems[0]).toMatch(/busy/);
    expect((await api("/api/health")).body.generation_paused).toBe(false);
    await app.gen.whenIdle();
    for (const id of ids) expect((await api(`/api/requests/${id}`)).body.request).toMatchObject({ status: "ready", jobs: [{ attempts: 1 }] });
    expect(fake.calls).toHaveLength(3);
  });

  it("gives the lane up after a while, with a reason, and books nothing", async () => {
    for (let i = 0; i < 500; i++) fake.failures.push(new GenerationError("too many", true, 429));
    await app.close();
    await start({ giveUpMs: 200 });
    await order("a heavy bell"); await order("a wooden wheel"); await order("a torn cloth");
    await app.gen.whenIdle();
    const failed = app.db.jobs("failed");
    expect(failed).toHaveLength(3);
    for (const j of failed) { expect(j.error).toMatch(/too many requests.*Nothing was charged/i); expect(j.credits).toBeUndefined(); }
  });

  it("does not try the rest of the queue when the account has no credits left", async () => {
    await app.close();
    await start({ sfxConcurrency: 1 });
    fake.failures.push(new GenerationError("No credits left at ElevenLabs.", false, 401, { quota: true }));
    let answer = () => {};
    fake.hold = new Promise((r) => { answer = r; });
    await order("a heavy bell"); await order("a wooden wheel");
    answer();
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(1);
    expect(app.db.jobs("failed").map((j) => j.error)).toEqual(["No credits left at ElevenLabs.", "No credits left at ElevenLabs."]);
  });

  it("books a call that may have been charged, once, and says so", async () => {
    fake.failures.push(new GenerationError("no answer in time", false, undefined, { maybeCharged: true }));
    await order("a heavy bell");
    await app.gen.whenIdle();
    const [j] = app.db.jobs("failed");
    expect(j).toMatchObject({ maybe_charged: true, credits: j.estimated_credits, credits_source: "estimate" });
    expect((await api("/api/usage")).body).toMatchObject({ spent: j.estimated_credits, unclear: j.estimated_credits, unclear_jobs: 1 });
    expect(fake.calls).toHaveLength(1);
  });
});

describe("start and stop", () => {
  it("makes no paid call before the server has its port", async () => {
    fake = new FakeGenerator(10_000);
    await app.close();
    await start({ sfxConcurrency: 1 });
    await order("a heavy bell"); await order("a wooden wheel");
    await expect.poll(() => fake.calls.length).toBe(1);
    const t0 = Date.now();
    await app.close();
    expect(Date.now() - t0).toBeLessThan(3000);
    fake = new FakeGenerator(5);
    app = await createApp(readConfig({ DATA_DIR: dir }), { generator: fake, log: () => undefined });
    await sleep(50);
    expect(fake.calls).toHaveLength(0);
    // The call cut off by the stop is booked and not made again; the other one waited.
    expect(app.db.jobs("failed")).toMatchObject([{ error: INTERRUPTED, maybe_charged: true }]);
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(1);
  });

  it("does not wait for a connection that stays open", async () => {
    const { connect } = await import("node:net");
    const s = connect(Number(new URL(base).port), "127.0.0.1");
    s.on("error", () => undefined);
    s.write("POST /api/assets?kind=fx&filename=a.wav HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\nabc");
    await sleep(50);
    const t0 = Date.now();
    await app.close();
    expect(Date.now() - t0).toBeLessThan(5000);
    s.destroy();
  }, 10_000);
});

describe("calls the browser repeats", () => {
  const KEY = "01JABCDEFGHJKMNPQRSTVWXYZ0";

  it("orders once per request key", async () => {
    const body = { kind: "fx", description: "a heavy bell", policy: "generate", request_key: KEY };
    const [a, b] = await Promise.all([api("/api/requests", body), api("/api/requests", body)]);
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(b.body.group_id).toBe(a.body.group_id);
    expect(b.body.requests.map((r: any) => r.id)).toEqual(a.body.requests.map((r: any) => r.id));
    expect(b.body.estimated_credits).toBe(a.body.estimated_credits);
    await app.gen.whenIdle();
    const id = a.body.requests[0].id;
    // The same for one more take. A key belongs to one order.
    expect((await api(`/api/requests/${id}/takes`, { request_key: KEY })).status).toBe(409);
    for (let i = 0; i < 2; i++) expect((await api(`/api/requests/${id}/takes`, { request_key: KEY + "b" })).status).toBe(202);
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(2);
    // Without a key, as older apps send it, each call is an order; also with no body at all.
    expect((await fetch(`${base}/api/requests/${id}/takes`, { method: "POST" })).status).toBe(202);
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(3);
    expect((await api("/api/requests", { ...body, request_key: "no spaces please" })).status).toBe(400);
  });
});

describe("adventure lines", () => {
  const fixture = (f: string) => JSON.parse(readFileSync(new URL(`../../../packages/domain/test/fixtures/${f}`, import.meta.url), "utf8"));
  let id: string;
  const plan = async (o: Partial<GenerationOptions> = {}) => {
    await app.close();
    await start(o, {}, new RecordedPlanner(fixture("mill-raw.json") as RawPlan));
    const up = await fetch(`${base}/api/adventures?filename=mill.txt`, { method: "POST", body: (fixture("mill-pages.json") as string[]).join("\f") });
    id = ((await up.json()) as any).adventure.id;
    await api(`/api/adventures/${id}/plan`, {});
    await app.adventures.whenPlanned(id);
    return (await api(`/api/adventures/${id}`)).body.adventure;
  };
  const lines = (a: any) => a.plan.places.flatMap((p: any) => p.items) as any[];

  it("orders a line and a further take once per request key", async () => {
    const line = lines(await plan()).find((i) => i.layer === "fx");
    for (let i = 0; i < 2; i++) expect(await api(`/api/adventures/${id}/generate`, { items: [line.id], request_key: "generate-1" })).toMatchObject({ status: 202, body: i ? { repeated: true } : { adventure: {} } });
    await app.gen.whenIdle();
    const n = fake.calls.length;
    await api(`/api/adventures/${id}`); // takes the files over into the line
    for (let i = 0; i < 2; i++) {
      expect((await api(`/api/adventures/${id}/items/${line.id}/takes`, { request_key: "take-0001" })).status).toBe(202);
      await app.gen.whenIdle(); // the first one is done: only the key tells the second call from a new order
      await api(`/api/adventures/${id}`);
    }
    expect(fake.calls).toHaveLength(n + 1);
  });

  it("makes takes that still wait from the changed line", async () => {
    fake = new FakeGenerator(150);
    const line = lines(await plan({ sfxConcurrency: 1 })).find((i) => i.layer === "fx");
    await order("something before it");
    await api(`/api/adventures/${id}/generate`, { items: [line.id] });
    const res = await api(`/api/adventures/${id}/items/${line.id}`, { prompt: "a rusty chain dragged over stone" }, "PATCH");
    expect(res.status).toBe(200);
    await app.gen.whenIdle();
    expect(JSON.stringify(fake.calls.at(-1)!.params)).toMatch(/rusty chain/);
    const item = lines((await api(`/api/adventures/${id}`)).body.adventure).find((i) => i.id === line.id);
    expect(app.db.asset(item.asset_ids[0])!.description).toMatch(/rusty chain/);
  });

  it("offers and makes the opener alone when only its take failed", async () => {
    const fight = lines(await plan({ musicConcurrency: 1 })).find((i) => i.layer === "music" && i.state === "fight");
    fake.failures.push(new GenerationError("bad prompt", false, 400)); // the opener is made first
    await api(`/api/adventures/${id}/generate`, { items: [fight.id] });
    await app.gen.whenIdle();
    let a = (await api(`/api/adventures/${id}`)).body.adventure;
    const x = a.extras[fight.id];
    expect(x.assets.every((s: any) => s.role === "bed")).toBe(true);
    expect(x.credits).toBe(0);
    expect(x.opener_credits).toBeGreaterThan(0);
    const n = fake.calls.length;
    await api(`/api/adventures/${id}/generate`, {}); // "generate everything" leaves it alone
    await app.gen.whenIdle();
    const before = fake.calls.filter((c) => c.kind === "music").length;
    await api(`/api/adventures/${id}/generate`, { items: [fight.id] });
    await app.gen.whenIdle();
    expect(fake.calls.filter((c) => c.kind === "music").length).toBe(before + 1);
    expect(fake.calls.length).toBeGreaterThan(n);
    a = (await api(`/api/adventures/${id}`)).body.adventure;
    const now = a.extras[fight.id];
    expect(now.assets.filter((s: any) => s.role === "opener")).toHaveLength(1);
    expect(new Set(now.assets.map((s: any) => s.family_id)).size).toBe(1);
    expect(now.opener_credits).toBeUndefined();
  });

  it("answers progress without text, plan or files", async () => {
    const line = lines(await plan()).find((i) => i.layer === "fx");
    await api(`/api/adventures/${id}/generate`, { items: [line.id] });
    await app.gen.whenIdle();
    const p = await api(`/api/adventures/${id}/progress`);
    expect(p.body).toEqual({ planning: expect.objectContaining({ status: "idle" }), items: { [line.id]: expect.objectContaining({ state: "ready", done: 1, files: 1 }) } });
    expect((await api("/api/adventures/nope/progress")).status).toBe(404);
  });
});

describe("cancelling while the call is on its way", () => {
  for (const [name, error] of [["too many requests", new GenerationError("busy", true, 429)], ["a passing failure", new GenerationError("later", true, 503)]] as const)
    it(`does not make it again after ${name}`, async () => {
      let answer = () => {};
      const sfx = fake.sfx.bind(fake);
      fake.failures.push(error);
      fake.sfx = async (p, s) => { await new Promise<void>((r) => { answer = r; }); return sfx(p, s); };
      const { body } = await api("/api/requests", { kind: "fx", description: "a heavy bell", policy: "generate" });
      app.gen.cancel([app.db.request(body.requests[0].id)!.group_id!]);
      fake.sfx = sfx;
      answer();
      await app.gen.whenIdle();
      expect(fake.calls).toHaveLength(1);
      expect((await api(`/api/requests/${body.requests[0].id}`)).body.request).toMatchObject({ status: "failed", jobs: [{ error: expect.stringMatching(/^Cancelled/) }] });
    });
});
