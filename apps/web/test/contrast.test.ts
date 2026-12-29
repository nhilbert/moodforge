// The colours in ui/tokens.css, checked by calculation: text on its ground needs a contrast of 4.5 to 1
// (WCAG AA), dots and frames that carry a meaning 3 to 1. The pairs are the ones the stylesheets use.
// @ts-expect-error The web app is type-checked without Node's types; the tests run in Node.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_MOODS } from "@moodforge/domain";

const css = (readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8") as string).replace(/\/\*[^]*?\*\//g, "");
const block = (from: number) => css.slice(css.indexOf("{", from) + 1, css.indexOf("}", from));
const tokens = (body: string) => Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*((?:"[^"]*"|[^;"])+)/g)].map((m) => [m[1], m[2].trim()]));
const light = tokens(block(css.indexOf(":root{")));
const byDevice = tokens(block(css.indexOf(':root:not([data-theme="light"])')));
const asked = tokens(block(css.indexOf(':root[data-theme="dark"]')));
const THEMES: Record<string, Record<string, string>> = { light, dark: { ...light, ...byDevice } };

type C = [number, number, number, number];
const lin = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const gam = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
function toLab([r, g, b]: number[]) {
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromLab([L, a, b]: number[]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((x) => gam(Math.min(1, Math.max(0, x))));
}
const commas = (s: string) => { const out = [""]; let d = 0; for (const c of s) { if (c === "(") d++; if (c === ")") d--; if (c === "," && !d) out.push(""); else out[out.length - 1] += c; } return out.map((x) => x.trim()); };

/** A colour as the stylesheets write it: hex, rgba(), var(), color-mix(in oklab, a p%, b). */
function colour(t: Record<string, string>, v: string): C {
  v = v.trim().replace(/^var\((--[\w-]+)\)$/, (_, n: string) => t[n] ?? "");
  if (/^var\(|^color-mix.*var\(--[\w-]+\)\s*,/.test(v)) v = v.replace(/ var\((--mood-\w+)\)/, (_, n: string) => ` ${t[n]}`);
  if (v.startsWith("#")) { const h = v.length === 4 ? [...v.slice(1)].map((x) => x + x).join("") : v.slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).concat(1) as C; }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(v);
  if (rgb) { const n = rgb[1].split(",").map(Number); return [n[0] / 255, n[1] / 255, n[2] / 255, n[3] ?? 1]; }
  const mix = /^color-mix\(in oklab,(.*)\)$/s.exec(v);
  if (!mix) throw new Error(`Not a colour: ${v}`);
  const [a, b] = commas(mix[1]);
  const [, ca, pct] = /^(.*?)\s+([\d.]+)%$/.exec(a)!;
  const p = Number(pct) / 100, x = toLab(colour(t, ca)), y = toLab(colour(t, b));
  return [...fromLab(x.map((k, i) => k * p + y[i] * (1 - p))), 1] as C;
}
const over = (top: C, ground: C): C => [0, 1, 2].map((i) => top[i] * top[3] + ground[i] * (1 - top[3])).concat(1) as C;
const lum = (c: C) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
function contrast(t: Record<string, string>, fg: string, ...grounds: string[]) {
  const ground = grounds.map((g) => colour(t, g)).reduce((below, top) => over(top, below));
  const [a, b] = [lum(over(colour(t, fg), ground)), lum(ground)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

const GROUNDS = ["--b-bg", "--b-card", "--b-sunk"];
const TEXT = ["--b-fg", "--b-dim", "--accent", "--gold", "--c-music", "--c-atmo", "--c-fx", "--ok-fg", "--busy-fg", "--bad-fg", "--warn"];
const v = (n: string) => `var(${n})`;

/** What falls short, as "foreground on ground: 3.2", so that a failure says which colour to change. */
function short(t: Record<string, string>, need: number, pairs: [string, ...string[]][]) {
  return pairs.map((p) => [p, contrast(t, ...p)] as const).filter(([, c]) => c < need).map(([[fg, ...g], c]) => `${fg} on ${g.join(" + ")}: ${c.toFixed(2)}`);
}

describe("colours", () => {
  it("has the same dark theme by the device's setting and by choice", () => expect(asked).toEqual(byDevice));

  for (const [name, t] of Object.entries(THEMES)) {
    it(`${name}: text on its ground`, () => {
      expect(short(t, 4.5, TEXT.flatMap((f) => GROUNDS.map((g): [string, string] => [v(f), v(g)])))).toEqual([]);
    });
    it(`${name}: text on filled buttons, states and labels`, () => {
      expect(short(t, 4.5, [
        ...GROUNDS.map((g): [string, string, string] => [v("--on-fg"), v(g), v("--on-bg")]),
        [v("--tip-fg"), v("--tip-bg")],
        ...["--st-normal", "--st-fight", "--st-success", "--bad", "--ok-bg"].map((g): [string, string] => [v("--fill-fg"), v(g)]),
        [v("--b-bg"), v("--warn")], [v("--b-bg"), v("--accent")],
        [v("--b-fg"), `color-mix(in oklab,var(--c-fx) 22%,${v("--b-card")})`],
      ])).toEqual([]);
    });
    it(`${name}: dots that stand for a state`, () => {
      expect(short(t, 3, ["--ok", "--busy", "--bad"].flatMap((f) => GROUNDS.map((g): [string, string] => [v(f), v(g)])))).toEqual([]);
    });
    it(`${name}: every mood, as text, as a filled button and as the tint behind text`, () => {
      expect(short(t, 4.5, Object.values(DEFAULT_MOODS).flatMap((m): [string, ...string[]][] => [
        ...GROUNDS.map((g): [string, string] => [`color-mix(in oklab,${m} ${t["--mood-text"]},${v("--b-fg")})`, v(g)]),
        [v("--fill-fg"), `color-mix(in oklab,${m} ${t["--mood-fill"]},#000)`],
        // the chosen mood, the page heads and the place that plays
        [v("--b-fg"), `color-mix(in oklab,${m} 38%,${v("--b-card")})`],
        [v("--b-dim"), `color-mix(in oklab,${m} 14%,${v("--b-card")})`],
      ]))).toEqual([]);
    });
  }
});
