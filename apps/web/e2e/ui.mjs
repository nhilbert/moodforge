// The screens as things to use: what can be pressed at which window size, sheets and the keyboard,
// the browser's Back, Undo after removing, a phone upright and sideways, and the tour. No sound is judged here.
import { createRequire } from "node:module";
import { serve } from "./serve.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** In the page: does a press on the middle of this element reach it? */
const reach = (page, selector, text) => page.evaluate(([s, t]) => {
  const el = [...document.querySelectorAll(s)].find((e) => (!t || e.textContent.trim() === t) && e.getBoundingClientRect().width > 0);
  if (!el) return `${s} is not there`;
  const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return hit && (hit === el || el.contains(hit)) ? "" : `${t ?? s} is covered or outside the window`;
}, [selector, text]);
const silenced = (page) => page.evaluate(() => window.moodforge.ctrl.t.silenced);
const focused = (page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent.trim() ?? "");
const until = (page, f, arg) => page.waitForFunction(f, arg, { timeout: 4000 }).then(() => true, () => false);

async function laptop({ browser, check, url }) {
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);

  // ---- the tour ----
  await page.locator(".tour-next").click();
  await page.locator(".tour-acts").getByRole("button", { name: "Back" }).focus();
  await page.keyboard.press("Enter");
  check("tour: Enter presses the button that has the focus", await until(page, () => document.querySelector(".tour-n")?.textContent === "1 / 9"));
  for (let i = 2; i <= 6; i++) await page.keyboard.press("ArrowRight");
  const onDemo = await until(page, () => {
    const d = document.querySelector('[data-tour="demo"]')?.getBoundingClientRect(), s = document.querySelector(".tour-spot")?.getBoundingClientRect();
    return !!d && !!s && Math.abs(s.top + 6 - d.top) < 3 && Math.abs(s.left + 6 - d.left) < 3;
  });
  check("tour: the Settings step points at the test-tone demo", onDemo);
  await page.keyboard.press("Escape");

  const tab = (name) => page.locator(".nav .tabs").getByRole("button", { name, exact: true }).click();
  await tab("Settings");
  await page.getByText("Build test-tone demo").click();
  await page.waitForFunction(() => window.moodforge?.ctrl.scenes.length === 3, null, { timeout: 90_000 });
  await tab("Play");
  await page.getByTestId("start").click();
  await page.waitForFunction(() => window.moodforge.ctrl.t.started);

  // ---- the balance at laptop window heights ----
  const bad = [];
  for (const [width, height] of [[1366, 650], [1366, 700], [1536, 730], [1366, 768], [1920, 950]]) {
    await page.setViewportSize({ width, height });
    await sleep(80);
    for (const [press, control] of [["Slider", ".p-bal .fader input"], ["Triangle", "#tri"]]) {
      const say = [await reach(page, ".p-bal .mode button", "Slider"), await reach(page, ".p-bal .mode button", "Triangle")].filter(Boolean);
      if (!say.length) {
        await page.locator(".p-bal .mode").getByRole("button", { name: press }).click();
        await sleep(60);
        say.push(...[await reach(page, control), await reach(page, ".p-bal .main input")].filter(Boolean));
      }
      if (say.length) bad.push(`${width}×${height}: ${say.join(", ")}`);
    }
  }
  check("balance: the switch and its controls can be pressed at five laptop sizes", !bad.length, bad.join(" | "));
  await page.setViewportSize({ width: 1366, height: 768 });

  // ---- names of the tabs ----
  const named = () => page.evaluate(() => [...document.querySelectorAll(".nav-tabs .tip")].filter((e) => e.getBoundingClientRect().width && getComputedStyle(e).opacity === "1").length);
  const wide = await named();
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole("button", { name: "Menu" }).click();
  const menu = await page.locator(".nav-menu").innerText();
  check("tabs: named in the bar on a laptop, in the menu on a tablet", wide === 5 && ["Play", "Adventure", "Scenes", "Library", "Settings"].every((n) => menu.includes(n)), `${wide} names, menu: ${menu.replace(/\s+/g, " ")}`);
  await page.goBack();
  check("Back closes the menu", await until(page, () => !document.querySelector(".nav-menu")));
  await page.setViewportSize({ width: 1366, height: 768 });

  // ---- sheets ----
  const open = page.locator("dialog[open]");
  const all = page.getByRole("button", { name: "All places" });
  await all.click();
  const inside = await page.evaluate(() => !!document.activeElement?.closest("dialog[open]"));
  let left = false;
  for (let i = 0; i < 12; i++) { await page.keyboard.press("Tab"); if (await page.evaluate(() => document.activeElement !== document.body && !document.activeElement?.closest("dialog[open]"))) left = true; }
  check("sheet: the focus goes in and stays in", inside && !left);
  await page.keyboard.press("f");
  await page.keyboard.press("Escape");
  await open.waitFor({ state: "detached" });
  const calm = await page.evaluate(() => window.moodforge.ctrl.s.state === "normal" && window.moodforge.ctrl.t.silenced === 0);
  check("sheet: Esc closes it and does not silence; the live keys do not reach the table", calm);
  check("sheet: the focus is back where it was", (await focused(page)) === "All places", await focused(page));
  await page.keyboard.press("Escape");
  check("the next Esc silences", (await silenced(page)) === 1);
  await page.locator(".nav").getByRole("button", { name: "Resume" }).click();

  await page.getByTestId("now-playing").click();
  const bar = await page.locator(".nav .silence").boundingBox();
  await open.getByRole("button", { name: /^Silence/ }).click();
  const one = await silenced(page);
  await page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
  check("sheet: Silence stays where it is, twice stops hard", one === 1 && (await silenced(page)) === 2);
  await open.getByRole("button", { name: /Resume/ }).click();

  // ---- Back ----
  await page.goBack();
  check("Back closes the sheet and stays on the tab", (await until(page, () => !document.querySelector("dialog[open]"))) && (await page.title()).startsWith("Play"));
  await tab("Library");
  await tab("Scenes");
  await page.goBack();
  const lib = await until(page, () => document.title.startsWith("Library"));
  await page.goBack();
  check("Back returns to the tabs before, the last one first", lib && (await until(page, () => document.title.startsWith("Play"))));

  // ---- removing and Undo ----
  await tab("Scenes");
  const stored = () => page.evaluate(() => JSON.stringify(window.moodforge.ctrl.scenes));
  const before = await stored();
  const undo = page.locator(".undo").getByRole("button", { name: "Undo" });
  const back = async (what, remove) => {
    await remove();
    await undo.waitFor();
    const gone = await until(page, (b) => JSON.stringify(window.moodforge.ctrl.scenes) !== b, before);
    await undo.click();
    check(`undo: ${what} comes back where it was`, gone && (await until(page, (b) => JSON.stringify(window.moodforge.ctrl.scenes) === b, before)));
  };
  // The line is a button: chosen with the keyboard.
  await page.locator(".sv .it button.n").first().focus();
  await page.keyboard.press("Enter");
  check("a line opens with the keyboard and says that it is chosen", (await page.locator('.sv .it button.n[aria-pressed="true"]').count()) === 1);
  await back("a track", () => page.getByRole("button", { name: "Remove from this scene" }).click());
  await back("a background", () => page.getByRole("button", { name: /^Remove the background/ }).first().click());
  await back("a scene", () => page.getByRole("button", { name: "Remove scene" }).click());
  await page.locator(".tile").first().click();
  await page.getByRole("button", { name: "Empty this slot" }).click();
  await undo.waitFor();
  await page.keyboard.press("Control+z");
  check("undo: Ctrl+Z puts a sound back on its key", await until(page, () => !!window.moodforge.ctrl.scenes[0].pads[0].asset_id));
  for (const k of [0, 1]) {
    await page.locator(".tile").nth(k).click();
    await page.getByRole("button", { name: "Empty this slot" }).click();
    await until(page, (i) => !window.moodforge.ctrl.scenes[0].pads[i].asset_id, k);
  }
  await undo.click();
  await until(page, () => !!window.moodforge.ctrl.scenes[0].pads[1].asset_id);
  await undo.click();
  const pads = JSON.parse(before)[0].pads.map((p) => p.asset_id).join();
  check("undo: two removals come back one after the other", await until(page, (b) => window.moodforge.ctrl.scenes[0].pads.map((p) => p.asset_id).join() === b, pads));

  // ---- changing the scenes while a session runs ----
  const inPlay = await page.evaluate(() => window.moodforge.ctrl.s.sceneId);
  await tab("Scenes");
  const at = (await page.evaluate(() => window.moodforge.ctrl.scenes.map((x) => x.id))).indexOf(inPlay);
  await page.locator(".sleft .place:not(.add)").nth(at).click();
  await page.getByRole("button", { name: "Remove scene" }).click();
  const gone = await until(page, (id) => window.moodforge.ctrl.s.sceneId !== id, inPlay);
  await undo.click();
  check("undo: the scene that was playing is in play again", gone && (await until(page, (id) => window.moodforge.ctrl.s.sceneId === id, inPlay)));
  await page.evaluate(() => window.moodforge.ctrl.takeScenes([]));
  await tab("Play");
  check("no scenes left while a session runs: Silence is still in the bar", await page.getByText("No scenes yet").isVisible() && (await page.locator(".nav .silence").count()) === 1);

  check("no errors on the laptop", !errors.length, errors.join(" | "));
}

