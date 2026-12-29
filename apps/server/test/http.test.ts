// The HTTP boundary: what is refused, how, and with which headers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createApp, type App } from "../src/app";
import { readConfig } from "../src/config";
import { PlannerError, type LlmPlanner } from "../src/planner/types";
import { WrongTokens } from "../src/http/guard";
import { tokenWarnings } from "../src/config";
import { FakeGenerator, wav } from "./helpers";

let dir: string;
let app: App;
let port: number;
let said: string[];

async function start(env: Record<string, string> = {}, planner?: LlmPlanner) {
  await app?.close();
  said = [];
  app = await createApp(readConfig({ DATA_DIR: dir, WEB_DIST: join(dir, "dist"), ...env }), { generator: new FakeGenerator(), log: (m) => said.push(m), backupDelayMs: 10, planner });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  port = (app.server.address() as AddressInfo).port;
}

interface Answer { status: number; headers: Record<string, string | string[] | undefined>; text: string; body: any }

/** A request as written, byte for byte: fetch would tidy the path and set Host and Origin itself. */
function raw(method: string, path: string, o: { headers?: Record<string, string>; body?: Buffer | string; chunks?: { size: number; count: number } } = {}): Promise<Answer> {
  return new Promise((res, rej) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers: o.headers }, (a) => {
      let text = "";
      a.on("data", (c) => (text += c));
      a.on("end", () => res({ status: a.statusCode!, headers: a.headers, text, body: (a.headers["content-type"] ?? "").includes("json") ? JSON.parse(text) : undefined }));
    });
    r.on("error", rej);
    if (!o.chunks) { r.end(o.body); return; }
    let left = o.chunks.count;
    const next = () => { while (left-- > 0) if (!r.write(Buffer.alloc(o.chunks!.size))) return void r.once("drain", next); r.end(); };
    next();
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "moodforge-http-"));
  mkdirSync(join(dir, "dist", "listen", "assets"), { recursive: true });
  mkdirSync(join(dir, "dist", "assets"), { recursive: true });
  writeFileSync(join(dir, "dist", "index.html"), "GM app");
  writeFileSync(join(dir, "dist", "sw.js"), "sw");
  writeFileSync(join(dir, "dist", "assets", "index-1.js"), "js");
  writeFileSync(join(dir, "dist", "listen", "index.html"), "players page");
  await start();
});
afterEach(async () => {
  await app.close();
  app = undefined as never;
  rmSync(dir, { recursive: true, force: true });
});

describe("bodies that are too large", () => {
  const MB = 1024 * 1024;
  it("are refused with an answer the client can read, from the announced length", async () => {
    const r = await raw("PUT", "/api/scenes/s1", { headers: { "content-length": String(3 * MB) }, chunks: { size: MB, count: 3 } });
    expect(r).toMatchObject({ status: 413, body: { code: "too_large", error: expect.stringMatching(/too large/) } });
    // A real one: 51 MB of adventure.
    expect(await raw("POST", "/api/adventures?filename=a.txt", { headers: { "content-length": String(51 * MB) }, chunks: { size: MB, count: 51 } })).toMatchObject({ status: 413, body: { code: "too_large" } });
  });
  it("and also when no length is announced", async () => {
    expect(await raw("PUT", "/api/scenes/s1", { chunks: { size: MB / 2, count: 8 } })).toMatchObject({ status: 413, body: { code: "too_large" } });
  });
});

describe("addresses", () => {
  it("that are broken are the caller's mistake and leave no trace in the log", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const p of ["/%", "/listen/%", "/files/%zz", "//", "/api/listen/%"]) expect((await raw("GET", p)).status, p).toBeLessThan(500);
    expect((await raw("GET", "/%")).status).toBe(400);
    expect((await raw("GET", "//")).status).toBe(400);
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
  it("of app files that are gone answer 404, other paths the app", async () => {
    expect(await raw("GET", "/assets/index-1.js")).toMatchObject({ status: 200, text: "js" });
    for (const p of ["/assets/index-0.js", "/listen/assets/x.js", "/assets/"]) expect((await raw("GET", p)).status, p).toBe(404);
    expect((await raw("GET", "/prep")).text).toBe("GM app");
    expect((await raw("GET", "/listen/abc")).text).toBe("players page");
  });
});

describe("uploads", () => {
  const up = (q: string, body: Buffer | string, type?: string) => raw("POST", `/api/assets?kind=fx&${q}`, { body, headers: type ? { "content-type": type } : {} });
  it("take audio formats only", async () => {
    for (const f of ["html", "m3u8", "a/b/c", "../../../x", "constructor"]) {
      expect(await up(`format=${encodeURIComponent(f)}`, "x"), f).toMatchObject({ status: 422, body: { code: "invalid_file" } });
    }
    expect(app.db.assets()).toHaveLength(0);
  });
  it("find the format in the name or the content type when it is not said", async () => {
    expect((await up("filename=a.WAV", wav(0.2, 300))).body.asset.format).toBe("wav");
    expect((await up("format=night%20at%20sea&filename=night", wav(0.2, 310), "audio/x-wav")).body.asset.format).toBe("wav");
    expect((await up("format=mpeg", wav(0.2, 320))).body.asset.format).toBe("mp3");
  });
});

