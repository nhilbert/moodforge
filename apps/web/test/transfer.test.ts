import { beforeEach, describe, expect, it, vi } from "vitest";
import { browser, FakeServer, pause, scene, serverAsset, sha, tab, use, type Tab } from "./browser";
import { codeOf } from "../src/store/errors";
import { fetchFile, sha256 } from "../src/store/transfer";

let server: FakeServer;
beforeEach(() => { server = new FakeServer(); server.install(); });
const file = (answer: (init: RequestInit) => Response | Promise<Response>) => server.rules.push({ match: /\/files\//, answer });
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e) => (e as { code?: string }).code);
const url = `/files/${sha(1)}`;

/** A body that sends `parts` with a pause before each, then ends or hangs. */
const slow = (parts: string[], ms: number, hang: boolean, signal?: AbortSignal | null) => new Response(new ReadableStream({
  async start(c) {
    signal?.addEventListener("abort", () => { try { c.error(new DOMException("aborted", "AbortError")); } catch { /* closed */ } });
    for (const p of parts) { await pause(ms); c.enqueue(new TextEncoder().encode(p)); }
    if (!hang) c.close();
  },
}), { headers: { "content-type": "audio/mpeg" } });

describe("one download", () => {
  it("gives up when nothing arrives any more, not when it is slow", async () => {
    file((i) => slow(["a", "b", "c", "d", "e"], 30, false, i.signal));
    expect(await outcome(fetchFile(url, { title: "x", stallMs: 80 }))).toBe("ok");
    server.rules = [];
    file((i) => slow(["a"], 1, true, i.signal));
    expect(await outcome(fetchFile(url, { title: "x", stallMs: 60 }))).toBe("offline");
  });
  it("tells a sign-in page, a missing, a wrong and an empty file apart", async () => {
    const good = await sha256(new Blob(["good"]));
    const cases: [Response, string][] = [
      [new Response("<html>", { headers: { "content-type": "text/html" } }), "signin"],
      [new Response("", { status: 404 }), "not_found"],
      [new Response("bad!", { headers: { "content-type": "audio/mpeg" } }), "damaged"],
      [new Response("", { headers: { "content-type": "audio/mpeg" } }), "damaged"],
      [new Response("", { status: 502 }), "offline"],
      [new Response("good", { headers: { "content-type": "audio/mpeg" } }), "ok"],
    ];
    for (const [r, want] of cases) {
      server.rules = [];
      file(() => r);
      expect(await outcome(fetchFile(url, { title: "x", sha256: good }))).toBe(want);
    }
  });
});

