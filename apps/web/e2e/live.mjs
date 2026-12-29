// What can go wrong during a session, in a real browser: missing and broken files, the device holding the
// sound, switches while files load, a hard stop, clipping, leaving the page. Run after `npm run build`:
//   npm run e2e:live        (E2E_PORT sets another port)
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT ?? 4183);
const server = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], { cwd: path.join(here, ".."), stdio: "pipe", detached: true,
  env: { ...process.env, MOODFORGE_SERVER: "http://127.0.0.1:9" } }); // no library server here
server.stderr.on("data", (d) => { if (!/ECONNREFUSED|http proxy error|^\s+at /.test(String(d))) process.stderr.write(d); }); // calls to the absent server
await new Promise((r) => server.stdout.on("data", (d) => String(d).includes(String(PORT)) && r()));

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  · " + (typeof detail === "string" ? detail : JSON.stringify(detail))}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 760 } });
await ctx.addInitScript(() => {
  localStorage.setItem("moodforge.tour.done", "1");
  // Headless Chromium has no wake lock to give: count what is asked for.
  const locks = (window.locks = []);
  const wakeLock = { request: async () => { const l = new EventTarget(); l.release = async () => { l.released = true; }; locks.push(l); return l; } };
  Object.defineProperty(Navigator.prototype, "wakeLock", { get: () => wakeLock, configurable: true });
  window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
});
const page = await ctx.newPage();
page.on("pageerror", (e) => check("no page error", false, e.message));
let asked = 0;
page.on("dialog", (d) => { if (d.type() === "beforeunload") asked++; void d.accept(); });
const ev = (f, a) => page.evaluate(f, a);

/** A fresh page with the demo's scenes and a running session; every case starts from here. */
async function session() {
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForFunction(() => window.moodforge?.ctrl.scenes.length === 3);
  await page.getByRole("tab", { name: "Play" }).click();
  await page.getByTestId("start").click();
  await sleep(1500);
}
const only = process.argv[2];
async function test(name, f) {
  if (only && !name.includes(only)) return;
  try { await session(); await f(name); } catch (e) { check(name, false, String(e).slice(0, 300)); }
}

