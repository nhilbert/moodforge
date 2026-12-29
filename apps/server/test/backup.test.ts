// Copies of the library index: when they are made, whose they are, and the way back.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app";
import { Backup, dailyBackups, LATEST, OWNER, restoreIfMissing, restoreIndex } from "../src/backup";
import { readConfig } from "../src/config";
import { Db, SCENE_VERSIONS, SCHEMA_VERSION } from "../src/db";
import { RESTORED } from "../src/generation";
import { StorageError, type ObjectStore } from "../src/store/types";
import { FakeGenerator, wav } from "./helpers";

/** Object storage in memory, shared by the "machines" of a test. */
class MemoryStore implements ObjectStore {
  readonly name = "memory";
  objects = new Map<string, Buffer>();
  down = false;
  puts: string[] = [];
  private check() { if (this.down) throw new StorageError("storage is down"); }
  async put(k: string, b: Buffer) { this.check(); this.puts.push(k); this.objects.set(k, Buffer.from(b)); }
  async get(k: string) { this.check(); return this.objects.get(k); }
  async exists(k: string) { this.check(); return this.objects.has(k); }
  async delete(k: string) { this.check(); this.objects.delete(k); }
  async list(p: string) { this.check(); return [...this.objects.keys()].filter((k) => k.startsWith(p)); }
}

let root: string, store: MemoryStore;
const opened: { close(): unknown }[] = [];
const file = (m: string) => join(root, m, "moodforge.sqlite");
/** A machine: its index and its backup. */
function machine(name: string, o: { delayMs?: number; maxWaitMs?: number } = {}) {
  mkdirSync(join(root, name), { recursive: true });
  const db = new Db(file(name));
  const backup = new Backup(db, store, join(root, name), { delayMs: 3_600_000, ...o });
  opened.push({ close: () => backup.close(100) }, db);
  return { db, backup };
}
const add = (db: Db, id: string) => db.putAsset({ id, kind: "fx", title: id, status: "active", source: "imported", created_at: "2026-01-01", sha256: id, tags: [] } as never);
const assetsIn = (b: Buffer | undefined) => {
  const f = join(root, `look-${Math.random()}.sqlite`);
  writeFileSync(f, b!);
  const d = new DatabaseSync(f);
  try { return (d.prepare("SELECT id FROM assets ORDER BY id").all() as { id: string }[]).map((r) => r.id); } finally { d.close(); }
};
const day = new Date().toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "moodforge-backup-")); store = new MemoryStore(); });
afterEach(async () => {
  for (const o of opened.splice(0)) try { await o.close(); } catch { /* closed by the test */ }
  rmSync(root, { recursive: true, force: true });
});

describe("when backups are made", () => {
  it("after any change, at the latest after the longest wait although changes go on", async () => {
    const { db } = machine("a", { delayMs: 60, maxWaitMs: 150 });
    const t = setInterval(() => db.logPlay("x", `s${Math.random()}`, "2026-01-01"), 20);
    await expect.poll(() => store.objects.has(LATEST), { timeout: 1000 }).toBe(true);
    clearInterval(t);
  });

  it("shows a failure, tries again by itself, and is late only when it lasts", async () => {
    const { db, backup } = machine("a", { delayMs: 10 });
    store.down = true;
    add(db, "one");
    await expect.poll(() => backup.status().last_error).toMatch(/storage is down/);
    expect(backup.status()).toMatchObject({ pending: true, late: true }); // there never was one
    store.down = false;
    await expect.poll(() => backup.status().last_at, { timeout: 3000 }).toBeTruthy();
    await expect.poll(() => backup.status()).toMatchObject({ pending: false, late: false, last_error: undefined });
    store.down = true;
    add(db, "two");
    await expect.poll(() => backup.status().last_error).toMatch(/storage is down/);
    expect(backup.status().late).toBe(false); // the last copy is a moment old
  });

  it("takes along what changes while a backup is tried again", async () => {
    const { db, backup } = machine("a", { delayMs: 10 });
    store.down = true;
    add(db, "one");
    await expect.poll(() => backup.status().last_error).toMatch(/storage is down/);
    const put = store.put.bind(store);
    let changed = false;
    store.put = async (k, b) => {
      if (k === LATEST && !changed) { changed = true; add(db, "two"); } // the copy being sent does not have it
      return put(k, b);
    };
    store.down = false;
    await expect.poll(() => store.objects.has(LATEST)).toBe(true);
    await expect.poll(() => assetsIn(store.objects.get(LATEST)), { timeout: 2000 }).toEqual(["one", "two"]);
    await expect.poll(() => backup.status().pending).toBe(false);
  });

  it("catches up after a crash", async () => {
    const a = machine("a");
    add(a.db, "one");
    a.db.close(); // no flush: the process is gone
    const b = machine("a", { delayMs: 10 });
    b.backup.start();
    await expect.poll(() => store.objects.has(LATEST)).toBe(true);
    await expect.poll(() => assetsIn(store.objects.get(LATEST))).toEqual(["one"]);
    await b.backup.close();
  });
});

