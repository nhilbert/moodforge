// Server tests against a fake generator: no network, no credits.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createApp, type App } from "../src/app";
import { readConfig } from "../src/config";
import { GenerationError, type AudioGenerator, type GenerateResult, type MusicParams, type SfxParams } from "../src/elevenlabs";
import { hasFfmpeg } from "../src/audio";

/** 16-bit stereo WAV with a sine tone; frequency makes each file unique. */
function wav(seconds: number, freq: number, amp = 0.25): Buffer {
  const rate = 22050, n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 4);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 4, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * amp * 32767);
    b.writeInt16LE(v, 44 + i * 4); b.writeInt16LE(v, 46 + i * 4);
  }
  return b;
}

class FakeGenerator implements AudioGenerator {
  readonly provider = "fake";
  readonly musicModel = "fake_music";
  readonly sfxModel = "fake_sfx";
  calls: { kind: "music" | "sfx"; params: MusicParams | SfxParams }[] = [];
  active = { music: 0, sfx: 0 };
  peak = { music: 0, sfx: 0 };
  failures: GenerationError[] = [];
  private n = 0;
  constructor(private readonly delayMs = 30) {}

  private async make(kind: "music" | "sfx", params: MusicParams | SfxParams, signal?: AbortSignal): Promise<GenerateResult> {
    this.calls.push({ kind, params });
    this.active[kind]++;
    this.peak[kind] = Math.max(this.peak[kind], this.active[kind]);
    try {
      await new Promise((r, rej) => {
        const t = setTimeout(r, this.delayMs);
        signal?.addEventListener("abort", () => (clearTimeout(t), rej(new GenerationError("aborted", true))));
      });
      const f = this.failures.shift();
      if (f) throw f;
      const seconds = kind === "music" ? (params as MusicParams).length_ms / 1000 / 20 : (params as SfxParams).duration_s ?? 1;
      return { audio: wav(Math.min(seconds, 3), 200 + 10 * this.n++), format: "wav", credits: kind === "sfx" ? 28 : undefined };
    } finally {
      this.active[kind]--;
    }
  }
  music(p: MusicParams, s?: AbortSignal) { return this.make("music", p, s); }
  sfx(p: SfxParams, s?: AbortSignal) { return this.make("sfx", p, s); }
}

let dir: string;
let app: App;
let fake: FakeGenerator;
let base: string;

async function start(env: Record<string, string> = {}) {
  const cfg = readConfig({ DATA_DIR: dir, ...env });
  app = createApp(cfg, { generator: fake, generation: { backoffMs: () => 10, log: () => undefined } });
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

  it("retries rate limits and records failures that cannot be retried", async () => {
    fake.failures.push(new GenerationError("ElevenLabs 429: busy", true, 429));
    const ok = await api("/api/requests", { method: "POST", json: { kind: "fx", description: "bell toll", policy: "generate" } });
    await app.gen.whenIdle();
    const r1 = (await api(`/api/requests/${ok.body.requests[0].id}`)).body.request;
    expect(r1.status).toBe("ready");
    expect(r1.jobs[0].attempts).toBe(2);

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

describe("budget and auth", () => {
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
  it("puts interrupted jobs back in the queue", async () => {
    const slow = new FakeGenerator(10_000);
    await app.close();
    fake = slow;
    await start();
    await api("/api/requests", { method: "POST", json: { kind: "fx", description: "creaking beam" } });
    await new Promise((r) => setTimeout(r, 50));
    expect(app.db.jobs("running")).toHaveLength(1);
    await app.close();
    expect(slow.calls).toHaveLength(1);
    fake = new FakeGenerator();
    await start();
    await app.gen.whenIdle();
    expect(app.db.jobs("done")).toHaveLength(1);
    expect(app.db.jobs("done")[0].attempts).toBe(1);
  });
});
