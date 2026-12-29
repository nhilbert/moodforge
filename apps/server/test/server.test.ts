// Server tests against a fake generator: no network, no credits.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createApp, type App } from "../src/app";
import { readConfig } from "../src/config";
import { GenerationError, type MusicParams } from "../src/elevenlabs";
import { FakeGenerator, wav } from "./helpers";
import { hasFfmpeg } from "../src/audio";

let dir: string;
let app: App;
let fake: FakeGenerator;
let base: string;

async function start(env: Record<string, string> = {}) {
  const cfg = readConfig({ DATA_DIR: dir, ...env });
  app = await createApp(cfg, { generator: fake, generation: { backoffMs: () => 10 }, log: () => undefined, backupDelayMs: 10 });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

const api = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
  const res = await fetch(base + path, {
    ...init,
    headers: { ...(init.json !== undefined ? { "content-type": "application/json" } : {}), ...(init.headers as Record<string, string>) },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  const ct = res.headers.get("content-type") ?? "";
  return { status: res.status, body: ct.includes("json") ? await res.json() : await res.arrayBuffer() } as { status: number; body: any };
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "moodforge-test-"));
  fake = new FakeGenerator();
  await start();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("library", () => {
  it("files sounds an earlier guess put under doors for a material alone into their own category, once on start", async () => {
    const up = await api("/api/assets?kind=fx&filename=coins.wav&description=A%20handful%20of%20coins%20dropped%20on%20a%20wooden%20table", { method: "POST", body: wav(0.5, 300) });
    const door = await api("/api/assets?kind=fx&filename=door.wav&description=Heavy%20wooden%20door%20slams&category=door-wood", { method: "POST", body: wav(0.5, 310) });
    app.db.putAsset({ ...app.db.asset(up.body.asset.id)!, category: "door-wood" }); // as the old guess filed it
    app.db.putSetting("migration:door-categories", undefined); // a library from before the correction existed
    await app.close();
    await start();
    expect(app.db.asset(up.body.asset.id)!.category).toBe("coins");
    expect(app.db.asset(door.body.asset.id)!.category).toBe("door-wood"); // a real door stays

    // Only once per library. After that a door category was chosen by someone, also for a sound
    // whose description names no door: it stays through every restart and its line still finds it.
    const hinges = await api("/api/assets?kind=fx&filename=hinges.wav&description=Old%20rusty%20hinges%20creaking%20slowly&category=door-wood", { method: "POST", body: wav(0.5, 320) });
    const slab = await api("/api/assets?kind=fx&filename=slab.wav&description=A%20stone%20slab%20grinding%20aside&category=door-stone", { method: "POST", body: wav(0.5, 330) });
    const plain = await api("/api/assets?kind=fx&filename=rain.wav&description=Steady%20rain%20on%20a%20roof", { method: "POST", body: wav(0.5, 340) });
    app.db.putAsset({ ...app.db.asset(plain.body.asset.id)!, category: undefined }); // a sound without a category still gets one
    await app.close();
    await start();
    expect(app.db.asset(hinges.body.asset.id)!.category).toBe("door-wood");
    expect(app.db.asset(slab.body.asset.id)!.category).toBe("door-stone");
    expect(app.db.asset(plain.body.asset.id)!.category).toBeTruthy();
    const found = await api("/api/match", { method: "POST", json: { kind: "fx", description: "Old rusty hinges creaking slowly", category: "door-wood" } });
    expect(found.body.specs[0].plan.reuse).toEqual([hinges.body.asset.id]);
  });

  it("imports a file, measures it, serves it by signed URL and collapses duplicates", async () => {
    const file = wav(1, 440);
    const up = await api("/api/assets?kind=fx&filename=knock.wav&tags=element:door", { method: "POST", body: file });
    expect(up.status).toBe(201);
    const a = up.body.asset;
    expect(a).toMatchObject({ kind: "fx", title: "knock", source: "imported", tags: ["element:door"], object_key: expect.stringMatching(/^audio\/[0-9a-f]{64}\.wav$/) });
    if (await hasFfmpeg()) {
      expect(a.duration_ms).toBeCloseTo(1000, -1);
      expect(a.loudness_lufs).toBeLessThan(-10);
    }
    const again = await api("/api/assets?kind=fx&filename=other.wav", { method: "POST", body: file });
    expect(again.body).toMatchObject({ duplicate: true, asset: { id: a.id } });

    const { body: u } = await api(`/api/assets/${a.id}/url`);
    const got = await fetch(base + u.url);
    expect(Buffer.from(await got.arrayBuffer()).equals(file)).toBe(true);
    const bad = await fetch(base + u.url.replace(/sig=.{4}/, "sig=AAAA"));
    expect(bad.status).toBe(403);
  });

  it("offers an uploaded background for background requests only when it is marked as a loop", async () => {
    const q = "kind=ambience_bed&description=crickets%20chirping%20at%20night&category=animal-insect";
    const plain = (await api(`/api/assets?${q}&filename=a.wav`, { method: "POST", body: wav(0.5, 500) })).body.asset;
    const loop = (await api(`/api/assets?${q}&filename=b.wav&loop=true`, { method: "POST", body: wav(0.5, 510) })).body.asset;
    expect([plain.loop, loop.loop]).toEqual([undefined, true]);
    const offered = async () => (await api("/api/match", { method: "POST", json: { kind: "ambience_bed", description: "crickets chirping at night", category: "animal-insect" } }))
      .body.specs[0].plan.matches.map((m: any) => m.asset.id);
    expect(await offered()).toEqual([loop.id]);
    await api(`/api/assets/${plain.id}`, { method: "PATCH", json: { loop: true } });
    expect((await offered()).sort()).toEqual([loop.id, plain.id].sort());
  });

  it("lets only one of two saves built on the same version through, even while both bodies are arriving", async () => {
    const { request } = await import("node:http");
    const port = Number(new URL(base).port);
    // Both requests send their headers and the first bytes, then the rest of the body later.
    const put = (name: string, restAfterMs: number) => new Promise<number>((done, fail) => {
      const body = JSON.stringify({ base: 0, scenes: [{ id: name }] });
      const r = request({ host: "127.0.0.1", port, path: "/api/scenes/race", method: "PUT", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
        (res) => { res.resume(); res.on("end", () => done(res.statusCode ?? 0)); });
      r.on("error", fail);
      r.write(body.slice(0, 5));
      setTimeout(() => r.end(body.slice(5)), restAfterMs);
    });
    const statuses = await Promise.all([put("laptop", 100), put("phone", 200)]);
    expect(statuses.sort()).toEqual([200, 409]);
    expect((await api("/api/scenes/race")).body).toMatchObject({ version: 1, scenes: [{ id: "laptop" }] });
  });

  it("keeps one scenes document per adventure and refuses a save built on an old version", async () => {
    const a = (await api("/api/assets?kind=fx&filename=knock.wav", { method: "POST", body: wav(0.3, 610) })).body.asset;
    const put = (base: number, scenes: unknown[]) => api("/api/scenes/adv-1", { method: "PUT", json: { base, scenes } });
    expect((await api("/api/scenes/adv-1")).body).toMatchObject({ version: 0, scenes: null, assets: [] });

    const first = [{ id: "camp", pads: [{ key: 1, label: "Knock", asset_id: a.sha256 }, { key: 2, label: "Gone", asset_id: "f".repeat(64) }] }];
    expect((await put(0, first)).body).toMatchObject({ version: 1 });
    const got = (await api("/api/scenes/adv-1")).body;
    expect(got).toMatchObject({ version: 1, scenes: first });
    // The files it refers to come along, so a browser can list them before it has them; unknown hashes do not.
    expect(got.assets.map((x: any) => x.id)).toEqual([a.id]);

    // Another device saved meanwhile: the old version is refused with the current document.
    const late = await put(0, [{ id: "pass" }]);
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: "conflict", version: 1, scenes: first });
    expect((await put(1, [...first, { id: "pass" }])).body.version).toBe(2);
    expect((await api("/api/scenes/other")).body.scenes).toBeNull(); // each adventure has its own
    expect((await api("/api/scenes/adv-1", { method: "PUT", json: { scenes: [] } })).status).toBe(400);

    // The file can be fetched by its content alone.
    const u = (await api(`/api/assets/sha256/${a.sha256}/url`)).body;
    expect((await fetch(base + u.url)).status).toBe(200);
    expect((await api(`/api/assets/sha256/${"0".repeat(64)}/url`)).status).toBe(404);
  });

  it("corrects mood and vocals of a file found by its content hash", async () => {
    const up = await api("/api/assets?kind=music&filename=m.wav&moods=Calm", { method: "POST", body: wav(0.5, 330) });
    const a = up.body.asset;
    const r = await api(`/api/assets/sha256/${a.sha256}`, { method: "PATCH", json: { moods: ["Mystery", "Sleepy"], vocals: "wordless" } });
    expect(r.status).toBe(200);
    expect(r.body.asset).toMatchObject({ id: a.id, moods: ["Mystery"], vocals: "wordless" });
    expect((await api(`/api/assets/${a.id}`)).body.asset.moods).toEqual(["Mystery"]);
    expect((await api(`/api/assets/sha256/${"0".repeat(64)}`, { method: "PATCH", json: { vocals: "none" } })).status).toBe(404);
  });

  it("files an uploaded track under another kind and category", async () => {
    const a = (await api("/api/assets?kind=music&filename=Heavy%20wooden%20door%20slams.wav", { method: "POST", body: wav(0.5, 340) })).body.asset;
    const r = await api(`/api/assets/sha256/${a.sha256}`, { method: "PATCH", json: { kind: "fx" } });
    expect(r.body.asset).toMatchObject({ id: a.id, kind: "fx" });
    expect(r.body.asset.category).toBeTruthy(); // guessed, so matching finds it
    expect((await api("/api/assets?kind=fx")).body.assets.map((x: any) => x.id)).toContain(a.id);
    expect((await api("/api/assets?kind=music")).body.assets.map((x: any) => x.id)).not.toContain(a.id);
    expect((await api(`/api/assets/sha256/${a.sha256}`, { method: "PATCH", json: { category: "coins" } })).body.asset.category).toBe("coins");
    expect((await api(`/api/assets/sha256/${a.sha256}`, { method: "PATCH", json: { kind: "song" } })).status).toBe(400);
  });

  it("answers whether the library has a file, asked by content hash before an upload", async () => {
    const a = (await api("/api/assets?kind=music&filename=theme.wav", { method: "POST", body: wav(0.5, 550) })).body.asset;
    await api("/api/assets?kind=fx&filename=other.wav", { method: "POST", body: wav(0.5, 660) });
    const known = await api(`/api/assets?sha256=${a.sha256}`);
    expect(known.status).toBe(200);
    expect(known.body.assets).toHaveLength(1);
    expect(known.body.assets[0]).toMatchObject({ id: a.id, title: "theme", status: "active" });
    // Not in the library: an empty list, not an error (the browser asks this for every new file).
    expect((await api(`/api/assets?sha256=${"0".repeat(64)}`)).body).toEqual({ assets: [] });
    expect((await api("/api/assets?sha256=")).body).toEqual({ assets: [] });
    // A file marked deleted is still listed, with its status: the browser decides what that means.
    await api(`/api/assets/sha256/${a.sha256}`, { method: "PATCH", json: { status: "archived" } });
    expect((await api(`/api/assets?sha256=${a.sha256}`)).body.assets[0].status).toBe("archived");
  });
});

