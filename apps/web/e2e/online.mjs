// Online play, end to end (docs/architecture.md, "Online play"): the GM goes online in the real app, players
// listen on the players' page, through a real LiveKit server. Run after `npm run build`:  npm run e2e:online
// Needs Docker (for LiveKit) and Playwright with Chromium, like the smoke test.
//
// It starts its own LiveKit (container, fresh key pair) and its own library server (temporary data folder,
// started outside the repository with a clean environment, so no key from .env is read and nothing is
// generated). Players are checked through the level meter of their page: sound arrives or it does not.
// Writes screenshots to apps/web/e2e/out/ (git-ignored).
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
// Playwright is resolved via require so a globally installed copy (NODE_PATH) works too.
const { chromium } = require("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const out = path.join(here, "out");
mkdirSync(out, { recursive: true });

// The version apps-1 runs (~/apps-server/apps/moodforge/compose.yml): change both together.
const LIVEKIT_IMAGE = "livekit/livekit-server:v1.13.11";
const LK = { http: 17880, tcp: 17881, udp: 17882, name: "moodforge-e2e-livekit" };
const PORT = 4181;
const BASE = `http://127.0.0.1:${PORT}`;

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  · " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Polls f until it gives a truthy value or the time is up; returns the last value. */
async function until(f, ms = 15_000) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await f(); if (v) return v; await sleep(300); }
  return v;
}

// ---------------------------------------------------------------- LiveKit and the library server

const secret = randomBytes(32).toString("hex");
spawnSync("docker", ["rm", "-f", LK.name], { stdio: "ignore" }); // left over from an interrupted run
const lkConfig = `port: ${LK.http}\nrtc:\n  tcp_port: ${LK.tcp}\n  udp_port: ${LK.udp}\n  use_external_ip: false\n  node_ip: 127.0.0.1\nturn:\n  enabled: false\n`;
const run = spawnSync("docker", [
  "run", "-d", "--rm", "--name", LK.name,
  "-p", `${LK.http}:${LK.http}`, "-p", `${LK.tcp}:${LK.tcp}`, "-p", `${LK.udp}:${LK.udp}/udp`,
  "-e", `LIVEKIT_KEYS=e2e: ${secret}`, "-e", `LIVEKIT_CONFIG=${lkConfig}`,
  LIVEKIT_IMAGE,
], { encoding: "utf8" });
if (run.status !== 0) {
  console.error(`LiveKit could not be started (is Docker running?):\n${run.stderr || run.error}`);
  process.exit(1);
}

const data = mkdtempSync(path.join(tmpdir(), "moodforge-online-"));
const tsx = pathToFileURL(path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "loader.mjs")).href;
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", tsx, path.join(repo, "apps/server/src/main.ts")], {
  cwd: data,
  detached: true,
  stdio: "pipe",
  env: {
    PATH: process.env.PATH, HOME: process.env.HOME,
    HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: data, STORAGE: "local", PLANNER: "none",
    WEB_DIST: path.join(repo, "apps/web/dist"),
    LIVEKIT_URL: `ws://127.0.0.1:${LK.http}`, LIVEKIT_KEYS: `e2e: ${secret}`,
  },
});
server.stderr.on("data", (d) => process.stderr.write(d));

function cleanUp() {
  try { process.kill(-server.pid); } catch { /* already gone */ }
  spawnSync("docker", ["stop", LK.name], { stdio: "ignore" });
  rmSync(data, { recursive: true, force: true });
}

const ready = await until(async () => {
  const lk = await fetch(`http://127.0.0.1:${LK.http}/`).then((r) => r.ok, () => false);
  const live = await fetch(`${BASE}/api/live`).then((r) => r.json(), () => null);
  return lk && live?.available;
}, 30_000);
if (!ready) {
  console.error("LiveKit or the library server did not come up.");
  cleanUp();
  process.exit(1);
}

// ---------------------------------------------------------------- the checks

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const meter = (p) => p.evaluate(() => parseFloat(document.getElementById("meter").style.width) || 0);
const status = (p) => p.locator("#status-text").textContent();
const hears = (p, ms) => until(async () => (await status(p)) === "Listening" && (await meter(p)) > 5, ms);
const silent = (p) => until(async () => (await meter(p)) < 1);
const sheetStatus = (gm) => gm.locator(".online-st").textContent().catch(() => "");

/** A GM device: its own browser context (own storage), the test-tone demo built, the live screen open. */
async function gmDevice() {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 760 } });
  await ctx.addInitScript(() => localStorage.setItem("moodforge.tour.done", "1")); // the first-start tour is the smoke test's
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("gm pageerror:", e.message));
  await page.goto(`${BASE}/`);
  await page.locator(".nav .tabs").getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByText("Build test-tone demo").click();
  await page.waitForFunction(() => window.moodforge.ctrl.scenes.length === 3, null, { timeout: 120_000 });
  await page.locator(".nav .tabs").getByRole("button", { name: "Play", exact: true }).click();
  return page;
}
async function player(link, name) {
  const p = await browser.newPage({ viewport: { width: 900, height: 760 } });
  p.on("pageerror", (e) => console.log("player pageerror:", e.message));
  await p.goto(link);
  if (name) await p.fill("#name", name);
  await p.getByRole("button", { name: "Listen" }).click();
  return p;
}
const openSheet = (gm) => gm.getByRole("button", { name: /online play/ }).click();
const closeSheet = (gm) => gm.getByRole("button", { name: "Close" }).click();

