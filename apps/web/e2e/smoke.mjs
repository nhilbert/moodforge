// Browser smoke test: builds the test-tone demo, starts a session and checks the engine
// through its bus meters (RMS in dBFS). Run after `npm run build`:  npm run e2e
// Writes screenshots to apps/web/e2e/out/ (git-ignored).
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Playwright is resolved via require so a globally installed copy (NODE_PATH) works too.
const { chromium } = createRequire(import.meta.url)("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
mkdirSync(out, { recursive: true });
const PORT = 4179;
const server = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], { cwd: path.join(here, ".."), stdio: "pipe", detached: true });
server.stderr.on("data", (d) => process.stderr.write(d));
await new Promise((r) => server.stdout.on("data", (d) => String(d).includes(String(PORT)) && r()));

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  · " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width: 1366, height: 700 } });
page.on("pageerror", (e) => console.log("pageerror:", e.message));
try {
  await page.goto(`http://localhost:${PORT}/`);
  // An empty browser opens the Adventure tab; the test-tone demo is under Settings.
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByText("Build test-tone demo").click();
  await page.getByText(/Rendering test tones… 100%/).waitFor({ state: "detached", timeout: 120_000 }).catch(() => {});
  await page.waitForFunction(() => window.moodforge.ctrl.scenes.length === 3, null, { timeout: 120_000 });
  await page.screenshot({ path: path.join(out, "setup.png"), fullPage: true });
  await page.getByRole("tab", { name: "Scenes" }).click();
  await page.screenshot({ path: path.join(out, "scenes.png"), fullPage: true });
  await page.getByRole("button", { name: "Play ▸" }).click();
  await page.getByTestId("start").click();
  // Loudest of 8 readings over ~400 ms: one analyser window is only ~46 ms, and the test
  // tones (gated murmur, sparse spots) have quiet moments.
  const rms = () => page.evaluate(async () => {
    const e = window.moodforge.ctrl.engineRef;
    const m = { music: -Infinity, amb: -Infinity, fx: -Infinity };
    for (let i = 0; i < 8; i++) {
      m.music = Math.max(m.music, e.rms("music")); m.amb = Math.max(m.amb, e.rms("ambience")); m.fx = Math.max(m.fx, e.rms("fx"));
      await new Promise((r) => setTimeout(r, 50));
    }
    return m;
  });
  const title = () => page.getByTestId("now-playing").innerText();

  await sleep(5000);
  let r = await rms();
  check("music audible after start", r.music > -50, `${r.music.toFixed(1)} dB`);
  check("ambience audible after start", r.amb > -60, `${r.amb.toFixed(1)} dB`);
  await page.screenshot({ path: path.join(out, "live.png") });

  const before = await title();
  await page.keyboard.press("k");
  await sleep(2300);
  r = await rms();
  const boost = await page.evaluate(() => window.moodforge.ctrl.engineRef.ambBoost.gain.value);
  check("skip: music faded in the gap", r.music < -45, `${r.music.toFixed(1)} dB`);
  check("skip: ambience bridge raised", boost > 1.2, `gain ${boost.toFixed(2)}`);
  await sleep(6000);
  const after = await title();
  r = await rms();
  check("skip: new track playing", after !== before && r.music > -50, `"${before}" -> "${after}", ${r.music.toFixed(1)} dB`);

  // Track end: jump near the end; the next track should crossfade in on its own.
  const t1 = await title();
  await page.evaluate(() => { const v = window.moodforge.ctrl.engineRef.music.at(-1); v.el.currentTime = v.el.duration - 6; });
  await sleep(5000);
  r = await rms();
  check("track end crossfades into the next track", (await title()) !== t1 && r.music > -50, `"${t1}" -> "${await title()}", ${r.music.toFixed(1)} dB`);

  await page.keyboard.press("1");
  await sleep(150);
  r = await rms();
  // Sounds sit at level 45 in the default balance (about -26 dB) on top of the -23 LUFS target.
  check("key 1 fires a sound", r.fx > -65, `${r.fx.toFixed(1)} dB`);

  await page.keyboard.press("f");
  await sleep(3000);
  check("fight state plays fight music", /fight/.test(await title()), await title());

  await page.keyboard.press("s");
  await sleep(1000);
  check("success plays stinger", /success/.test(await title()), await title());
  await sleep(9500);
  const st = await page.evaluate(() => window.moodforge.ctrl.s.state);
  check("success returns to normal", st === "normal", `${st} · ${await title()}`);

  // Fight opener (build step: generation server): the 8 s success stinger stands in for an
  // opener. It plays first when the fight starts, then the fight music follows.
  const opener = await page.evaluate(() => {
    const c = window.moodforge.ctrl;
    const sc = c.current;
    const id = sc.slots.find((x) => x.state === "success").pins[0];
    sc.slots.find((x) => x.state === "fight").opener = id;
    return window.moodforge.lib.get(id).title;
  });
  await page.keyboard.press("f");
  await sleep(1500);
  check("fight starts with its opener", (await title()) === opener, await title());
  await sleep(9000);
  check("fight music follows the opener", /fight/.test(await title()), await title());
  await page.keyboard.press("n");
  await page.evaluate(() => { window.moodforge.ctrl.current.slots.find((x) => x.state === "fight").opener = null; });
  await sleep(2500);

  // Ambience parts: switch every part off.
  await page.getByRole("button", { name: "Ambience", exact: true }).click();
  while (await page.locator(".el .sw.on").count()) await page.locator(".el .sw.on").first().click();
  await sleep(3500);
  r = await rms();
  check("all ambience parts off -> ambience silent", r.amb < -70, `${r.amb.toFixed(1)} dB`);
  await page.locator(".el .sw").first().click();
  await sleep(2500);
  r = await rms();
  check("one part on again -> audible", r.amb > -65, `${r.amb.toFixed(1)} dB`);
  await page.screenshot({ path: path.join(out, "ambience-tab.png") });

  // Scene change with Space, after switching to another place's bed by hand
  const scene0 = await page.evaluate(async () => {
    const c = window.moodforge.ctrl, other = c.scenes[2];
    await c.switchSoundscape(other.id, other.soundscapes[0].id);
    return c.current.name;
  });
  await page.locator("body").click({ position: { x: 5, y: 690 } });
  await page.keyboard.press(" ");
  await sleep(8000);
  const scene1 = await page.evaluate(() => window.moodforge.ctrl.current.name);
  const bedOk = await page.evaluate(() => { const c = window.moodforge.ctrl; return c.s.soundscapeId === c.current.soundscapes[0].id; });
  check("scene change replaces a hand-picked bed with the new scene's bed", bedOk);
  r = await rms();
  check("space: next scene with music and ambience", scene1 !== scene0 && r.music > -50 && r.amb > -65, `${scene0} -> ${scene1}, music ${r.music.toFixed(1)}, amb ${r.amb.toFixed(1)}`);

  // Balance: triangle to the ambience corner
  await page.evaluate(() => window.moodforge.ctrl.setWeights([0, 1, 0]));
  await sleep(300);
  const g = await page.evaluate(() => { const e = window.moodforge.ctrl.engineRef; return [e.bus.music.gain.value, e.bus.ambience.gain.value]; });
  check("triangle corner mutes music bus", g[0] === 0 && g[1] > 0.99, g.map((x) => x.toFixed(2)).join(" / "));
  // Gentle curve: halfway from centre to the music corner, the other layers stay audible.
  await page.evaluate(() => window.moodforge.ctrl.setWeights([2 / 3, 1 / 6, 1 / 6]));
  await sleep(300);
  const half = await page.evaluate(() => 20 * Math.log10(window.moodforge.ctrl.engineRef.bus.ambience.gain.value));
  check("halfway to the music corner keeps ambience audible", half > -15, `ambience bus ${half.toFixed(1)} dB`);
  await page.evaluate(() => window.moodforge.ctrl.setWeights([0.36, 0.44, 0.2]));

  // Silence: Esc twice
  await page.keyboard.press("Escape");
  await sleep(2500);
  r = await rms();
  const sg = await page.evaluate(() => window.moodforge.ctrl.engineRef.silence.gain.value);
  check("Esc fades all out", sg < 0.01, `silence gain ${sg.toFixed(3)}`);
  await page.keyboard.press("Escape");
  await page.getByText("Stopped · Resume").click();
  await sleep(5000);
  r = await rms();
  check("resume after hard stop", r.music > -50, `${r.music.toFixed(1)} dB`);

  // Loudness: every demo file was measured on import.
  const unmeasured = await page.evaluate(() => window.moodforge.lib.all().filter((a) => a.loudness_lufs === undefined).length);
  check("all files have a loudness measurement", unmeasured === 0, `${unmeasured} unmeasured`);
  // Two copies of one sound, 20 dB apart, should play at about the same level.
  const levelsDb = await page.evaluate(async () => {
    const { lib, ctrl, encodeWav } = window.moodforge;
    const make = async (amp) => {
      const c = new OfflineAudioContext(1, 44100 * 2, 44100);
      const o = c.createOscillator(); o.frequency.value = 440;
      const g = c.createGain(); g.gain.value = amp;
      o.connect(g).connect(c.destination); o.start();
      return lib.add(encodeWav(await c.startRendering()), "fx", `tone ${amp}`, "test_tone", { format: "wav" });
    };
    const loud = await make(0.5), quiet = await make(0.05);
    const e = ctrl.engineRef;
    e.unfade(0.01);
    const peak = async (id) => {
      await e.playFx(id);
      let m = -Infinity;
      for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 60)); m = Math.max(m, e.rms("fx")); }
      await new Promise((r) => setTimeout(r, 2000));
      return m;
    };
    return [loud.loudness_lufs, quiet.loudness_lufs, await peak(loud.id), await peak(quiet.id)];
  });
  check("normalisation evens out a 20 dB difference", Math.abs(levelsDb[2] - levelsDb[3]) < 1.5,
    `measured ${levelsDb[0]} / ${levelsDb[1]} LUFS, played ${levelsDb[2].toFixed(1)} / ${levelsDb[3].toFixed(1)} dB`);

  // Reload resumes state
  const mood = await page.evaluate(() => window.moodforge.ctrl.s.mood);
  await page.reload();
  await page.getByTestId("start").waitFor();
  const scene2 = await page.evaluate(() => window.moodforge.ctrl.current.name);
  check("reload keeps scene", scene2 === scene1, scene2);
  await page.screenshot({ path: path.join(out, "gate.png") });
  // Wide laptop screen, as in the table test.
  await page.setViewportSize({ width: 1900, height: 1050 });
  await page.getByTestId("start").click();
  await sleep(1500);
  await page.screenshot({ path: path.join(out, "live-wide.png") });
} catch (e) {
  check("no exception", false, String(e));
} finally {
  await browser.close();
  try { process.kill(-server.pid); } catch { /* already gone */ }
}
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