describe("requests", () => {
  it("generates when nothing matches, then reuses the result for the same need", async () => {
    const first = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "large dog barking twice", duration_s: 2.5 } });
    expect(first.status).toBe(202);
    const r = first.body.requests[0];
    expect(r.status).toBe("queued");
    await app.gen.whenIdle();
    const done = (await api(`/api/requests/${r.id}`)).body.request;
    expect(done.status).toBe("ready");
    expect(done.assets).toHaveLength(1);
    expect(done.assets[0]).toMatchObject({ source: "generated", kind: "fx", provenance: { credits: 28, credits_source: "provider" } });
    expect(done.jobs[0]).toMatchObject({ status: "done", credits: 28 });

    const second = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "a large dog barks", duration_s: 2 } });
    expect(second.body.requests[0]).toMatchObject({ status: "matched", asset_ids: [done.assets[0].id], estimated_credits: 0 });
    expect(fake.calls).toHaveLength(1);

    const usage = (await api("/api/usage")).body;
    expect(usage).toMatchObject({ spent: 28, reserved: 0, jobs: 1 });
  });

  it("names generated music after the line it was made for, and numbers a further take past the ones there are", async () => {
    const ask = async (json: object) => {
      const res = await api("/api/requests", { method: "POST", json });
      await app.gen.whenIdle();
      const all = (await api(`/api/groups/${res.body.group_id}`)).body.requests.flatMap((r: any) => r.assets.map((a: any) => a.title));
      return all.sort();
    };
    expect(await ask({ kind: "music", description: "Light folk tune, fiddle and lute, unhurried.", name: "Dusty mill", takes: 2, policy: "generate" }))
      .toEqual(["Dusty mill", "Dusty mill #2"]);
    // One more take, asked for alone (as "More takes" does): not a second "Dusty mill".
    expect(await ask({ kind: "music", description: "Light folk tune, fiddle and lute, unhurried.", name: "Dusty mill", takes: 1, policy: "generate" }))
      .toEqual(["Dusty mill #3"]);
    expect(await ask({ kind: "music", state: "fight", description: "Fight in a collapsing mine", name: "Skirmish", takes: 1, policy: "generate" }))
      .toEqual(["Skirmish (fight opener)", "Skirmish (fight)"].sort());
    // Without a name the description stands in, as before.
    expect(await ask({ kind: "music", description: "Quiet harp at dusk", takes: 1, policy: "generate" })).toEqual(["Quiet harp at dusk"]);
  });

  it("splits fight music into opener and bed takes and keeps music to two at a time", async () => {
    const res = await api("/api/requests", { method: "POST", json: { kind: "music", state: "fight", description: "Fight in a collapsing mine" } });
    const [op, bed] = res.body.requests;
    expect(op.spec).toMatchObject({ role: "opener", takes: 1 });
    expect(bed.spec).toMatchObject({ role: "bed", takes: 3 });
    await app.gen.whenIdle();
    expect(fake.calls.filter((c) => c.kind === "music")).toHaveLength(4);
    expect(fake.peak.music).toBe(2);
    const group = (await api(`/api/groups/${res.body.group_id}`)).body.requests;
    expect(group.map((g: any) => g.status)).toEqual(["ready", "ready"]);
    const beds = group[1].assets;
    expect(beds).toHaveLength(3);
    expect(new Set(beds.map((a: any) => a.family_id)).size).toBe(1);
    expect(beds[0].family_id).toBe(group[0].assets[0].family_id);
    expect(beds.every((a: any) => a.role === "bed" && a.tags.includes("state:fight") && a.vocals === "none")).toBe(true);
    const prompts = fake.calls.map((c) => (c.params as MusicParams).prompt);
    expect(new Set(prompts).size).toBe(4);
    expect((fake.calls[0].params as MusicParams).force_instrumental).toBe(true);
    // Music has no provider cost: the estimate is recorded and flagged.
    expect(group[0].jobs[0]).toMatchObject({ credits_source: "estimate" });
  });

  it("asks for sounds at the length written in the text, following the description closely", async () => {
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "rusty well chain going down, deep, 6 s", policy: "generate" } });
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "door knock", policy: "generate", duration_s: 2.5 } });
    await app.gen.whenIdle();
    const sfx = fake.calls.filter((c) => c.kind === "sfx").map((c) => c.params as { duration_s?: number; prompt_influence?: number });
    expect(sfx.map((x) => x.duration_s)).toEqual([6, 2.5]);
    expect(sfx.every((x) => x.prompt_influence === 0.6)).toBe(true);
  });

  it("retries rate limits and records failures that cannot be retried", async () => {
    fake.failures.push(new GenerationError("ElevenLabs 429: busy", true, 429));
    const ok = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "bell toll", policy: "generate" } });
    await app.gen.whenIdle();
    const r1 = (await api(`/api/requests/${ok.body.requests[0].id}`)).body.request;
    expect(r1.status).toBe("ready");
    expect(fake.calls).toHaveLength(2);
    expect(r1.jobs[0].attempts).toBe(1); // being told to wait is not a try of its own

    fake.failures.push(new GenerationError("ElevenLabs 400: bad prompt", false, 400));
    const bad = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "something odd", policy: "generate" } });
    await app.gen.whenIdle();
    const r2 = (await api(`/api/requests/${bad.body.requests[0].id}`)).body.request;
    expect(r2.status).toBe("failed");
    expect(r2.error).toMatch(/bad prompt/);
  });

  it("previews matches and cost without generating", async () => {
    const p = (await api("/api/match", { method: "POST", json: { kind: "ambience_bed", description: "rain on shutters" } })).body;
    expect(p.specs[0].plan).toMatchObject({ generate: 2, reuse: [] });
    expect(p.estimated_credits).toBe(2 * Math.ceil(30 * 11.2));
    expect(fake.calls).toHaveLength(0);
  });

  it("can add a take to an existing request", async () => {
    const res = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "door slam" } });
    await app.gen.whenIdle();
    const more = await api(`/api/requests/${res.body.requests[0].id}/takes`, { method: "POST" });
    expect(more.status).toBe(202);
    await app.gen.whenIdle();
    const r = (await api(`/api/requests/${res.body.requests[0].id}`)).body.request;
    expect(r.assets).toHaveLength(2);
    expect(fake.calls).toHaveLength(2);
  });

  it("rejects bad input", async () => {
    expect((await api("/api/requests", { method: "POST", json: { kind: "song", description: "x" } })).status).toBe(400);
    expect((await api("/api/requests", { method: "POST", json: { kind: "fx", description: "" } })).status).toBe(400);
  });
});