describe("whose backup it is", () => {
  it("never writes over the shared copy of another installation, and keeps its own beside it", async () => {
    const a = machine("a"), b = machine("b");
    add(a.db, "good");
    expect(await a.backup.run()).toBe(true);
    add(b.db, "old-laptop");
    await b.backup.run();
    expect(assetsIn(store.objects.get(LATEST))).toEqual(["good"]);
    const s = b.backup.status();
    expect(s).toMatchObject({ late: true, last_error: expect.stringMatching(/belongs to another moodforge server/) });
    expect(assetsIn(store.objects.get(`backups/${s.installation}/moodforge-latest.sqlite`))).toEqual(["old-laptop"]);
    expect(store.objects.has(`backups/${s.installation}/moodforge-${day}.sqlite`)).toBe(true);
    // Said to be the right one, it takes over; then the other one is told.
    expect(await b.backup.run({ takeOver: true })).toBe(true);
    expect(b.backup.status().late).toBe(false);
    expect(assetsIn(store.objects.get(LATEST))).toEqual(["old-laptop"]);
    await a.backup.run();
    expect(a.backup.status().late).toBe(true);
    expect(assetsIn(store.objects.get(LATEST))).toEqual(["old-laptop"]);
  });

  it("claims the copy of a version without installation ids only when it knows all that is in it", async () => {
    const a = machine("a");
    add(a.db, "one");
    await a.backup.run();
    store.objects.delete(OWNER); // as an older version left it
    const other = machine("b");
    add(other.db, "two");
    await other.backup.run();
    expect(assetsIn(store.objects.get(LATEST))).toEqual(["one"]);
    expect(other.backup.status().last_error).toMatch(/does not know/);
    add(a.db, "three");
    await a.backup.run();
    expect(assetsIn(store.objects.get(LATEST))).toEqual(["one", "three"]);
    expect(a.backup.status().last_error).toBeUndefined();
  });

  it("moves with a restore: the new machine takes over, the old one is told", async () => {
    const old = machine("old");
    add(old.db, "one");
    await old.backup.run();
    mkdirSync(join(root, "new"));
    expect(await restoreIfMissing(file("new"), store)).toMatchObject({ key: LATEST, assets: 1 });
    const now = machine("new");
    add(now.db, "two");
    await now.backup.run();
    expect(now.backup.status()).toMatchObject({ late: false, last_error: undefined });
    expect(now.backup.status().installation).not.toBe(old.backup.status().installation);
    add(old.db, "stray");
    await old.backup.run();
    expect(old.backup.status().last_error).toMatch(/another moodforge server/);
    expect(assetsIn(store.objects.get(LATEST))).toEqual(["one", "two"]);
  });
});

