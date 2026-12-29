// Starting the app when the network is gone, slow or in the way. A small proxy in
// front of the built app plays the network: 502 from a gateway, an address that never answers, a
// sign-in page, and new versions of the app.
import http from "node:http";
import { createRequire } from "node:module";
import { serve } from "./serve.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");

async function offlineStart({ browser, check, target }) {
  let mode = "ok", version = "";
  const open = new Set();
  const proxy = http.createServer((q, s) => {
    if (mode === "502") { s.writeHead(502, { "content-type": "text/plain" }); s.end("Bad Gateway"); return; }
    if (mode === "hang") return;
    if (mode === "signin" && q.url !== "/login") { s.writeHead(302, { location: "/login" }); s.end(); return; }
    if (q.url === "/login") { s.writeHead(200, { "content-type": "text/html" }); s.end("<h1>Please sign in</h1>"); return; }
    const r = http.request({ host: "localhost", port: target, path: q.url, method: q.method, headers: { ...q.headers, "accept-encoding": "identity", "if-none-match": "", "if-modified-since": "" } }, (x) => {
      if (q.url !== "/sw.js" || !version) { s.writeHead(x.statusCode, x.headers); x.pipe(s); return; }
      let js = "";
      x.on("data", (d) => (js += d)).on("end", () => { s.writeHead(200, { "content-type": "text/javascript" }); s.end(js.replace(/moodforge-shell-\w+/, `moodforge-shell-${version}`)); });
    });
    r.on("error", () => { s.writeHead(502); s.end(); });
    q.pipe(r);
  });
  proxy.on("connection", (c) => { open.add(c); c.on("close", () => open.delete(c)); });
  await new Promise((r) => proxy.listen(0, "localhost", r));
  const port = proxy.address().port;
  const url = `http://localhost:${port}/`;
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 700 } });
  try {
    const page = await ctx.newPage();
    await page.goto(url);
    await page.getByRole("button", { name: "Skip the tour" }).click();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15_000 });
    await page.evaluate(() => new Promise((res, rej) => {
      const r = indexedDB.open("moodforge");
      r.onsuccess = () => {
        const t = r.result.transaction("setup", "readwrite");
        t.objectStore("setup").put({ id: "current", name: "Stored evening", scenes: [{ id: "a", name: "Old mill", summary: "", default_mood: "Calm", slots: ["normal", "fight", "success"].map((state) => ({ state, pins: [], mode: "shuffle" })), soundscapes: [{ id: "b", name: "Ambience", elements: [] }], pads: Array.from({ length: 8 }, (_, i) => ({ key: i + 1, label: "", asset_id: null })) }] });
        t.oncomplete = () => { r.result.close(); res(); };
        t.onerror = () => rej(t.error);
      };
    }));
    const starts = async (name) => {
      const t0 = Date.now();
      await page.goto(url, { waitUntil: "commit", timeout: 20_000 }).catch(() => undefined);
      const ok = await page.getByText("Stored evening").first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
      check(`starts from its stored copy: ${name}`, ok, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    };
    mode = "502"; await starts("the gateway answers 502");
    mode = "hang"; await starts("the server never answers");
    mode = "signin";
    await page.goto(url);
    check("a sign-in page in front of the app shows", await page.getByText("Please sign in").waitFor({ timeout: 5000 }).then(() => true, () => false));
    mode = "ok"; await starts("the server is back");

    // New versions: the one before is kept for pages still open, the ones before that go.
    const caches = async (v) => {
      version = v;
      await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
      for (let i = 0; i < 50; i++) {
        if (await page.evaluate(async (n) => {
          const r = await navigator.serviceWorker.getRegistration();
          return (await window.caches.keys()).includes(`moodforge-shell-${n}`) && !r.installing && !r.waiting && r.active?.state === "activated";
        }, v)) break;
        await page.waitForTimeout(200);
      }
      return (await page.evaluate(() => window.caches.keys())).filter((k) => k.startsWith("moodforge-shell-"));
    };
    const one = await caches("v2"), two = await caches("v3");
    check("an update keeps the previous version's files for open pages, one generation", one.length === 2 && two.join() === "moodforge-shell-v2,moodforge-shell-v3", `${one.join()} → ${two.join()}`);
    // The manifest has the same name in every version: the running version's copy counts.
    const manifest = await page.evaluate(async () => {
      await (await window.caches.open("moodforge-shell-v2")).put("./manifest.webmanifest", new Response("old"));
      return (await fetch("./manifest.webmanifest")).text();
    });
    check("the manifest is this version's, not the kept one before", manifest !== "old" && manifest.includes("moodforge"));

    // Another tab: what one changes the other shows.
    const other = await ctx.newPage();
    await other.goto(url);
    await other.locator(".nav .tabs").getByRole("button", { name: "Scenes", exact: true }).click();
    await page.goto(url);
    await page.locator(".nav .tabs").getByRole("button", { name: "Scenes", exact: true }).click();
    await page.locator("#advname").fill("Renamed next door");
    await page.locator("#advname").press("Enter");
    check("a change in one tab shows in the other", await other.waitForFunction(() => document.querySelector("#advname")?.value === "Renamed next door", null, { timeout: 5000 }).then(() => true, () => false));
    await other.close();

    proxy.close(); for (const c of open) c.destroy();
    await page.goto(url, { waitUntil: "commit" }).catch(() => undefined);
    check("starts from its stored copy: no server at all", await page.getByText("Renamed next door").first().waitFor({ timeout: 10_000 }).then(() => true, () => false));

    const broken = await ctx.newPage();
    await broken.addInitScript(() => { indexedDB.open = () => { throw new DOMException("denied", "SecurityError"); }; });
    await broken.goto(url, { waitUntil: "commit" });
    check("a browser that refuses its storage gets a page that says so", await broken.getByTestId("start-failed").waitFor({ timeout: 5000 }).then(() => true, () => false));
  } catch (e) {
    check("offline start: no exception", false, String(e));
  } finally {
    await ctx.close();
    proxy.close(); for (const c of open) c.destroy();
  }
}

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  · " + detail : ""}`); };
const server = await serve();
const browser = await chromium.launch();
try {
  await offlineStart({ browser, check, target: server.port });
} catch (e) {
  check("no exception", false, String(e));
} finally {
  await browser.close();
  server.close();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