describe("reuse decisions (asset-reuse research)", () => {
  it("offers top matches, takes the GM's pick, logs it and remembers the wording", async () => {
    await api("/api/assets?kind=fx&filename=a.wav&description=hound%20baying%20in%20the%20distance", { method: "POST", body: wav(0.5, 300) });
    const hound = (await api("/api/assets")).body.assets[0];
    expect(hound.category).toBe("animal-dog");

    const pre = (await api("/api/match", { method: "POST", json: { kind: "fx", description: "dog barking" } })).body;
    expect(pre.specs[0].spec.category).toBe("animal-dog");
    expect(pre.specs[0].plan.matches.map((m: any) => m.asset.id)).toEqual([hound.id]);
    expect(pre.specs[0].plan).toMatchObject({ reuse: [], generate: 1 }); // weak match: not reused unasked

    const sub = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "dog barking", choices: { fx: { use: [hound.id] } } } });
    expect(sub.body.requests[0]).toMatchObject({ status: "matched", asset_ids: [hound.id] });
    expect(fake.calls).toHaveLength(0);
    const after = (await api(`/api/assets/${hound.id}`)).body.asset;
    expect(after.aliases).toEqual(["dog barking"]);
    const dec = (await api("/api/decisions")).body.decisions;
    expect(dec[0]).toMatchObject({ decision: "accept", asset_id: hound.id, request_text: "dog barking", category: "animal-dog" });

    // Next time the same wording is a near-certain match and reused without asking.
    const again = (await api("/api/match", { method: "POST", json: { kind: "fx", description: "dog barking" } })).body;
    expect(again.specs[0].plan).toMatchObject({ reuse: [hound.id], generate: 0 });
  });

  it("logs rejected matches when the GM generates instead", async () => {
    await api("/api/assets?kind=fx&filename=a.wav&description=hound%20baying", { method: "POST", body: wav(0.5, 300) });
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "dog barking", choices: { fx: { use: [] } } } });
    await app.gen.whenIdle();
    const dec = (await api("/api/decisions")).body.decisions.map((x: any) => x.decision).sort();
    expect(dec).toEqual(["generate", "reject"]);
    const gen = (await api("/api/assets?kind=fx")).body.assets.find((a: any) => a.source === "generated");
    expect(gen.category).toBe("animal-dog");
  });

  it("keeps sounds of other categories out", async () => {
    await api("/api/assets?kind=fx&filename=a.wav&description=sword%20clash", { method: "POST", body: wav(0.5, 300) });
    const pre = (await api("/api/match", { method: "POST", json: { kind: "fx", description: "sword unsheathed" } })).body;
    expect(pre.specs[0].plan.matches).toEqual([]);
    expect((await api("/api/match", { method: "POST", json: { kind: "fx", description: "x", category: "nope" } })).status).toBe(400);
    const voc = (await api("/api/vocabulary")).body;
    expect(voc.categories.length).toBeGreaterThan(40);
    expect(voc.moods).toContain("Mystery");
  });

  it("counts plays per session and uses them for music wear-out", async () => {
    await api("/api/assets?kind=music&filename=m.wav&description=mine%20exploration&moods=Mystery", { method: "POST", body: wav(0.5, 300) });
    const m = (await api("/api/assets")).body.assets[0];
    const plays = Array.from({ length: 6 }, (_, i) => ({ sha256: m.sha256, session_id: `s${i}`, at: new Date().toISOString() }));
    expect((await api("/api/plays", { method: "POST", json: { plays: [...plays, plays[0], { sha256: "x", session_id: "s" }] } })).body).toEqual({ added: 6, unknown: 1 });
    const pre = (await api("/api/match", {
      method: "POST", json: { kind: "music", description: "mine exploration", mood: "Mystery", takes: 1, choices: { music: { use: [m.id] } } },
    })).body;
    expect(pre.specs[0].plan).toMatchObject({ reuse: [m.id], worn: [m.id], generate: 1 });
  });

  it("gives older library sounds a category on start", async () => {
    // Simulate an asset stored before categories existed.
    await api("/api/assets?kind=fx&filename=d.wav&description=wooden%20door%20slams", { method: "POST", body: wav(0.5, 300) });
    const a = (await api("/api/assets")).body.assets[0];
    app.db.putAsset({ ...a, category: undefined });
    await app.close();
    await start();
    expect((await api(`/api/assets/${a.id}`)).body.asset.category).toBe("door-wood");
  });
});