describe("restoring", () => {
  it("takes the copy of a day, puts the index that is there aside with its journal, and leaves none behind", async () => {
    const a = machine("a");
    add(a.db, "one");
    await a.backup.run();
    add(a.db, "two");
    a.db.close();
    writeFileSync(file("a") + "-wal", "left over from a crash");
    writeFileSync(file("a") + "-shm", "left over from a crash");
    const [d] = await dailyBackups(store);
    expect(d.day).toBe(day);
    const r = await restoreIndex(file("a"), store, d.key);
    expect(r.assets).toBe(1);
    expect(readdirSync(join(root, "a")).sort()).toEqual(["moodforge.sqlite", ...["", "-shm", "-wal"].map((x) => r.moved!.split("/").pop()! + x)].sort());
    expect(machine("a").db.assets().map((x) => x.id)).toEqual(["one"]);
  });

  it("does not let a journal without its index into the restored one", async () => {
    const a = machine("a");
    add(a.db, "one");
    await a.backup.run();
    mkdirSync(join(root, "b"));
    writeFileSync(file("b") + "-wal", "stale");
    await restoreIfMissing(file("b"), store);
    expect(existsSync(file("b") + "-wal")).toBe(false);
    expect(machine("b").db.assets()).toHaveLength(1);
  });

  it("passes over a damaged copy for the newest sound one; with none it says so and creates nothing", async () => {
    const a = machine("a");
    for (let i = 0; i < 200; i++) add(a.db, `asset-${i}`);
    await a.backup.run();
    const good = store.objects.get(LATEST)!;
    store.objects.set(LATEST, good.subarray(0, good.length / 2));
    mkdirSync(join(root, "b"));
    const r = await restoreIfMissing(file("b"), store);
    expect(r).toMatchObject({ assets: 200, key: expect.stringMatching(new RegExp(`${day}\\.sqlite$`)) });
    for (const k of store.objects.keys()) if (k.endsWith(".sqlite")) store.objects.set(k, Buffer.from("junk"));
    mkdirSync(join(root, "c"));
    await expect(restoreIfMissing(file("c"), store)).rejects.toThrow(/could not be restored/);
    expect(readdirSync(join(root, "c"))).toEqual([]);
    // Storage out of reach is no reason to take an older copy or to start empty.
    store.down = true;
    await expect(restoreIfMissing(file("c"), store)).rejects.toThrow(/storage is down/);
  });

  it("does not start the jobs that waited in the copy", async () => {
    const env = (m: string) => readConfig({ DATA_DIR: join(root, m) });
    const fake = new FakeGenerator(5);
    const a = await createApp(env("a"), { generator: fake, log: () => undefined });
    opened.push(a);
    a.gen.submit({ kind: "fx", description: "a heavy bell", policy: "generate" }); // never listens: it waits
    await a.lib.ingest(wav(0.3, 300), "wav", { kind: "fx", title: "x", source: "imported" });
    await a.backup.run();
    await a.close();
    mkdirSync(join(root, "b"), { recursive: true });
    await restoreIndex(file("b"), a.lib.store, LATEST);
    const b = await createApp(env("b"), { generator: fake, log: () => undefined });
    opened.push(b);
    await new Promise<void>((r) => b.server.listen(0, "127.0.0.1", r));
    await b.gen.whenIdle();
    await sleep(30);
    expect(fake.calls).toHaveLength(0);
    expect(b.db.jobs("failed")).toMatchObject([{ error: RESTORED }]);
    // Only that once: what is ordered now is made, also after another start.
    b.gen.submit({ kind: "fx", description: "a wooden wheel", policy: "generate" });
    await b.gen.whenIdle();
    expect(fake.calls).toHaveLength(1);
  });

  it("never backs up an index restored to try it out", async () => {
    const a = machine("a");
    add(a.db, "one");
    await a.backup.run();
    mkdirSync(join(root, "drill"));
    await restoreIndex(file("drill"), store, LATEST, { tryOut: true });
    const d = machine("drill", { delayMs: 5 });
    store.puts = [];
    d.backup.start();
    add(d.db, "two");
    await sleep(50);
    expect(store.puts).toEqual([]);
    expect(d.backup.status()).toMatchObject({ off: true, late: false });
  });
});

