// Online play, the server's part: passes for the GM and players, the link's life, the players' page.
// LiveKit itself is not running: its API (closing a room) is a recording fake.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createApp, type App } from "../src/app";
import { readConfig } from "../src/config";
import { accessToken, isCode, newCode, parseKeys, playerName } from "../src/live";
import { FakeGenerator } from "./helpers";

const SECRET = "x".repeat(40);
const LIVE_ENV = { LIVEKIT_URL: "wss://live.example", LIVEKIT_KEYS: `mfkey: ${SECRET}`, LIVEKIT_API_URL: "http://livekit:7880" };
const TOKEN = "gm-token";
const GM = { authorization: `Bearer ${TOKEN}` };

let dir: string;
let app: App;
let base: string;
let closed: { url: string; room: string; auth: string }[];

async function start(env: Record<string, string> = LIVE_ENV) {
  const cfg = readConfig({ DATA_DIR: dir, MOODFORGE_TOKEN: TOKEN, WEB_DIST: join(dir, "dist"), ...env });
  const fetcher = (async (url: string, init: RequestInit) => {
    closed.push({ url, room: JSON.parse(String(init.body)).room, auth: String((init.headers as Record<string, string>).authorization) });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  app = await createApp(cfg, { generator: new FakeGenerator(), log: () => undefined, backupDelayMs: 10, fetcher });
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
  return { status: res.status, body: ct.includes("json") ? await res.json() : await res.text() } as { status: number; body: any };
};

/** Checks the signature and returns the claims. */
function claims(jwt: string) {
  const [h, p, s] = jwt.split(".");
  expect(createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")).toBe(s);
  expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
  return JSON.parse(Buffer.from(p, "base64url").toString());
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "moodforge-live-"));
  mkdirSync(join(dir, "dist", "listen", "assets"), { recursive: true });
  writeFileSync(join(dir, "dist", "index.html"), "GM app");
  writeFileSync(join(dir, "dist", "listen", "index.html"), "players page");
  writeFileSync(join(dir, "dist", "listen", "assets", "p.js"), "js");
  closed = [];
  await start();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("online play", () => {
  it("going online needs the GM's token; listening does not", async () => {
    expect((await api("/api/live")).status).toBe(401);
    expect((await api("/api/live", { method: "POST", json: {} })).status).toBe(401);
    const on = await api("/api/live", { method: "POST", json: {}, headers: GM });
    expect(on.status).toBe(200);
    const code = on.body.link.split("/").pop();
    expect((await api(`/api/listen/${code}`)).status).toBe(200);
  });

  it("gives the GM a pass that can only send, and players passes that can only listen", async () => {
    const on = (await api("/api/live", { method: "POST", json: {}, headers: GM })).body;
    expect(on).toMatchObject({ available: true, on: true, link: expect.stringMatching(/^\/listen\/[a-z2-9]{12}$/) });
    const code = on.link.split("/").pop();
    expect(on.pass.url).toBe("wss://live.example");
    const gm = claims(on.pass.token);
    expect(gm).toMatchObject({ iss: "mfkey", sub: "gm", video: { room: `moodforge-${code}`, roomJoin: true, canPublish: true, canSubscribe: false, canPublishData: false } });
    expect(gm.exp - gm.nbf).toBeGreaterThan(11 * 3600);

    const a = (await api(`/api/listen/${code}?name=${encodeURIComponent("  Anna\u0007 the  Bold ")}`)).body;
    // The page sends the name in the body; pages opened before that ask with GET.
    const posted = (await api(`/api/listen/${code}`, { method: "POST", json: { name: "Berta" } })).body;
    expect(claims(posted.token)).toMatchObject({ name: "Berta", video: { canPublish: false } });
    expect(claims((await api(`/api/listen/${code}`, { method: "POST", json: { name: 7 } })).body.token).name).toBe("Player");
    const b = (await api(`/api/listen/${code}`)).body;
    expect(a.url).toBe("wss://live.example");
    const pa = claims(a.token), pb = claims(b.token);
    expect(pa).toMatchObject({ iss: "mfkey", name: "Anna the Bold", video: { room: `moodforge-${code}`, roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: false } });
    expect(pb.name).toBe("Player");
    expect(pa.sub).toMatch(/^player-/);
    expect(pa.sub).not.toBe(pb.sub);
  });

  it("keeps the link when the GM goes online again, and makes a new one only when asked", async () => {
    const first = (await api("/api/live", { method: "POST", json: {}, headers: GM })).body.link;
    await api("/api/live/stop", { method: "POST", headers: GM });
    const again = (await api("/api/live", { method: "POST", json: {}, headers: GM })).body.link;
    expect(again).toBe(first);
    closed = [];
    const fresh = (await api("/api/live", { method: "POST", json: { new_link: true }, headers: GM })).body.link;
    expect(fresh).not.toBe(first);
    // The old link's room is closed, so whoever had it is out.
    expect(closed.map((c) => c.room)).toEqual([`moodforge-${first.split("/").pop()}`]);
    expect((await api(`/api/listen/${first.split("/").pop()}`)).status).toBe(404);
    expect((await api(`/api/listen/${fresh.split("/").pop()}`)).status).toBe(200);
  });

  it("ends the link and closes the room when the GM goes offline", async () => {
    const code = (await api("/api/live", { method: "POST", json: {}, headers: GM })).body.link.split("/").pop();
    const off = await api("/api/live/stop", { method: "POST", headers: GM });
    expect(off.body).toMatchObject({ available: true, on: false });
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ url: "http://livekit:7880/twirp/livekit.RoomService/DeleteRoom", room: `moodforge-${code}` });
    expect(claims(closed[0].auth.replace(/^Bearer /, "")).video).toEqual({ roomCreate: true });
    const r = await api(`/api/listen/${code}`);
    expect(r).toMatchObject({ status: 404, body: { code: "not_found", error: "This link is not live right now." } });
  });

  it("refuses unknown and malformed codes the same way", async () => {
    await api("/api/live", { method: "POST", json: {}, headers: GM });
    for (const c of ["aaaaaaaaaaaa", "short", "../../api/assets", "AAAAAAAAAAAA"]) {
      expect((await api(`/api/listen/${encodeURIComponent(c)}`)).status).toBe(404);
    }
  });

  it("keeps the session through a server restart", async () => {
    const code = (await api("/api/live", { method: "POST", json: {}, headers: GM })).body.link.split("/").pop();
    await app.close();
    await start();
    expect((await api(`/api/listen/${code}`)).status).toBe(200);
  });

  it("says online play is off when LiveKit is not configured", async () => {
    await app.close();
    await start({});
    expect((await api("/api/live", { headers: GM })).body).toEqual({ available: false, on: false });
    expect((await api("/api/live", { method: "POST", json: {}, headers: GM })).body).toMatchObject({ code: "live_off" });
    expect((await api("/api/health")).status).toBe(200);
  });

  it("serves the players' page on /listen/<code> without a token, and its own files", async () => {
    const code = (await api("/api/live", { method: "POST", json: {}, headers: GM })).body.link.split("/").pop();
    expect((await api(`/listen/${code}`)).body).toBe("players page");
    expect((await api("/listen/anything")).body).toBe("players page");
    expect((await api("/listen/assets/p.js")).body).toBe("js");
    expect((await api("/")).body).toBe("GM app");
  });
});