describe("budget and auth", () => {
  it("stops generating when sounds cost more than estimated: the cap is checked before each call", async () => {
    await app.close();
    await start({ BUDGET_CREDITS_MONTH: "100" });
    // Eight 1 s sounds are estimated at 12 credits each (96, accepted); the fake charges 28 each.
    // None is done before all are ordered, or the cap would refuse the last ones at the door.
    let answer = () => {};
    fake.hold = new Promise((r) => { answer = r; });
    for (let i = 0; i < 8; i++)
      expect((await api("/api/requests", { method: "POST", json: { kind: "fx", description: `knock number ${i}`, duration_s: 1, policy: "generate" } })).status).toBe(202);
    answer();
    await app.gen.whenIdle();
    const u = (await api("/api/usage")).body;
    expect(fake.calls.length).toBeLessThan(8);
    expect(u.spent).toBeLessThanOrEqual(100 + 2 * 28); // at most what was already running when the cap was reached
    expect(app.db.jobs("failed").some((j) => /budget is used up/.test(j.error ?? ""))).toBe(true);
  });

  it("holds back queued jobs when the cap is lowered", async () => {
    const r = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "glass breaking", duration_s: 1, takes: 6, policy: "generate" } });
    expect(r.status).toBe(202);
    await api("/api/settings", { method: "PATCH", json: { budget_credits_month: 1 } });
    await app.gen.whenIdle();
    expect(fake.calls.length).toBe(2); // the two already running
    expect(app.db.jobs("failed").filter((j) => /budget is used up/.test(j.error ?? ""))).toHaveLength(4);
  });

  it("does not leave a wait for the queue hanging when the budget ends the last waiting job", async () => {
    fake.failures.push(new GenerationError("busy", true, 429));
    const sfx = fake.sfx.bind(fake);
    fake.sfx = async (p, signal) => { // while the take is being made
      await api("/api/settings", { method: "PATCH", json: { budget_credits_month: 1 } });
      return sfx(p, signal);
    };
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "a creaking gate", duration_s: 1, policy: "generate" } });
    // The take fails once and waits for its second try. The next pass of the queue holds it back
    // for the budget without running anything: that pass has to tell those who wait.
    const idle = await Promise.race([app.gen.whenIdle().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4000))]);
    expect(idle).toBe(true);
    expect(app.db.jobs("failed").some((j) => /budget is used up/.test(j.error ?? ""))).toBe(true);
    expect(fake.calls).toHaveLength(1);
  });

  it("books a generation that was delivered but could not be stored, keeps it, and does not generate it again", async () => {
    const ingest = app.lib.ingest;
    (app.lib as { ingest: unknown }).ingest = async () => { throw new Error("disk full"); };
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "a single bell", duration_s: 1, policy: "generate" } });
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(1);
    const [job] = app.db.jobs("storing");
    expect(job).toMatchObject({ credits: 28, error: expect.stringMatching(/not stored yet: disk full/) });
    expect((await api("/api/usage")).body.spent).toBe(28);
    // The next start stores what is left.
    await app.close();
    app.lib.ingest = ingest;
    await start();
    await expect.poll(() => app.db.job(job.id)?.status).toBe("done");
    expect(fake.calls).toHaveLength(1);
    expect((await api("/api/assets")).body.assets).toHaveLength(1);
    expect((await api("/api/usage")).body.spent).toBe(28);
  });

  it("refuses a request over the monthly cap", async () => {
    await app.close();
    await start({ BUDGET_CREDITS_MONTH: "100" });
    const res = await api("/api/requests", { method: "POST", json: { kind: "ambience_bed", description: "wind in pines" } });
    expect(res.status).toBe(402);
    expect(res.body.error).toMatch(/budget/);
    expect(fake.calls).toHaveLength(0);
  });

  it("requires the token when one is set", async () => {
    await app.close();
    await start({ MOODFORGE_TOKEN: "s3cret-token" });
    expect((await api("/api/assets")).status).toBe(401);
    expect((await api("/api/assets", { headers: { authorization: "Bearer s3cret-token" } })).status).toBe(200);
    expect((await api("/api/health")).status).toBe(200);
  });

  it("refuses to listen beyond loopback without a token", () => {
    expect(() => readConfig({ HOST: "0.0.0.0" })).toThrow(/MOODFORGE_TOKEN/);
  });
});

