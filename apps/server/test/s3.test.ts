// S3 backend against an S3-compatible server: the small one in fake-s3.ts, or a real one (MinIO) with
// S3_TEST_ENDPOINT=http://127.0.0.1:9000 S3_TEST_KEY=... S3_TEST_SECRET=... npm test
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createApp, createStore, type App } from "../src/app";
import { LATEST } from "../src/backup";
import { readConfig, type Config } from "../src/config";
import { copyObjects } from "../src/migrate";
import { LocalStore } from "../src/store/local";
import { S3Store } from "../src/store/s3";
import { StorageError } from "../src/store/types";
import { fakeS3, type FakeS3 } from "./fake-s3";
import { FakeGenerator, wav } from "./helpers";

let endpoint = process.env.S3_TEST_ENDPOINT;

describe("S3 storage", () => {
  let fake: FakeS3 | undefined;
  beforeAll(async () => {
    if (!endpoint) endpoint = (fake = await fakeS3(process.env.S3_TEST_BUCKET ?? "moodforge-test")).endpoint;
  });
  afterAll(() => fake?.close());
  let dir: string;
  let prefix: string;
  const apps: App[] = [];
  let saved: (string | undefined)[] = [];
  const env = () => ({
    DATA_DIR: dir, STORAGE: "s3", S3_BUCKET: process.env.S3_TEST_BUCKET ?? "moodforge-test",
    S3_ENDPOINT: endpoint!, S3_REGION: "eu-central-1", S3_PREFIX: prefix,
  });
  const start = async (cfg: Config) => {
    const app = await createApp(cfg, { generator: new FakeGenerator(), log: () => undefined, backupDelayMs: 10 });
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    apps.push(app);
    return { app, base: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` };
  };

  beforeEach(() => {
    // Test server credentials; never real AWS keys from the environment.
    saved = [process.env.AWS_ACCESS_KEY_ID, process.env.AWS_SECRET_ACCESS_KEY];
    process.env.AWS_ACCESS_KEY_ID = process.env.S3_TEST_KEY ?? "S3RVER";
    process.env.AWS_SECRET_ACCESS_KEY = process.env.S3_TEST_SECRET ?? "S3RVER";
    dir = mkdtempSync(join(tmpdir(), "moodforge-s3-"));
    prefix = `t${Date.now()}${Math.floor(Math.random() * 1e6)}/`;
  });
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.close();
    for (const [k, v] of [["AWS_ACCESS_KEY_ID", saved[0]], ["AWS_SECRET_ACCESS_KEY", saved[1]]] as const)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  });

  it("stores, finds and lists objects; a missing key is reported as missing", async () => {
    const s3 = createStore(readConfig(env()));
    await s3.put("audio/x.wav", Buffer.from("abc"), "audio/wav");
    expect((await s3.get("audio/x.wav"))?.toString()).toBe("abc");
    expect(await s3.exists("audio/x.wav")).toBe(true);
    expect(await s3.exists("audio/nope.wav")).toBe(false);
    expect(await s3.get("audio/nope.wav")).toBeUndefined();
    expect(await s3.list("audio/")).toEqual(["audio/x.wav"]);
  });

  it("generates into S3, serves the file through the server, backs up and restores the index", async () => {
    const cfg = readConfig(env());
    const { app, base } = await start(cfg);
    const res = await fetch(`${base}/api/requests`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "fx", description: "door slam", policy: "generate" }),
    });
    const id = ((await res.json()) as any).requests[0].id;
    await app.gen.whenIdle();
    const r = ((await (await fetch(`${base}/api/requests/${id}`)).json()) as any).request;
    expect(r.status).toBe("ready");
    const key = r.assets[0].object_key;
    expect(await createStore(cfg).exists(key)).toBe(true);
    const { url } = (await (await fetch(`${base}/api/assets/${r.assets[0].id}/url`)).json()) as any;
    const file = await fetch(base + url);
    expect(file.status).toBe(200);
    expect((await file.arrayBuffer()).byteLength).toBe(r.assets[0].bytes);

    await app.backup.flush();
    expect(await createStore(cfg).exists(LATEST)).toBe(true);

    // A fresh machine with the same bucket gets the library back.
    const dir2 = mkdtempSync(join(tmpdir(), "moodforge-s3b-"));
    try {
      const { base: base2 } = await start(readConfig({ ...env(), DATA_DIR: dir2 }));
      const assets = ((await (await fetch(`${base2}/api/assets`)).json()) as any).assets;
      expect(assets.map((a: any) => a.id)).toEqual([r.assets[0].id]);
    } finally {
      for (const a of apps.splice(1)) await a.close();
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it("gives up on a server that takes the connection and never answers", async () => {
    const { createServer } = await import("node:net");
    const open: import("node:net").Socket[] = [];
    const silent = createServer((c) => { open.push(c); c.on("error", () => undefined); c.resume(); });
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
    try {
      const store = new S3Store("b", "eu-central-1", `http://127.0.0.1:${(silent.address() as AddressInfo).port}`, "", 100);
      const t0 = Date.now();
      await expect(store.put("audio/x.wav", Buffer.from("abc"), "audio/wav")).rejects.toThrow(StorageError);
      expect(Date.now() - t0).toBeLessThan(5000);
    } finally {
      for (const c of open) c.destroy();
      silent.close();
    }
  }, 10_000);

  it("keeps finished takes while the bucket refuses files, then stores them", async () => {
    if (!fake) return; // a real server is not asked to fail
    fake.refuse = (m, key) => m === "PUT" && key.includes("audio/");
    const cfg = readConfig(env());
    const gen = new FakeGenerator();
    const app = await createApp(cfg, { generator: gen, log: () => undefined, generation: { probeMs: 20 } });
    apps.push(app);
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    try {
      app.gen.submit({ kind: "fx", description: "a heavy bell", policy: "generate" });
      await expect.poll(() => app.gen.status().problems.length).toBe(1);
      expect(app.gen.status().unstored).toBe(1);
      app.gen.submit({ kind: "fx", description: "a wooden wheel", policy: "generate" });
      // The small test write gets through, the take does not: nothing new is bought all the same.
      await new Promise((r) => setTimeout(r, 1500));
      expect(gen.calls).toHaveLength(1);
    } finally { fake.refuse = undefined; }
    await expect.poll(() => app.db.jobs("done").length, { timeout: 15_000 }).toBe(2);
    expect(gen.calls).toHaveLength(2);
  }, 20_000);

  it("migrates local files to S3 and verifies them", async () => {
    const local = await createApp(readConfig({ DATA_DIR: dir }), { generator: new FakeGenerator(), log: () => undefined });
    apps.push(local);
    await local.lib.ingest(wav(0.5, 300), "wav", { kind: "fx", title: "a", source: "imported" });
    await local.lib.ingest(wav(0.5, 310), "wav", { kind: "fx", title: "b", source: "imported" });
    const s3 = createStore(readConfig(env()));
    const r1 = await copyObjects(local.db, new LocalStore(join(dir, "objects")), s3);
    expect(r1).toMatchObject({ copied: 2, already: 0, failed: [], missing: [] });
    const r2 = await copyObjects(local.db, new LocalStore(join(dir, "objects")), s3);
    expect(r2).toMatchObject({ copied: 0, already: 2 });
  });
});