async function phone({ browser, check, url }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await ctx.addInitScript(() => localStorage.setItem("moodforge.tour.done", "1"));
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.moodforge?.lib);
  await page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open("moodforge");
    r.onsuccess = () => {
      const t = r.result.transaction("setup", "readwrite");
      const scene = (id, name) => ({ id, name, summary: "", default_mood: "Calm", slots: ["normal", "fight", "success"].map((state) => ({ state, pins: [], mode: "shuffle" })),
        soundscapes: [{ id: `b${id}`, name: "Ambience", elements: [{ id: `e${id}`, label: "Wind", type: "continuous", assets: [], default_on: true, level: 0.6 }] }],
        pads: Array.from({ length: 8 }, (_, i) => ({ key: i + 1, label: "", asset_id: null })) });
      t.objectStore("setup").put({ id: "current", name: "Evening", scenes: [scene("a", "Old mill"), scene("c", "Harbour")] });
      t.oncomplete = () => { r.result.close(); res(); };
      t.onerror = () => rej(t.error);
    };
  }));
  await page.reload();
  await page.getByTestId("start").tap();
  await page.waitForFunction(() => window.moodforge.ctrl.t.started);

  // Everything to press is 44 px, or its area that reacts is (::before).
  const small = () => page.evaluate(() => [...document.querySelectorAll("button,select,input:not([type=file]),[role=slider]")].filter((e) => {
    const r = e.getBoundingClientRect(), a = getComputedStyle(e, "::before"), own = a.content !== "none" && a.position === "absolute";
    if (!r.width || e.closest("[aria-hidden=true]") || (e.matches(".it .n") && e.closest(".it").getBoundingClientRect().height >= 43.5)) return false;
    return Math.max(r.height, own ? parseFloat(a.height) : 0) < 43.5 || Math.max(r.width, own ? parseFloat(a.width) : 0) < 43.5;
  }).map((e) => e.getAttribute("aria-label") ?? e.textContent.trim()));
  const found = { Play: await small() };
  for (const [id, name] of [["setup", "Scenes"], ["library", "Library"], ["settings", "Settings"]]) {
    await page.evaluate((s) => window.dispatchEvent(new CustomEvent("moodforge:nav", { detail: s })), id);
    await sleep(200);
    found[name] = await small();
  }
  const list = Object.entries(found).filter(([, l]) => l.length).map(([n, l]) => `${n}: ${[...new Set(l)].join(", ")}`);
  check("phone: everything to press is 44 px high and wide", !list.length, list.join(" | "));

  await page.evaluate(() => window.scrollTo(0, 100_000));
  await sleep(100);
  check("phone: Silence stays in sight on a page scrolled down", (await page.evaluate(() => scrollY)) > 100 && !(await reach(page, ".silence")), await reach(page, ".silence"));

  await page.evaluate(() => window.dispatchEvent(new CustomEvent("moodforge:nav", { detail: "live" })));
  await sleep(200);
  await page.setViewportSize({ width: 844, height: 390 });
  await sleep(300);
  const sideways = [await reach(page, "#tri"), await reach(page, ".p-bal .main input"), await reach(page, ".silence"), await reach(page, ".seg button", "Fight")].filter(Boolean);
  check("phone sideways: balance, state and Silence in sight at once", !sideways.length && (await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)), sideways.join(", "));
}

const server = await serve();
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const results = [];
const check = (name, ok, info = "") => results.push([!!ok, name, info]);
const url = `http://localhost:${server.port}/`;
const crash = (part) => (e) => check(`${part} ran to its end`, false, e.message.split("\n").slice(0, 4).join(" "));
await Promise.all([laptop({ browser, check, url }).catch(crash("laptop")), phone({ browser, check, url }).catch(crash("phone"))]);
await browser.close();
server.close();
for (const [ok, name, info] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? `  · ${info}` : ""}`);
console.log(`\n${results.filter((r) => r[0]).length}/${results.length} passed`);
process.exit(results.every((r) => r[0]) ? 0 : 1);