describe("restart", () => {
  it("does not make an interrupted take again on its own, books it, and keeps what waited in the queue", async () => {
    const slow = new FakeGenerator(10_000);
    await app.close();
    fake = slow;
    await start();
    // Two takes run at once (sound lane), the third waits.
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "creaking beam", takes: 3, policy: "generate" } });
    await new Promise((r) => setTimeout(r, 50));
    expect(app.db.jobs("running")).toHaveLength(2);
    await app.close();
    expect(slow.calls).toHaveLength(2);
    fake = new FakeGenerator();
    await start();
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(1); // only the take that never reached the provider
    const failed = app.db.jobs("failed");
    expect(failed).toHaveLength(2);
    expect(failed.every((j) => /Interrupted by a server restart/.test(j.error ?? "") && j.credits === j.estimated_credits)).toBe(true);
    expect((await api("/api/usage")).body.spent).toBe(failed.reduce((n, j) => n + (j.credits ?? 0), 0) + 28);
  });

  it("books a job that was running when the process died, at the next start", async () => {
    await app.close();
    fake = new FakeGenerator(10_000);
    await start();
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "creaking beam" } });
    await new Promise((r) => setTimeout(r, 50));
    // A crash: nothing is cleaned up, the job stays "running" in the database.
    const [job] = app.db.jobs("running");
    await app.close();
    const { Db } = await import("../src/db");
    const db = new Db(join(dir, "moodforge.sqlite"));
    db.putJob({ ...job, status: "running" });
    db.close();
    fake = new FakeGenerator();
    await start();
    await app.gen.whenIdle();
    expect(fake.calls).toHaveLength(0);
    expect(app.db.jobs("failed")[0]).toMatchObject({ id: job.id, credits: job.estimated_credits, error: expect.stringMatching(/not made again/) });
  });

  it("lets only one server use a data folder", async () => {
    await expect(createApp(readConfig({ DATA_DIR: dir }), { generator: fake, log: () => undefined })).rejects.toThrow(/already using/);
  });
});