describe("the planner's model", () => {
  it("failing is told apart from a conflict", async () => {
    const no = async () => { throw new PlannerError("Anthropic rate limit reached. Wait a minute and try again."); };
    await start({}, { provider: "fake", model: "fake", plan: no, musicPrompt: no, musicMoods: no } as unknown as LlmPlanner);
    const body = JSON.stringify({ place: "Old mill", state: "normal", description: "a mill" });
    expect(await raw("POST", "/api/music-prompt", { body })).toMatchObject({ status: 502, body: { code: "planner", error: expect.stringMatching(/rate limit/) } });
  });
});

const TOKEN = "correct-horse-battery-staple-9";
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe("a server without a token", () => {
  const post = (headers: Record<string, string>) => raw("POST", "/api/adventures/by-hand", { headers, body: JSON.stringify({ id: "hand-set-0001", name: "x" }) });
  it("answers the app on this computer: opened here, or by the dev server", async () => {
    for (const h of [{}, { host: `localhost:${port}`, origin: `http://localhost:${port}` }, { host: "127.0.0.1:8787", origin: "http://localhost:5173" }, { host: "[::1]:8787" }] as Record<string, string>[])
      expect((await post(h)).status, JSON.stringify(h)).toBeLessThan(300);
  });
  it("refuses pages from elsewhere, and names that are not this computer's", async () => {
    for (const h of [{ origin: "https://example.com" }, { origin: "null" }, { host: "example.com" }, { host: `localhost.example.com:${port}` }, { host: "example.com", origin: "http://example.com" }] as Record<string, string>[]) {
      expect(await post(h), JSON.stringify(h)).toMatchObject({ status: 403, body: { code: "auth", error: expect.stringMatching(/MOODFORGE_TOKEN/) } });
      expect((await raw("GET", "/api/settings", { headers: h })).status, JSON.stringify(h)).toBe(403);
    }
    expect(app.db.adventures()).toHaveLength(0);
  });
});

describe("a server with a token", () => {
  beforeEach(() => start({ MOODFORGE_TOKEN: TOKEN }));
  it("answers from anywhere: behind a proxy, over the network, for an app on another address", async () => {
    for (const h of [{ host: "music.example.com", origin: "https://music.example.com" }, { host: "192.168.1.20:8787" }, { origin: "http://other.example.com" }] as Record<string, string>[])
      expect(await raw("GET", "/api/settings", { headers: { ...h, ...bearer(TOKEN) } }), JSON.stringify(h)).toMatchObject({ status: 200, headers: { "access-control-allow-origin": "*" } });
    expect((await raw("GET", "/api/settings", { headers: bearer("wrong") })).status).toBe(401);
  });
  it("says in health whether the token is right", async () => {
    expect((await raw("GET", "/api/health")).body).toMatchObject({ auth: true, authorised: false });
    expect((await raw("GET", "/api/health", { headers: bearer("wrong") })).body.authorised).toBe(false);
    expect((await raw("GET", "/api/health", { headers: bearer(TOKEN) })).body.authorised).toBe(true);
  });
  it("notes wrong tokens, without the token and not one line each", async () => {
    for (let i = 0; i < 20; i++) await raw("GET", "/api/assets", { headers: bearer("guess-number-1") });
    await raw("GET", "/api/assets"); // none at all: an app that is not set up yet
    const lines = said.filter((l) => /wrong token/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/guess/);
  });
  it("counts the ones it did not list", () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const w = new WrongTokens((m) => lines.push(m));
    const req = { headers: { "x-forwarded-for": "10.0.0.9\nfake line" }, socket: { remoteAddress: "127.0.0.1" } } as never;
    for (let i = 0; i < 5; i++) w.seen(req);
    vi.advanceTimersByTime(60_000);
    expect(lines).toEqual([expect.stringMatching(/from 127\.0\.0\.1, for 10\.0\.0\.9[^\n]*\)$/), expect.stringMatching(/4 more/)]);
    w.seen(req);
    expect(lines).toHaveLength(3);
    vi.useRealTimers();
  });
  it("starts with a short one, and warns", () => {
    const cfg = readConfig({ DATA_DIR: dir, HOST: "0.0.0.0", MOODFORGE_TOKEN: "x" });
    expect(tokenWarnings(cfg)).toEqual([expect.stringMatching(/short/)]);
    expect(tokenWarnings({ token: TOKEN })).toEqual([]);
    expect(tokenWarnings({ token: "" })).toEqual([]);
  });
});

describe("headers", () => {
  it("are on every answer; the pages carry the policy for what they load", async () => {
    await start({ LIVEKIT_URL: "wss://live.example", LIVEKIT_KEYS: `k: ${"x".repeat(40)}` });
    for (const p of ["/", "/api/health", "/api/nope", "/assets/index-1.js", "/assets/gone.js"])
      expect((await raw("GET", p)).headers, p).toMatchObject({ "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
    for (const p of ["/", "/listen/abc", "/sw.js"]) {
      const h = (await raw("GET", p)).headers;
      expect(h["content-security-policy-report-only"], p).toMatch(/connect-src 'self' blob: data: wss:\/\/live\.example https:\/\/live\.example;/);
      expect(h["content-security-policy"], p).toBe("frame-ancestors 'none'");
    }
  });
});