try {
  const gm = await gmDevice();

  // Online before Start session: connected, nothing to send yet.
  await openSheet(gm);
  await gm.getByRole("button", { name: "Go online" }).click();
  const waits = await until(async () => (await sheetStatus(gm)).includes("Start session") && "yes");
  check("online before the session: waits for Start session", !!waits, await sheetStatus(gm));
  const link = await gm.getByLabel("Link for the players").inputValue();
  check("the link is a full address", new RegExp(`^${BASE}/listen/[a-z2-9]{12}$`).test(link), link);
  await closeSheet(gm);

  const anna = await player(link, "Anna");
  const st0 = await until(async () => /Waiting for the GM's sound/.test(await status(anna)) && "yes");
  check("a player joining before the sound waits for it", !!st0, await status(anna));

  await gm.getByTestId("start").click();
  check("Start session: the player hears the mix", !!(await hears(anna)), `${await status(anna)}, meter ${(await meter(anna)).toFixed(0)}%`);
  const badge = await until(async () => { const t = await gm.locator(".ic.online .count").textContent(); return t === "1" && t; });
  check("the top bar counts 1 listener", badge === "1", String(badge));
  await openSheet(gm);
  const named = await until(async () => { const t = await sheetStatus(gm); return t.includes("Anna") && t; });
  check("the sheet names the player", !!named, String(named));
  await gm.screenshot({ path: path.join(out, "online-sheet.png") });
  await anna.screenshot({ path: path.join(out, "online-player.png") });

  await gm.getByLabel("Players' volume").fill("0");
  check("Players' volume 0 silences the player", !!(await silent(anna)), `meter ${(await meter(anna)).toFixed(0)}%`);
  await gm.getByLabel("Players' volume").fill("100");
  check("Players' volume back up", !!(await hears(anna)), `meter ${(await meter(anna)).toFixed(0)}%`);
  await closeSheet(gm);

  await gm.evaluate(() => window.moodforge.ctrl.setMain(0));
  await sleep(1500);
  check("Main at 0 leaves the player alone", (await meter(anna)) > 5, `meter ${(await meter(anna)).toFixed(0)}%`);
  await gm.evaluate(() => window.moodforge.ctrl.setMain(0.8));

  await gm.keyboard.press("Escape");
  check("Silence reaches the player", !!(await silent(anna)), `meter ${(await meter(anna)).toFixed(0)}%`);
  await gm.evaluate(() => window.moodforge.ctrl.resumeFromSilence());
  check("Resume reaches the player", !!(await hears(anna)), `meter ${(await meter(anna)).toFixed(0)}%`);

  await gm.locator(".nav .tabs").getByRole("button", { name: "Library", exact: true }).click();
  await sleep(1500);
  check("the stream runs on while the GM is on another tab", (await meter(anna)) > 5 && (await gm.locator(".ic.online").count()) === 1, `meter ${(await meter(anna)).toFixed(0)}%`);
  await gm.locator(".nav .tabs").getByRole("button", { name: "Play", exact: true }).click();

  // A new link shuts out the old one; the new one is heard (each connection sends its own copy of the track).
  await openSheet(gm);
  await gm.getByRole("button", { name: "New link…" }).click();
  await gm.getByRole("button", { name: "Make a new link" }).click();
  const link2 = await until(async () => { const v = await gm.getByLabel("Link for the players").inputValue(); return v !== link && v; });
  check("New link gives another link", !!link2, String(link2));
  const out1 = await until(async () => /ended the stream|Waiting for the GM/.test(await status(anna)) && (await status(anna)));
  check("the old link's player is out and told", !!out1, await status(anna));
  const oldPass = await fetch(link.replace("/listen/", "/api/listen/")).then((r) => r.status);
  check("the old link gives no pass", oldPass === 404, String(oldPass));
  const ben = await player(link2, "Ben");
  check("a player on the new link hears the mix", !!(await hears(ben)), `${await status(ben)}, meter ${(await meter(ben)).toFixed(0)}%`);

  // Offline and online again with the same link: the waiting page comes back by itself (it retries every 10 s).
  await gm.getByRole("button", { name: "Go offline" }).click();
  const ended = await until(async () => /ended the stream|Waiting for the GM to go online/.test(await status(ben)) && (await status(ben)));
  check("Go offline: the player is told", !!ended, await status(ben));
  await gm.getByRole("button", { name: "Go online" }).click();
  check("online again: the waiting player hears the mix again by itself", !!(await hears(ben, 25_000)), `${await status(ben)}, meter ${(await meter(ben)).toFixed(0)}%`);
  await closeSheet(gm);

  // A second device (the phone) takes nothing over by opening the app, only with Send from here.
  const phone = await gmDevice();
  await openSheet(phone);
  await sleep(1000);
  const phoneSheet = await phone.locator(".online-sheet").textContent();
  check("a second device sees the link live elsewhere and takes nothing over", /not sending/.test(phoneSheet) && (await gm.locator(".ic.online").getAttribute("class")).includes("st-on"));
  await phone.getByRole("button", { name: "Send from here" }).click();
  const phoneOn = await until(async () => (await phone.locator(".ic.online").getAttribute("class")).includes("st-on") && "yes");
  check("Send from here takes the stream over", !!phoneOn);
  await openSheet(gm);
  const told = await until(async () => { const t = await gm.locator(".online-err").textContent().catch(() => ""); return /Another device/.test(t) && t; });
  check("the first device is told another device sends", !!told, String(told));
  check("the first device offers Send from here", (await gm.getByRole("button", { name: "Send from here" }).count()) === 1);
} catch (e) {
  check("no exception", false, String(e));
} finally {
  await browser.close();
  cleanUp();
}
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
