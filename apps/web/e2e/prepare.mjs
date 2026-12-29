// The way from a text to a session, with the real server: paste an adventure, plan it (a recorded plan),
// generate (sine tones), play; a second device gets the same scenes and its changes come back. Costs nothing.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const fixtures = path.join(repo, "packages/domain/test/fixtures");
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  · " + (typeof detail === "string" ? detail : JSON.stringify(detail))}`); };

const PORT = await new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`;
const data = mkdtempSync(path.join(tmpdir(), "moodforge-prepare-"));
const tsx = pathToFileURL(path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "loader.mjs")).href;
// Keys are emptied: neither ElevenLabs nor a planner's model can be reached from here.
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", tsx, path.join(repo, "apps/server/scripts/dry-run.ts")], {
  cwd: data, stdio: ["ignore", "pipe", "pipe"],
  env: { PATH: process.env.PATH, HOME: data, HOST: "127.0.0.1", PORT: String(PORT), DRY_RUN_DATA_DIR: data, DRY_RUN_DELAY_MS: "50", ANTHROPIC_API_KEY: "", ELEVENLABS_API_KEY: "", PLANNER: "recorded", PLANNER_RECORDING: path.join(fixtures, "mill-raw.json"), WEB_DIST: path.join(repo, "apps/web/dist") },
});
let log = "";
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => (log += d));
for (let i = 0; i < 100 && !(await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 200));

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
async function device() {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await ctx.addInitScript(() => localStorage.setItem("moodforge.tour.done", "1"));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, e.message));
  page.on("dialog", (d) => void d.accept());
  await page.goto(BASE);
  return page;
}
const api = (p) => fetch(BASE + p).then((r) => r.json());
const until = async (f, ms = 20_000) => { let v; for (const end = Date.now() + ms; Date.now() < end; ) { v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } return v; };
const scenesOf = (page) => page.evaluate(() => window.moodforge.ctrl.scenes.map((s) => ({ id: s.id, name: s.name, tracks: s.slots.flatMap((x) => x.pins).length })));

try {
  const a = await device();
  await a.locator(".nav .tabs").getByRole("button", { name: "Adventure", exact: true }).click();
  const pages = JSON.parse(readFileSync(path.join(fixtures, "mill-pages.json"), "utf8"));
  await a.locator("textarea").first().fill(pages.map((p) => (typeof p === "string" ? p : p.text)).join("\f"));
  await a.getByRole("button", { name: "Use pasted text" }).click();
  await a.getByRole("button", { name: "Read and plan", exact: true }).click();
  const adv = await until(async () => { const l = (await api("/api/adventures")).adventures; return l.length && (await api(`/api/adventures/${l[0].id}`)).adventure.plan ? l[0] : null; });
  check("a pasted text becomes a plan", !!adv, adv?.name ?? "no plan");
  const main = a.locator(".btn.pri.big");
  await main.waitFor();
  await main.click();
  const ok = a.getByRole("button", { name: /^Generate \d+ items$/ });
  await ok.waitFor();
  await new Promise((r) => setTimeout(r, 500)); // the dialog ignores a press in its first moment
  await ok.click();
  await a.getByRole("button", { name: /^Open in Play/ }).waitFor({ timeout: 40_000 });
  check("the planned sounds are made and on this device", true);
  await a.getByRole("button", { name: /^Open in Play/ }).click();
  await a.getByTestId("start").click();
  const playing = await until(() => a.evaluate(() => window.moodforge.ctrl.engineRef.rms("music") > -60 || window.moodforge.ctrl.engineRef.rms("ambience") > -60));
  const first = await scenesOf(a);
  check("the session plays the planned scenes", !!playing && first.length > 0, first);

  const b = await device();
  await b.locator(".nav .tabs").getByRole("button", { name: "Adventure", exact: true }).click();
  await b.getByRole("button", { name: /^Store \d+ in this browser/ }).click();
  await b.getByRole("button", { name: /^Open in Play/ }).click({ timeout: 30_000 });
  const second = await until(async () => { const s = await scenesOf(b); return s.length === first.length ? s : null; });
  check("a second device gets the same scenes and files", JSON.stringify(second) === JSON.stringify(first), second);
  // A sound put on a pad there, in the scene both show.
  const label = "From the phone";
  await b.evaluate((l) => { const { ctrl, lib } = window.moodforge; return ctrl.assignPad(lib.all()[0].id, l, 8, { ...ctrl.target(), sceneId: ctrl.scenes[0].id }); }, label);
  await until(async () => JSON.stringify(await api(`/api/scenes/${adv.id}`)).includes(label));
  await a.evaluate(() => window.dispatchEvent(new Event("online"))); // one of the moments at which a device looks for news
  check("a change made there arrives on the first device while it plays", !!(await until(() => a.evaluate((l) => window.moodforge.ctrl.scenes[0].pads.some((p) => p.label === l), label))));

  // The Adventure tab counts the files as they are now, also when only their place changes: let go, and fetched again.
  await b.locator(".nav .tabs").getByRole("button", { name: "Adventure", exact: true }).click();
  const open = b.getByRole("button", { name: /^Open in Play/ }), store = b.getByRole("button", { name: /^Store \d+ in this browser/ });
  await open.waitFor();
  await b.evaluate(async () => { const { lib } = window.moodforge; for (const x of lib.all()) await lib.removeHere(x.id); });
  const gone = await store.waitFor({ timeout: 5000 }).then(() => true, () => false);
  if (gone) await store.click();
  check("files let go of are offered to be stored again, and then count as here", gone && await open.waitFor({ timeout: 20_000 }).then(() => true, () => false));

  // Without the server: what was fetched still plays.
  server.kill("SIGTERM");
  const stopped = await Promise.race([new Promise((r) => server.once("exit", () => r(true))), new Promise((r) => setTimeout(r, 15_000, false))]);
  check("the server stops cleanly", stopped, log.trim().split("\n").at(-1));
  await b.reload();
  await b.locator(".nav .tabs").getByRole("button", { name: "Play", exact: true }).click();
  await b.getByTestId("start").click();
  check("the second device plays without the server", !!(await until(() => b.evaluate(() => window.moodforge.ctrl.engineRef.rms("music") > -60 || window.moodforge.ctrl.engineRef.rms("ambience") > -60))));
} catch (e) {
  for (const [i, c] of browser.contexts().entries()) await c.pages()[0].screenshot({ path: path.join(repo, `apps/web/e2e/out/prepare-failed-${i + 1}.png`) }).catch(() => undefined);
  check("no exception", false, `${String(e).slice(0, 600)}\nserver: ${log.slice(-600)}`);
} finally {
  await browser.close();
  server.kill("SIGKILL");
  rmSync(data, { recursive: true, force: true });
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