describe("settings page", () => {
  it("treats the environment budget as a ceiling the app can only lower; the lower cap survives a restart", async () => {
    await app.close();
    await start({ BUDGET_CREDITS_MONTH: "100" });
    let s = await api("/api/settings");
    expect(s.body.budget).toEqual({ credits_month: 100, source: "env", env_credits_month: 100 });
    expect(s.body.server.elevenlabs.key).toBe(false);
    expect(JSON.stringify(s.body)).not.toMatch(/apiKey|api_key"/);
    // Neither "no cap" nor more than the environment allows.
    for (const v of [0, 101, -5, 12.5, "50"]) expect((await api("/api/settings", { method: "PATCH", json: { budget_credits_month: v } })).status).toBe(400);
    s = await api("/api/settings", { method: "PATCH", json: { budget_credits_month: 40 } });
    expect(s.body.budget).toMatchObject({ credits_month: 40, source: "app" });
    await app.close();
    await start({ BUDGET_CREDITS_MONTH: "100" });
    expect((await api("/api/settings")).body.budget.credits_month).toBe(40);
    // A request the lower cap refuses.
    expect((await api("/api/requests", { method: "POST", json: { kind: "ambience_bed", description: "wind in pines" } })).status).toBe(402);
    s = await api("/api/settings", { method: "PATCH", json: { budget_credits_month: null } });
    expect(s.body.budget.credits_month).toBe(100);
    // Without a budget in the environment the app sets any cap, 0 = none.
    await app.close();
    await start();
    expect((await api("/api/settings", { method: "PATCH", json: { budget_credits_month: 0 } })).body.budget.credits_month).toBe(0);
  });

  it("changes nothing when part of a settings change is refused", async () => {
    const before = (await api("/api/settings")).body.music_lengths.normal_s;
    const r = await api("/api/settings", { method: "PATCH", json: { music_lengths: { normal_s: 99 }, budget_credits_month: -1 } });
    expect(r.status).toBe(400);
    expect((await api("/api/settings")).body.music_lengths.normal_s).toBe(before);
  });

  it("generates music at the lengths set per state", async () => {
    let s = await api("/api/settings");
    expect(s.body.music_lengths).toEqual({ normal_s: 240, fight_s: 240, success_s: 30, min_s: 10, max_s: 300 });
    s = await api("/api/settings", { method: "PATCH", json: { music_lengths: { normal_s: 180, fight_s: 120 } } });
    expect(s.body.music_lengths).toMatchObject({ normal_s: 180, fight_s: 120, success_s: 30 });
    expect((await api("/api/settings", { method: "PATCH", json: { music_lengths: { normal_s: 600 } } })).status).toBe(400);
    const res = await api("/api/requests", { method: "POST", json: { kind: "music", state: "fight", description: "Fight in a mine" } });
    const [op, bed] = res.body.requests;
    expect([op.spec.duration_s, bed.spec.duration_s]).toEqual([15, 120]);
    await app.gen.whenIdle();
    const lens = fake.calls.filter((c) => c.kind === "music").map((c) => (c.params as { length_ms: number }).length_ms);
    expect(lens.sort()).toEqual([120000, 120000, 120000, 15000]);
  });

  it("gives new adventures the default setting", async () => {
    await api("/api/settings", { method: "PATCH", json: { defaults: { vocals_default: "wordless", sound: "sparse, northern" } } });
    const text = "The party reaches the old mill by the river. ".repeat(10);
    const a = await api("/api/adventures?filename=a.txt", { method: "POST", body: text });
    expect(a.body.adventure.setting.vocals_default).toBe("wordless");
    expect(a.body.adventure.setting.sound).toBe("sparse, northern");
  });

  it("keeps scenes built by hand as a set of their own, made once however often it is asked for", async () => {
    const first = await api("/api/adventures/by-hand", { method: "POST", json: { id: "hand-set-0001", name: "Harbour night" } });
    expect(first.status).toBe(201);
    expect(first.body.adventure).toMatchObject({ id: "hand-set-0001", name: "Harbour night", plan: null, source: { kind: "hand" } });
    const again = await api("/api/adventures/by-hand", { method: "POST", json: { id: "hand-set-0001", name: "Other name" } });
    expect(again.status).toBe(200);
    expect(again.body.adventure.name).toBe("Harbour night");
    expect((await api("/api/adventures")).body.adventures).toEqual([expect.objectContaining({ id: "hand-set-0001", kind: "hand" })]);
    // Its scenes are kept like an adventure's, and its name comes with them.
    const put = await api("/api/scenes/hand-set-0001", { method: "PUT", json: { base: 0, scenes: [{ id: "s1" }] } });
    expect(put.status).toBe(200);
    expect((await api("/api/scenes/hand-set-0001")).body).toMatchObject({ version: 1, name: "Harbour night", scenes: [{ id: "s1" }] });
    // There is no text to plan, and a planned adventure's id is not taken over.
    expect((await api("/api/adventures/hand-set-0001/plan", { method: "POST", json: {} })).status).toBe(409);
    const text = "The party reaches the old mill by the river. ".repeat(10);
    const planned = await api("/api/adventures?filename=a.txt", { method: "POST", body: text });
    expect((await api("/api/adventures/by-hand", { method: "POST", json: { id: planned.body.adventure.id } })).status).toBe(409);
    expect((await api("/api/adventures/by-hand", { method: "POST", json: { id: "x" } })).status).toBe(400);
  });

  it("answers CORS preflights so the app can use a server on another address", async () => {
    await app.close();
    await start({ MOODFORGE_TOKEN: "t0ken" });
    const res = await fetch(base + "/api/settings", { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-headers": "authorization" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toMatch(/authorization/);
    const got = await fetch(base + "/api/settings", { headers: { origin: "https://app.example.com", authorization: "Bearer t0ken" } });
    expect([got.status, got.headers.get("access-control-allow-origin")]).toEqual([200, "*"]);
  });
});

describe("error answers", () => {
  it("carry a code the app can act on", async () => {
    await app.close();
    await start({ BUDGET_CREDITS_MONTH: "100", MOODFORGE_TOKEN: "t0ken" });
    expect((await api("/api/assets")).body).toMatchObject({ code: "auth", error: expect.stringMatching(/needs a token/) });
    expect((await api("/api/assets", { headers: { authorization: "Bearer nope" } })).body.error).toMatch(/refuses this token/);
    const b = await api("/api/requests", { method: "POST", headers: { authorization: "Bearer t0ken" }, json: { kind: "ambience_bed", description: "wind in pines" } });
    expect(b.body).toMatchObject({ code: "budget", left: 100 });
    expect(b.body.needed).toBeGreaterThan(100);
  });

  it("explains ElevenLabs refusals", async () => {
    const { xiMessage } = await import("../src/elevenlabs");
    expect(xiMessage(401, "invalid_api_key")).toMatch(/rejected the API key/);
    expect(xiMessage(400, "quota_exceeded: You have 3 credits")).toMatch(/credits are used up/);
    expect(xiMessage(422, "prompt violates terms")).toMatch(/Reword/);
    expect(xiMessage(503, "no detail")).toMatch(/not retried on its own/);
  });

  it("retries only ElevenLabs failures that cannot have been charged", async () => {
    const { ElevenLabs } = await import("../src/elevenlabs");
    const xi = (f: typeof fetch, timeoutMs = 5000) =>
      new ElevenLabs({ apiKey: "dummy", baseUrl: "http://xi.invalid", musicModel: "m", sfxModel: "s", outputFormat: "mp3_44100_128", timeoutMs, fetch: f });
    const failWith = async (f: typeof fetch, timeoutMs?: number) => {
      try { await xi(f, timeoutMs).sfx({ text: "knock", loop: false }); } catch (e) { return e as { retry: boolean; message: string }; }
      throw new Error("expected a failure");
    };
    const answer = (status: number, body = "") => (async () => new Response(body, { status })) as unknown as typeof fetch;
    const neverSent = (async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); }) as unknown as typeof fetch;
    const reset = (async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); }) as unknown as typeof fetch;
    const hangs = ((_u: unknown, init?: RequestInit) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("timeout", "TimeoutError"))))) as unknown as typeof fetch;
    expect((await failWith(answer(429))).retry).toBe(true); // rate limit: nothing made
    expect((await failWith(neverSent)).retry).toBe(true); // never reached ElevenLabs
    for (const e of [await failWith(answer(500)), await failWith(answer(503)), await failWith(reset), await failWith(hangs, 20), await failWith(answer(200))]) {
      expect(e.retry).toBe(false); // may have been made and charged
      expect(e.message).toMatch(/not retried on its own/);
    }
  });

  it("tells what a failed call means for the queue: charged perhaps, credits used up, how long to wait", async () => {
    const { ElevenLabs, retryAfter } = await import("../src/elevenlabs");
    const failWith = async (status: number, body = "", headers: Record<string, string> = {}) => {
      const f = (async () => new Response(body, { status, headers })) as unknown as typeof fetch;
      const xi = new ElevenLabs({ apiKey: "dummy", baseUrl: "http://xi.invalid", musicModel: "m", sfxModel: "s", outputFormat: "mp3_44100_128", timeoutMs: 5000, fetch: f });
      return xi.sfx({ text: "knock", loop: false }).then(() => { throw new Error("expected a failure"); }, (e) => e as GenerationError);
    };
    expect(await failWith(503)).toMatchObject({ maybeCharged: true, quota: false });
    expect(await failWith(200)).toMatchObject({ maybeCharged: true });
    expect(await failWith(429, "", { "retry-after": "7" })).toMatchObject({ retry: true, retryAfterMs: 7000, maybeCharged: false });
    // Used-up credits come as 401 too, and are no reason to doubt the key.
    const quota = await failWith(401, JSON.stringify({ detail: { status: "quota_exceeded", message: "You have 3 credits remaining" } }));
    expect(quota).toMatchObject({ quota: true, retry: false, maybeCharged: false });
    expect(quota.message).toMatch(/credits are used up/);
    expect(await failWith(401, JSON.stringify({ detail: { status: "invalid_api_key", message: "Invalid API key" } }))).toMatchObject({ quota: false });
    // The documented form names it in "code"; "status" is the older one.
    expect(await failWith(402, JSON.stringify({ detail: { type: "payment_required", code: "insufficient_credits", message: "Not enough" } }))).toMatchObject({ quota: true });
    expect(await failWith(400, JSON.stringify({ detail: { code: "insufficient_credits", message: "Not enough" } }))).toMatchObject({ quota: true });
    // Words alone say nothing about the account: these fail on their own, the rest of the queue goes on.
    const noRight = await failWith(403, JSON.stringify({ detail: { type: "authorization_error", code: "insufficient_permissions", message: "You do not have the required permissions" } }));
    expect(noRight).toMatchObject({ quota: false });
    expect(noRight.message).toMatch(/may not use this feature/);
    const refused = await failWith(400, JSON.stringify({ detail: { code: "invalid_parameters", message: "Cannot make: music for the end credits" } }));
    expect(refused).toMatchObject({ quota: false });
    expect(refused.message).toMatch(/Reword/);
    expect(retryAfter("Tue, 01 Dec 2026 10:00:30 GMT", Date.parse("2026-12-01T10:00:00Z"))).toBe(30_000);
    expect([retryAfter(null), retryAfter("soon"), retryAfter("0")]).toEqual([undefined, undefined, undefined]);
  });

  it("warns at the start about each monthly limit that is missing", async () => {
    const { budgetWarnings } = await import("../src/config");
    const cfg = (env: Record<string, string>) => readConfig({ DATA_DIR: dir, ELEVENLABS_API_KEY: "x", ANTHROPIC_API_KEY: "x", ...env });
    const none = cfg({ BUDGET_CREDITS_MONTH: "0", PLANNER_BUDGET_USD_MONTH: "0" });
    expect(budgetWarnings(none, none.budgetCreditsMonth)).toEqual([expect.stringMatching(/BUDGET_CREDITS_MONTH/), expect.stringMatching(/PLANNER_BUDGET_USD_MONTH/)]);
    expect(budgetWarnings(none, 5000)).toHaveLength(1); // a cap set in the app counts
    expect(budgetWarnings(cfg({ BUDGET_CREDITS_MONTH: "60000", PLANNER_BUDGET_USD_MONTH: "20" }), 60000)).toEqual([]);
    expect(budgetWarnings(readConfig({ DATA_DIR: dir }), 0)).toEqual([]); // nothing that costs money is set up
  });

  it("turns storage failures into a storage answer", async () => {
    const { storageError } = await import("../src/store/types");
    expect(storageError("s3", { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }).message).toMatch(/refused access/);
    expect(storageError("s3", { name: "TimeoutError", $metadata: {} }).message).toMatch(/cannot be reached/);
    expect(storageError("local", { code: "ENOSPC" }).message).toMatch(/disk is full/);
  });
});
