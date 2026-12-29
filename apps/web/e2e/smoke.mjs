// Browser smoke test: builds the test-tone demo, starts a session and checks the engine
// through its bus meters (RMS in dBFS). Run after `npm run build`:  npm run e2e
// Writes screenshots to apps/web/e2e/out/ (git-ignored).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { serve } from "./serve.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
mkdirSync(out, { recursive: true });
const server = await serve();
const PORT = server.port;

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  · " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
/** A browser of its own with the demo built; the two halves of this file run side by side. */
async function open() {
  const page = await browser.newPage({ viewport: { width: 1366, height: 700 } });
  page.on("pageerror", (e) => check("no page error", false, e.message));
  page.on("dialog", (d) => void d.accept()); // a reload while a session sounds is asked about
  await page.goto(`http://localhost:${PORT}/`);
  // The first start shows the guided tour; skipping it marks it seen.
  const tourCard = page.getByRole("dialog", { name: /^Tour, step 1 of/ });
  check("the first start shows the tour", await tourCard.waitFor({ timeout: 5000 }).then(() => true, () => false));
  await page.getByRole("button", { name: "Skip the tour" }).click();
  // An empty browser opens the Adventure tab; the test-tone demo is under Settings.
  await page.locator(".nav .tabs").getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByText("Build test-tone demo").click();
  await page.getByText(/Rendering test tones… 100%/).waitFor({ state: "detached", timeout: 120_000 }).catch(() => {});
  await page.waitForFunction(() => window.moodforge.ctrl.scenes.length === 3, null, { timeout: 120_000 });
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

  return { page, rms, title };
}

/** Music, ambience, sounds and the states of one scene. */
async function playing() {
  const { page, rms, title } = await open();
  await page.screenshot({ path: path.join(out, "setup.png"), fullPage: true });
  await page.locator(".nav .tabs").getByRole("button", { name: "Scenes", exact: true }).click();
  await page.screenshot({ path: path.join(out, "scenes.png"), fullPage: true });
  await page.locator(".nav .tabs").getByRole("button", { name: "Play", exact: true }).click();
  const counted = page.getByTestId("sounds-here");
  await counted.waitFor({ timeout: 5000 }).catch(() => undefined);
  check("before the start: every sound is in this browser", /^All \d+ sounds are in this browser/.test(await counted.textContent().catch(() => "")), await counted.textContent().catch(() => "nothing shown"));
  await page.getByTestId("start").click();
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

  // Ambience parts (always shown in the ambience card): switch every part off.
  while (await page.locator(".el .sw.on").count()) await page.locator(".el .sw.on").first().click();
  await sleep(3500);
  r = await rms();
  check("all ambience parts off -> ambience silent", r.amb < -70, `${r.amb.toFixed(1)} dB`);
  await page.locator(".el .sw").first().click();
  await sleep(2500);
  r = await rms();
  check("one part on again -> audible", r.amb > -65, `${r.amb.toFixed(1)} dB`);
  await page.screenshot({ path: path.join(out, "ambience.png") });

}

/** Scene change, balance, silence, reload, keys, help and tour. */
async function around() {
  const { page, rms } = await open();
  let r;
  await page.locator(".nav .tabs").getByRole("button", { name: "Play", exact: true }).click();
  await page.getByTestId("start").click();
  await sleep(2000);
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

  // Keys at the table: the focused balance triangle takes only the arrow keys; the mood menu closes with
  // Esc without silencing; the session clock goes on across tabs.
  await page.locator("#tri").focus();
  await page.keyboard.press("f");
  await sleep(300);
  check("F works while the balance triangle has the focus", (await page.evaluate(() => window.moodforge.ctrl.s.state)) === "fight");
  const w0 = await page.evaluate(() => window.moodforge.ctrl.s.weights.join());
  await page.keyboard.press("ArrowUp");
  check("the arrow keys move the focused triangle", w0 !== (await page.evaluate(() => window.moodforge.ctrl.s.weights.join())));
  await page.keyboard.press("n");
  const more = page.getByRole("button", { name: "More moods" });
  if (await more.count()) {
    await more.click();
    await sleep(200);
    await page.keyboard.press("Escape");
    await sleep(200);
    check("Esc closes the mood menu and does not silence",
      (await page.locator(".moodmenu").count()) === 0 && (await page.evaluate(() => window.moodforge.ctrl.t.silenced)) === 0);
  }
  await page.locator(".nav .tabs").getByRole("button", { name: "Library", exact: true }).click();
  await sleep(1200);
  await page.locator(".nav .tabs").getByRole("button", { name: "Play", exact: true }).click();
  const clock = await page.locator(".nav .ttl").textContent();
  check("the session clock goes on across tabs", !/0:00:0[0-2]$/.test(clock), clock);

  // Help: ? opens the page about the tab it is pressed on; links move between pages; Back returns.
  check("the tour stays away after it was skipped", (await page.locator(".tour").count()) === 0);
  await page.keyboard.press("?");
  const helpTitle = () => page.locator(".help-page h2").textContent();
  check("? on Play opens help on Playing a session", (await helpTitle()) === "Playing a session", await helpTitle());
  await page.locator(".help-page").getByRole("button", { name: "Keyboard", exact: true }).click();
  check("a link inside a page opens another page", (await helpTitle()) === "Keyboard", await helpTitle());
  await page.screenshot({ path: path.join(out, "help.png") });
  // The tour from Help: every step with a target finds it, Done returns to Help.
  await page.getByRole("button", { name: "Take the tour" }).click();
  const steps = [];
  for (let i = 0; i < 20; i++) {
    const card = page.locator(".tour-card");
    if (!(await card.count())) break;
    await sleep(1800); // the step's tab renders and its target is looked for (up to 1.5 s)
    const label = await card.getAttribute("aria-label");
    steps.push(`${label.replace(/^Tour, step /, "")}${(await page.locator(".tour-spot").count()) ? "" : " (no spot)"}`);
    if (i === 6) await page.screenshot({ path: path.join(out, "tour-play.png") });
    await page.locator(".tour-next").click();
  }
  const unspotted = steps.filter((x) => x.endsWith("(no spot)")).map((x) => x.split(":")[0]);
  check("the tour runs through and every step with a target finds it", steps.length === 9 && unspotted.join() === "1 of 9,9 of 9", steps.join(" | "));
  check("the tour ends where it started", (await page.locator(".help-page").count()) === 1);
  await page.getByRole("button", { name: "← Back to Play" }).click();
  check("Back to Play returns to the live screen", (await page.getByTestId("start").count()) + (await page.locator('[data-tour="play"]').count()) > 0);
}

const half = (f) => f().catch((e) => check(`no exception in ${f.name}`, false, String(e)));
try {
  await Promise.all([half(playing), half(around)]);
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