describe("the database's structure", () => {
  /** The tables as they were before versions were counted. */
  const oldIndex = () => {
    mkdirSync(join(root, "a"));
    const { db } = machine("a");
    add(db, "one");
    db.putSetting("scenes:adv1", { version: 7, updated_at: "2026-01-01T00:00:00.000Z", scenes: [{ name: "Inn" }] });
    db.sql.exec("DROP TABLE request_keys; DROP TABLE scene_versions; PRAGMA user_version = 0;");
    db.close();
  };

  it("brings an older index up to date, keeps its content and a copy from before", () => {
    oldIndex();
    const { db } = machine("a");
    expect((db.sql.prepare("PRAGMA user_version").get() as any).user_version).toBe(SCHEMA_VERSION);
    expect(db.assets().map((x) => x.id)).toEqual(["one"]);
    expect(assetsIn(readFileSync(file("a") + ".structure-0"))).toEqual(["one"]);
    // The first save also keeps what was there before versions were kept.
    expect(db.putScenes("adv1", [{ name: "Mill" }]).version).toBe(8);
    expect(db.sceneVersions("adv1").map((v) => [v.version, v.names])).toEqual([[8, ["Mill"]], [7, ["Inn"]]]);
  });

  it("refuses an index of a newer version instead of damaging it", () => {
    const { db } = machine("a");
    db.sql.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    expect(() => new Db(file("a"))).toThrow(/newer moodforge/);
  });

  it("writes all of a transaction or nothing, and runs what follows only after it", () => {
    const { db } = machine("a");
    const ran: string[] = [];
    expect(() => db.tx(() => { add(db, "one"); db.afterCommit(() => ran.push("lost")); throw new Error("no"); })).toThrow("no");
    expect(db.assets()).toEqual([]);
    db.tx(() => { db.tx(() => add(db, "two")); db.afterCommit(() => ran.push("after")); expect(ran).toEqual([]); });
    expect(ran).toEqual(["after"]);
  });
});

describe("versions of the scenes", () => {
  it("lists the last ones and brings one back as a new version", async () => {
    const app = await createApp(readConfig({ DATA_DIR: join(root, "a") }), { generator: new FakeGenerator(), log: () => undefined });
    opened.push(app);
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/scenes/adv1`;
    const call = async (path = "", method = "GET", json?: unknown) => {
      const r = await fetch(url + path, { method, headers: { "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });
      return { status: r.status, body: (await r.json()) as any };
    };
    for (let v = 0; v < SCENE_VERSIONS + 3; v++) expect((await call("", "PUT", { base: v, scenes: [{ id: "s", name: `Scene ${v + 1}` }] })).status).toBe(200);
    const list = (await call("/versions")).body;
    expect(list.current).toBe(SCENE_VERSIONS + 3);
    expect(list.versions).toHaveLength(SCENE_VERSIONS);
    expect(list.versions[0]).toMatchObject({ version: SCENE_VERSIONS + 3, scenes: 1, names: [`Scene ${SCENE_VERSIONS + 3}`] });
    expect((await call("/versions/1")).status).toBe(404);
    expect((await call("/versions/5")).body.scenes).toEqual([{ id: "s", name: "Scene 5" }]);
    expect((await call("/versions/5/restore", "POST")).body).toMatchObject({ version: SCENE_VERSIONS + 4, restored: 5 });
    expect((await call()).body).toMatchObject({ version: SCENE_VERSIONS + 4, scenes: [{ id: "s", name: "Scene 5" }] });
  });

  it("tells about backups in the settings, and in the open health answer only whether one is late", async () => {
    const app = await createApp(readConfig({ DATA_DIR: join(root, "a") }), { generator: new FakeGenerator(), log: () => undefined });
    opened.push(app);
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    app.db.putSetting("x", 1);
    await app.backup.flush();
    const s = ((await (await fetch(`${url}/api/settings`)).json()) as any).server;
    expect(s.backup).toMatchObject({ late: false, last_at: expect.any(String) });
    const h = (await (await fetch(`${url}/api/health`)).json()) as any;
    expect(h).toMatchObject({ ok: true, backup_late: false, generation_paused: false });
    expect(JSON.stringify(h)).not.toContain(s.backup.installation);
  });
});

describe("whose backup it is, and what waits for one", () => {
  it("still knows its own backup after an adventure was deleted", async () => {
    const { db, backup } = machine("a");
    db.putAdventure({ id: "adv", name: "Mill", created_at: "2026-01-01", updated_at: "2026-01-01" } as never);
    add(db, "one");
    await backup.flush();
    store.objects.delete(OWNER); // as an older version left it
    db.deleteAdventure("adv");
    add(db, "two");
    await backup.flush();
    expect(assetsIn(store.objects.get(LATEST))).toEqual(["one", "two"]);
  });

  it("notes a change for the next start also when the change before it was taken back", () => {
    const { db } = machine("a");
    expect(() => db.tx(() => { add(db, "one"); throw new Error("no"); })).toThrow("no");
    add(db, "two");
    expect(db.setting("backup:dirty")).toBe(true);
  });
});