describe("the library", () => {
  const listed = async (t: Tab, text = "good") => {
    const hash = await sha256(new Blob([text]));
    server.add(serverAsset(1, { sha256: hash, bytes: text.length }), new Blob([text]));
    return t.lib.placeholder(server.assets.get(hash)!);
  };

  it("does not bring a file back that was deleted while it was fetched", async () => {
    const t = await tab(browser());
    const a = await listed(t);
    file((i) => slow(["go", "od"], 20, false, i.signal));
    const run = t.lib.blob(a.id);
    await pause(10);
    await t.lib.remove(a.id);
    expect(await run).toBeUndefined();
    expect(await t.db.assets.all()).toEqual([]);
    expect(await t.db.files.get(a.file)).toBeUndefined();
  });

  it("keeps the reason, and does not ask again and again for a file that is gone", async () => {
    const t = await tab(browser());
    const a = await listed(t);
    server.files.clear();
    expect((await t.lib.fetchAll([a.id])).map((x) => x.id)).toEqual([a.id]);
    expect(t.lib.why(a.id)?.code).toBe("not_found");
    const n = server.log.length;
    await t.lib.fetchAll([a.id]);
    expect(server.log.length).toBe(n);
    await t.lib.fetchAll([a.id], undefined, true);
    expect(server.log.length).toBeGreaterThan(n);
  });

  it("stops downloading when the browser is full, until there is room", async () => {
    const t = await tab(browser());
    const a = await listed(t), b = await listed(t, "other");
    let room = 1000;
    vi.stubGlobal("navigator", { storage: { estimate: async () => ({ quota: 1e9, usage: 1e9 - room }) } });
    const put = vi.spyOn(t.db.files, "put").mockRejectedValue(new DOMException("full", "QuotaExceededError"));
    try {
      expect(await t.lib.fetchAll([a.id, b.id])).toHaveLength(2);
      expect(t.lib.why(b.id)?.code).toBe("full");
      const n = server.count(/files/);
      expect(n).toBe(1);
      await t.lib.fetchAll([a.id, b.id]);
      expect(server.count(/files/)).toBe(n);
      put.mockRestore();
      room = 50e6;
      expect(await t.lib.fetchAll([a.id, b.id])).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("fetches a file again that the browser has cleared", async () => {
    const t = await tab(browser());
    const a = await listed(t);
    await t.lib.blob(a.id);
    expect(t.lib.get(a.id)?.remote).toBeUndefined();
    await t.db.files.delete(a.file);
    expect(await t.lib.check([a.id])).toEqual({ here: 0, toFetch: [a.id], lost: [] });
    expect((await t.lib.blob(a.id))?.size).toBe(4);
    expect((await t.lib.check([a.id])).here).toBe(1);
  });

  it("frees only what the scenes do not use and the server really has", async () => {
    const t = await tab(browser());
    const { freeUnused } = await import("../src/store/space");
    const a = await listed(t), used = await listed(t, "used one"), gone = await listed(t, "not there");
    for (const x of [a, used, gone]) await t.lib.blob(x.id);
    const tone = await t.lib.add(new Blob(["tone"]), "fx", "Tone", "test_tone", { format: "wav", loudness_lufs: -20 });
    server.rules.push({ match: /api\/assets/, answer: () => Response.json({ assets: [server.assets.get(a.sha256!)] }) });
    const r = await freeUnused(t.lib, [scene("A", { slots: [{ state: "normal", pins: [used.id], mode: "shuffle" }] })]);
    expect(r).toEqual({ bytes: 8, kept: 1 });
    expect([t.lib.get(a.id)?.remote, t.lib.get(used.id)?.remote, t.lib.get(gone.id)?.remote, t.lib.get(tone.id)]).toEqual([true, undefined, undefined, undefined]);
  });
});

describe("the server's state", () => {
  const health = (h: object) => server.rules.push({ match: /health/, answer: () => Response.json({ ok: true, name: "moodforge", ...h }) });
  it("follows every call: a wrong token and a sign-in page are not 'offline'", async () => {
    const t = await tab(browser());
    health({ auth: true });
    server.rules.push({ match: /api\/live/, answer: () => Response.json({ error: "no", code: "auth" }, { status: 401 }) });
    expect(await t.server.checkServer()).toBeNull();
    expect(t.server.serverState()).toBe("auth");
    server.rules = [];
    await t.server.checkServer();
    expect(t.server.serverState()).toBe("ok");
    expect(t.server.serverHealth()?.ok).toBe(true);
    server.rules.push({ match: /./, answer: () => new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }) });
    expect(await t.server.scenesDoc.get("x").catch((e) => codeOf(e) ?? e.code)).toBe("signin");
    expect(t.server.serverState()).toBe("signin");
    server.rules = [{ match: /./, answer: () => { throw new TypeError("no network"); } }];
    await t.server.scenesDoc.get("x").catch(() => undefined);
    expect([t.server.serverState(), t.server.serverHealth()]).toEqual(["offline", null]);
  });
});

describe("an order that costs credits", () => {
  it("keeps its key when no answer came, and gets a new one for the next click", async () => {
    const b = browser();
    let t = await tab(b);
    const keys: string[] = [];
    const answer = (f: () => Response) => { server.rules = [{ match: /generate/, answer: (i) => { keys.push(JSON.parse(i.body as string).request_key); return f(); } }]; };
    answer(() => { throw new TypeError("cut off"); });
    const e = await t.server.adventures.generate("adv", ["i1"]).catch((x) => x);
    expect(e.code).toBe("unclear");
    expect(e.message).toMatch(/may have arrived/);
    t = await tab(b); // also over a reload
    answer(() => Response.json({ adventure: { id: "adv" } }));
    await t.server.adventures.generate("adv", ["i1"]);
    await t.server.adventures.generate("adv", ["i1"]);
    expect(keys[0]).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    answer(() => Response.json({ error: "over the cap", code: "budget" }, { status: 402 }));
    await t.server.adventures.generate("adv", ["i1"]).catch(() => undefined);
    await t.server.adventures.generate("adv", ["i1"]).catch(() => undefined);
    expect(keys[4]).not.toBe(keys[3]);
    use(b);
  });
});

describe("an order that had arrived although its answer got lost", () => {
  const made = () => {
    const orders = new Set<string>();
    let cut = true;
    server.rules.push({ match: /takes|generate/, answer: (i) => {
      const key = JSON.parse(i.body as string).request_key as string, repeated = orders.has(key);
      orders.add(key);
      if (cut) { cut = false; throw new TypeError("cut off"); }
      return Response.json({ adventure: { id: "adv" }, ...(repeated ? { repeated } : {}) });
    } });
    return orders;
  };

  it("another take: says that none was ordered now, and orders one with the next press", async () => {
    const t = await tab(browser()), orders = made();
    const take = () => t.server.adventures.take("adv", "i1").then(() => "ordered", (e) => e.code as string);
    expect(await take()).toBe("unclear");
    expect(await take()).toBe("repeated");
    expect(orders.size).toBe(1);
    expect(await take()).toBe("ordered");
    expect(orders.size).toBe(2);
  });

  it("generating what is missing: asks again, since the server makes only what is not there", async () => {
    const t = await tab(browser()), orders = made();
    await t.server.adventures.generate("adv").catch(() => undefined);
    await t.server.adventures.generate("adv");
    expect(orders.size).toBe(2);
  });
});

describe("fetching what is not here yet", () => {
  const four = async () => {
    const t = await tab(browser()), ids: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const b = new Blob([`f${i}`]), a = serverAsset(i, { sha256: await sha256(b), bytes: b.size });
      server.add(a, b);
      ids.push((await t.lib.placeholder(a)).id);
    }
    return { t, ids, left: () => ids.map((id) => !!t.lib.get(id)!.remote) };
  };

  it("a file the server cannot deliver holds up no other", async () => {
    const { t, ids, left } = await four();
    const bad = t.lib.get(ids[0])!.sha256!;
    server.rules.push({ match: new RegExp(`/files/${bad}`), answer: () => new Response("x", { status: 500 }) });
    await t.lib.fetchAll(ids);
    expect(left()).toEqual([true, false, false, false]);
  });

  it("without a connection it gives up after two", async () => {
    const { t, ids, left } = await four();
    let asked = 0;
    server.rules.push({ match: /./, answer: () => { asked++; throw new TypeError("no network"); } });
    await t.lib.fetchAll(ids);
    expect(left()).toEqual([true, true, true, true]);
    expect(asked).toBeLessThanOrEqual(4);
  });
});

describe("an order whose result was being waited for when the connection went", () => {
  it("is found again by the same order, not made anew", async () => {
    const t = await tab(browser());
    const file = new Blob(["take"]), a = serverAsset(1, { sha256: await sha256(file), bytes: file.size });
    server.add(a, file);
    const keys: string[] = [];
    const order = { group_id: "g", estimated_credits: 1, requests: [{ id: "r", spec: {}, status: "ready", jobs: [], assets: [a] }] };
    server.rules.push(
      { match: /api\/requests/, method: "POST", answer: (i) => { keys.push(JSON.parse(i.body as string).request_key); return Response.json(order); } },
      { match: /api\/assets\/srv1\/url/, answer: () => Response.json({ url: `/files/${a.sha256}` }) },
    );
    server.rules.unshift({ match: /files|url/, answer: () => { throw new TypeError("no network"); } });
    const ask = () => t.server.requestAndFetch(t.lib, { kind: "fx", description: "a bell" }, () => undefined);
    expect(await ask().then(() => "", (e) => e.code)).toBe("offline");
    server.rules.shift();
    expect((await ask())[0].assets).toHaveLength(1);
    await ask();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});
