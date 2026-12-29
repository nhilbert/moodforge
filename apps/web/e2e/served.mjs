// The built app served by the real library server (no keys, nothing is generated): the pages keep to
// their Content-Security-Policy, refusals reach the browser, and scenes go back to an earlier version
// and away with their adventure. LiveKit is not there: only that its address may be tried is checked.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const out = path.join(repo, "apps/web/e2e/out");
mkdirSync(out, { recursive: true });
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail !== undefined ? `  · ${JSON.stringify(detail)}` : ""}`); };
const until = async (f, ms = 15_000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await f()) return true; return false; };

const PORT = await new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const BASE = `http://localhost:${PORT}`;
const data = mkdtempSync(path.join(tmpdir(), "moodforge-served-"));
const tsx = pathToFileURL(path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "loader.mjs")).href;
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", tsx, path.join(repo, "apps/server/src/main.ts")], {
  cwd: data, stdio: ["ignore", "ignore", "inherit"],
  env: {
    PATH: process.env.PATH, HOME: process.env.HOME, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: data, STORAGE: "local", PLANNER: "none",
    WEB_DIST: path.join(repo, "apps/web/dist"), LIVEKIT_URL: "ws://127.0.0.1:9", LIVEKIT_KEYS: `e2e: ${"x".repeat(40)}`,
  },
});
const api = (p, init = {}) => fetch(BASE + p, { ...init, headers: { "content-type": "application/json" } }).then((r) => r.json());
let browser;
try {
  if (!(await until(() => fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)))) throw new Error("the server did not start");
  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 760 } });
  const breaches = [];
  await ctx.exposeBinding("breach", (_s, b) => void breaches.push(b));
  await ctx.addInitScript(() => {
    localStorage.setItem("moodforge.tour.done", "1");
    addEventListener("securitypolicyviolation", (e) => window.breach(`${location.pathname}: ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber} ${e.sample}`));
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, e.message));
  page.on("dialog", (d) => void d.accept());
  const sockets = [];
  ctx.on("page", (p) => p.on("websocket", (w) => sockets.push(w.url())));
  /** A press in the first moment after a question opens does not count (ui/Confirm.tsx). */
  const confirm = async (name) => { const b = page.getByRole("dialog").getByRole("button", { name, exact: true }); await b.waitFor(); await page.waitForTimeout(600); await b.click(); };
  const tab = (name) => page.locator(".nav .tabs").getByRole("button", { name, exact: true }).click();

  // The policy does report: without this a silent browser would look like a clean app.
  await page.goto(`${BASE}/`);
  await page.evaluate(() => { const i = new Image(); i.src = "http://127.0.0.1:9/x.png"; });
  check("the policy is in force as a report", await until(() => breaches.some((b) => /img-src/.test(b))), breaches);
  breaches.length = 0;

  await tab("Settings");
  await page.getByText("Build test-tone demo").click();
  await page.waitForFunction(() => window.moodforge.ctrl.scenes.length === 3, null, { timeout: 60_000 });
  await tab("Play");
  await page.getByTestId("start").click();
  const loud = () => page.evaluate(() => window.moodforge.ctrl.engineRef?.rms("music") ?? -Infinity);
  check("music plays from blobs", await until(async () => (await loud()) > -60), await loud());
  for (const t of ["Adventure", "Scenes", "Library", "Settings"]) { await tab(t); await page.waitForTimeout(150); }
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  check("the page comes back under the service worker", await until(() => page.evaluate(() => !!navigator.serviceWorker.controller)));

  const { link } = await api("/api/live", { method: "POST", body: "{}" });
  const players = await ctx.newPage();
  const asked = [];
  players.on("request", (r) => { if (r.url().includes("/api/listen/")) asked.push(`${r.method()} ${new URL(r.url()).search}`); });
  await players.goto(BASE + link);
  await players.locator("#name").fill("Anna");
  await players.getByRole("button", { name: "Listen" }).click();
  check("the players' page tries the stream server", await until(() => sockets.some((s) => s.startsWith("ws://127.0.0.1:9"))), sockets);
  check("and sends the name in the body, not in the address", asked[0] === "POST ", asked);
  await players.close();
  check("the pages keep to their policy", !breaches.length, breaches);

  const big = await page.evaluate(async () => { const r = await fetch("/api/scenes/x", { method: "PUT", body: "x".repeat(4 * 1024 * 1024) }); return [r.status, (await r.json()).code]; });
  check("a body that is too large is answered, not cut off", big.join() === "413,too_large", big);
  const elsewhere = await ctx.newPage();
  await elsewhere.route("http://elsewhere.example/", (r) => r.fulfill({ contentType: "text/html", body: "x" }));
  await elsewhere.goto("http://elsewhere.example/");
  const foreign = await elsewhere.evaluate((b) => fetch(`${b}/api/adventures/by-hand`, { method: "POST", body: JSON.stringify({ id: "from-elsewhere", name: "x" }) }).then((r) => r.status, () => "blocked"), BASE);
  check("a page from elsewhere is refused", foreign !== 200 && foreign !== 201 && !(await api("/api/adventures")).adventures.length, foreign);
  await elsewhere.close();

  // Scenes built by hand, saved twice, back to the first, then deleted.
  const names = () => page.evaluate(() => window.moodforge.ctrl.scenes.map((s) => s.name).join());
  const id = "e2e-by-hand-1";
  await api("/api/adventures/by-hand", { method: "POST", body: JSON.stringify({ id, name: "Harbour" }) });
  const sc = (n) => ({ id: `s-${n}`, name: n, summary: "", default_mood: "Calm", slots: [{ state: "normal", pins: [], mode: "shuffle" }], soundscapes: [], pads: Array.from({ length: 8 }, (_, i) => ({ key: i + 1, label: "", asset_id: null })) });
  await api(`/api/scenes/${id}`, { method: "PUT", body: JSON.stringify({ base: 0, scenes: [sc("Quay"), sc("Inn")] }) });
  await api(`/api/scenes/${id}`, { method: "PUT", body: JSON.stringify({ base: 1, scenes: [sc("Lighthouse")] }) });
  await tab("Scenes");
  await page.getByLabel("Open other scenes").selectOption(id);
  await confirm("Replace");
  check("the newest version opens", await until(async () => (await names()) === "Lighthouse"), await names());
  await tab("Settings");
  await page.getByRole("button", { name: "Earlier versions of Harbour" }).click();
  await page.getByRole("button", { name: "Go back to this" }).waitFor();
  await page.locator("section.card", { hasText: "Adventures on the server" }).screenshot({ path: path.join(out, "kept.png") });
  await page.getByRole("button", { name: "Go back to this" }).click();
  await confirm("Go back");
  check("going back brings the earlier scenes here", await until(async () => (await names()) === "Quay,Inn"), await names());
  await page.getByRole("button", { name: "Delete Harbour" }).click();
  await confirm("Delete");
  check("deleting takes them away here and on the server", await until(async () => (await names()) === "" && !(await api("/api/adventures")).adventures.length), await names());
  await page.waitForTimeout(2500); // a sync that would bring them back runs after 1.5 s
  check("and they stay away", !(await api("/api/adventures")).adventures.length);
} catch (e) {
  check("the run", false, String(e).slice(0, 500));
} finally {
  await browser?.close();
  server.kill();
  await new Promise((r) => server.once("exit", r));
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