try {
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByText("Build test-tone demo").click();
  await page.waitForFunction(() => window.moodforge.ctrl.scenes.length === 3, null, { timeout: 120_000 });

  await test("a part switched off while the new scene loads is off", async (name) => {
    const r = await ev(async () => {
      const { ctrl: c, lib } = moodforge, blob = lib.blob.bind(lib);
      lib.blob = async (id) => { await sleep(1500); return blob(id); };
      void c.setScene(c.scenes[1].id);
      await sleep(300);
      const el = c.soundscape().elements.find((e) => c.elementOn(e));
      await c.toggleElement(el.id);
      await sleep(4000);
      const p = c.engineRef.soundscape.elements.get(el.id);
      return { shown: c.elementOn(el), plays: p.on, sources: p.sources.size };
    });
    check(name, !r.shown && !r.plays && r.sources === 0, r);
  });

  await test("occasional sounds do not pile up while the device holds the sound", async (name) => {
    const r = await ev(async () => {
      const c = moodforge.ctrl, e = c.engineRef;
      await c.setScene(c.scenes[1].id);
      const id = c.soundscape().elements.find((x) => x.type === "occasional").id;
      if (!c.elementOn(c.soundscape().elements.find((x) => x.id === id))) await c.toggleElement(id);
      await sleep(3000);
      await e.ctx.suspend();
      await sleep(25_000);
      const waiting = e.soundscape.elements.get(id).sources.size, gate = c.t.interrupted;
      await e.ctx.resume();
      await sleep(500);
      return { waiting, gate, gateAfter: c.t.interrupted };
    });
    check(name, r.waiting <= 1 && r.gate, r);
    check("the pause notice goes away when the sound comes back by itself", !r.gateAfter && (await page.getByTestId("recover").count()) === 0);
  });

  await test("on another tab the screen stays on, and the ambience does not restart on return", async (name) => {
    await ev(() => { window.scape = moodforge.ctrl.engineRef.soundscape; });
    await page.getByRole("tab", { name: "Library" }).click();
    await sleep(500);
    const locks = await ev(() => window.locks.map((l) => !!l.released));
    await page.getByRole("tab", { name: "Play" }).click();
    await sleep(500);
    check(name, locks.length === 1 && !locks[0] && (await ev(() => window.scape === moodforge.ctrl.engineRef.soundscape)), { locks });
  });

  await test("after a hard stop nothing sounds until Resume", async (name) => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.keyboard.press("f");
    await page.keyboard.press("1");
    await sleep(300);
    const hint = await page.locator(".live-toasts .toast.on").first().textContent();
    const row = await page.getByTestId("now-playing").innerText();
    await sleep(1500);
    const r = await ev(() => { const e = moodforge.ctrl.engineRef; return { music: e.music.length, fx: e.fxVoices.size, scapes: e.scapes.size, now: moodforge.ctrl.t.nowPlaying }; });
    check(name, !r.music && !r.fx && !r.scapes && !r.now && /Resume to hear/.test(hint) && /Resume to hear/.test(row), { ...r, hint, row });
    await page.getByText("Stopped · Resume").click();
    await sleep(3000);
    const t = await page.getByTestId("now-playing").innerText();
    check("Resume plays the state chosen meanwhile", /fight/i.test(t) && (await ev(() => moodforge.ctrl.engineRef.rms("music"))) > -60, t);
  });

  await test("a hard stop ends the background that still fades out", async (name) => {
    const r = await ev(async () => {
      const c = moodforge.ctrl, old = c.engineRef.soundscape;
      const p = [...old.elements.values()].find((x) => x.sources.size);
      void c.setScene(c.scenes[2].id);
      await sleep(800);
      c.stopNow();
      await sleep(100);
      return { before: !!p, sources: p.sources.size };
    });
    check(name, r.before && r.sources === 0, r);
  });

  await test("a broken music file is reported once and the next track plays", async (name) => {
    const r = await ev(async () => {
      const { ctrl: c, lib } = moodforge, blob = lib.blob.bind(lib), errors = [];
      c.engineRef.on((e) => { if (e.type === "track-error") errors.push(e.reason); });
      const bad = c.candidates().ids.find((i) => i !== c.t.nowPlaying);
      lib.blob = async (id) => (id === bad ? new Blob([new Uint8Array(5000)], { type: "audio/mpeg" }) : blob(id));
      await c.playTrack(bad);
      await sleep(3000);
      return { errors, other: c.t.nowPlaying !== bad, playing: c.engineRef.nowPlaying?.assetId === c.t.nowPlaying, moves: c.t.position };
    });
    check(name, r.errors.length === 1 && r.errors[0] === "broken" && r.other && r.playing && r.moves > 0, r);
    check("the error is announced and stays", (await page.locator('.live-toasts .err[role="status"]').innerText()).includes("damaged"));
  });

  await test("music goes on when most files are missing", async (name) => {
    const r = await ev(async () => {
      const { ctrl: c, lib } = moodforge, blob = lib.blob.bind(lib);
      const all = [...new Set(c.scenes.flatMap((s) => s.slots.flatMap((x) => x.pins)))].filter((x) => x !== c.t.nowPlaying);
      const slot = c.current.slots.find((x) => x.state === "normal"), good = all.at(-1);
      slot.pins = [c.t.nowPlaying, ...all]; slot.mode = "sequence";
      for (const id of all) lib.get(id).moods = [c.s.mood];
      lib.blob = async (id) => (id === good ? blob(id) : undefined);
      void c.skip();
      await sleep(8000);
      return { missing: all.length - 1, good: c.t.nowPlaying === good, rms: c.engineRef.rms("music") };
    });
    check(name, r.missing > 4 && r.good && r.rms > -60, r);
  });

  await test("a start the browser refuses offers Continue and blames no track", async (name) => {
    const r = await ev(async () => {
      const c = moodforge.ctrl, play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("x", "NotAllowedError"));
      await c.setState("fight");
      await sleep(300);
      HTMLMediaElement.prototype.play = play;
      return { interrupted: c.t.interrupted, blamed: c.unplayable.size };
    });
    await page.getByTestId("recover").click();
    await sleep(2500);
    const after = await ev(() => ({ interrupted: moodforge.ctrl.t.interrupted, rms: moodforge.ctrl.engineRef.rms("music") }));
    check(name, r.interrupted && r.blamed === 0 && !after.interrupted && after.rms > -60, { ...r, ...after });
  });

  await test("a continuous part outlives a missing take", async (name) => {
    const r = await ev(async () => {
      const { ctrl: c, lib } = moodforge, blob = lib.blob.bind(lib);
      const scene = c.scenes.find((s) => s.soundscapes[0].elements.some((x) => x.assets.length > 1));
      const el = scene.soundscapes[0].elements.find((x) => x.assets.length > 1), bad = el.assets[1];
      lib.blob = async (id) => (id === bad ? undefined : blob(id));
      if (scene.id === c.s.sceneId) c.s.sceneId = null;
      await c.setScene(scene.id);
      if (!c.elementOn(el)) await c.toggleElement(el.id);
      let silent = 0, starts = new Set();
      for (let i = 0; i < 90; i++) { await sleep(500); const p = c.engineRef.soundscape.elements.get(el.id); if (!p.sources.size) silent++; for (const s of p.sources) starts.add(s); }
      return { silent, takes: starts.size };
    });
    check(name, r.silent <= 2 && r.takes >= 2, r);
  });

  await test("loud clicks do not clip either output, and normal level is unchanged", async (name) => {
    const r = await ev(async () => {
      const { ctrl: c, lib, encodeWav } = moodforge, e = c.engineRef;
      e.streamTrack(1);
      const tap = (n) => { const a = e.ctx.createAnalyser(); a.fftSize = 32768; n.connect(a); return a; };
      const main = tap(e.mainOut), before = tap(e.master), stream = tap(e.stream.out), mix = tap(e.stream.gain);
      const read = (a) => { const d = new Float32Array(32768); a.getFloatTimeDomainData(d); let s = 0, p = 0; for (const x of d) { s += x * x; p = Math.max(p, Math.abs(x)); } return { rms: 10 * Math.log10(s / d.length), peak: p }; };
      c.setWeights([1 / 3, 1 / 3, 1 / 3]); c.setMain(1);
      await sleep(4000);
      let diff = 0, streamDiff = 0, n = 0, quiet = 0;
      for (let i = 0; i < 8; i++) { await sleep(700); const [a, b, x, y] = [before, main, mix, stream].map(read); diff += b.rms - a.rms; streamDiff += y.rms - x.rms; quiet = Math.max(quiet, a.peak); n++; }
      const out = [];
      for (const decay of [0.003, 0.006, 0.08]) {
        const x = new OfflineAudioContext(1, 96000, 48000), b = x.createBuffer(1, 96000, 48000), d = b.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.9 * Math.exp(-i / 48000 / decay);
        const s = x.createBufferSource(); s.buffer = b; s.connect(x.destination); s.start();
        const a = await lib.add(encodeWav(await x.startRendering()), "fx", `click ${decay}`, "test_tone", { format: "wav" });
        await e.buffer(a.id);
        // Three at once on top of the mix: more than full scale without a limiter.
        for (let k = 0; k < 3; k++) void e.playFx(a.id, true);
        await sleep(350);
        out.push({ decay, asked: +read(mix).peak.toFixed(2), main: +read(main).peak.toFixed(2), stream: +read(stream).peak.toFixed(2) });
        await sleep(1200);
      }
      return { diffDb: +(diff / n).toFixed(2), streamDiffDb: +(streamDiff / n).toFixed(2), programmePeak: +quiet.toFixed(2), out };
    });
    check(name, Math.abs(r.diffDb) < 0.3 && Math.abs(r.streamDiffDb) < 0.3 && r.out.some((x) => x.asked > 1) && r.out.every((x) => x.main <= 0.97 && x.stream <= 0.8), r);
  });

  await test("a live switch survives a reload, and leaving a sounding page is asked about", async (name) => {
    await page.mouse.click(700, 400); // the browser asks only where the page was used
    const el = await ev(async () => { const c = moodforge.ctrl, x = c.soundscape().elements[0]; c.resetParts(); await c.toggleElement(x.id); return { id: x.id, on: c.elementOn(x) }; });
    asked = 0;
    await page.reload();
    await page.getByTestId("start").waitFor();
    const kept = await ev((id) => { const c = moodforge.ctrl; return c.elementOn(c.soundscape().elements.find((x) => x.id === id)); }, el.id);
    check(name, asked === 1 && kept === el.on, { asked, kept, was: el.on });
    await page.getByRole("button", { name: /New session/ }).click();
    const fresh = await ev((id) => { const c = moodforge.ctrl, x = c.soundscape().elements.find((y) => y.id === id); return c.elementOn(x) === x.default_on; }, el.id);
    check("New session starts with the scene's switches", fresh);
    asked = 0;
    await page.reload();
    check("before a session starts nothing is asked", asked === 0);
  });

  await test("the players' page: Stop while connecting stays stopped", async (name) => {
    const p = await ctx.newPage(), sockets = [];
    p.on("websocket", (w) => sockets.push(w.url()));
    await ctx.route("**/api/listen/**", async (r) => { await sleep(1000); await r.fulfill({ json: { url: "ws://127.0.0.1:9", token: "x" } }); });
    await p.goto(`http://localhost:${PORT}/listen/index.html`);
    await p.getByRole("button", { name: "Listen" }).click();
    await p.getByRole("button", { name: "Stop listening" }).click();
    await sleep(2000);
    check(name, sockets.length === 0 && (await p.locator("#join").isVisible()), { sockets });
    await p.close();
  });
} finally {
  await browser.close();
  try { process.kill(-server.pid); } catch { /* already gone */ }
}
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