describe("live helpers", () => {
  it("makes codes from an alphabet without look-alikes", () => {
    for (let i = 0; i < 200; i++) {
      const c = newCode();
      expect(c).toMatch(/^[a-hj-km-np-z2-9]{12}$/);
      expect(isCode(c)).toBe(true);
    }
    expect(isCode("abcdefghijkl")).toBe(false); // i and l
    expect(new Set(Array.from({ length: 500 }, () => newCode())).size).toBe(500);
  });

  it("reads LIVEKIT_KEYS in LiveKit's own format", () => {
    expect(parseKeys("mfkey: abc")).toEqual({ apiKey: "mfkey", apiSecret: "abc" });
    expect(parseKeys("  k:s  ")).toEqual({ apiKey: "k", apiSecret: "s" });
    expect(parseKeys("no pair")).toBeUndefined();
  });

  it("refuses half a LiveKit configuration", () => {
    expect(() => readConfig({ LIVEKIT_URL: "wss://x" })).toThrow(/both/);
    expect(() => readConfig({ LIVEKIT_KEYS: `k: ${SECRET}` })).toThrow(/both/);
    expect(() => readConfig({ LIVEKIT_URL: "https://x", LIVEKIT_KEYS: `k: ${SECRET}` })).toThrow(/ws:\/\//);
    expect(() => readConfig({ LIVEKIT_URL: "wss://x", LIVEKIT_KEYS: "k: short" })).toThrow(/32/);
    expect(readConfig({ LIVEKIT_URL: "wss://x/", LIVEKIT_KEYS: `k: ${SECRET}` }).livekit).toEqual({ url: "wss://x", apiUrl: "https://x", apiKey: "k", apiSecret: SECRET });
  });

  it("cleans player names", () => {
    expect(playerName("  ")).toBe("Player");
    expect(playerName("a".repeat(80))).toHaveLength(32);
    expect(playerName("Ben\nCarter")).toBe("Ben Carter");
  });

  it("signs tokens LiveKit can check", () => {
    const t = accessToken({ apiKey: "k", apiSecret: SECRET }, { identity: "gm", ttlS: 60, grant: { roomJoin: true } }, 1000);
    expect(claims(t)).toEqual({ iss: "k", sub: "gm", nbf: 990, exp: 1060, video: { roomJoin: true } });
  });
});
