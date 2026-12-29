// Adventure plan: what the LLM planner proposes for one adventure text, kept with stable ids
// (docs/domain-model.md: Setting, SourceDocument, SourceSection, Scene, AssetRequest, SourceRef;
// "Extension point: adventure guidance").
//
// The planner (an LLM) returns a RawPlan. Code then checks every quote against the source text,
// gives every place and item a stable id (kept on re-planning), and decides library reuse.
// Pure functions shared by the server and the browser.

import { textSimilarity, type AssetRequestInput } from "./generation";
import { DEFAULT_MOODS, GAME_STATES, type AmbienceElement, type Asset, type AssetKind, type FxPad, type GameState, type MusicSlot, type Scene, type Soundscape, type Vocals } from "./types";
import { INTENSITIES, MUSIC_MOODS, SOUND_CATEGORIES, isIntensity, isMusicMood, isSoundCategory, type Intensity } from "./categories";

/** library: reuse existing assets; generate: make before play; on_demand: description only, made when needed. */
export type PlanStatus = "library" | "generate" | "on_demand";
export type PlanLayer = "music" | "ambience" | "fx";
export type SectionKind = "place" | "characters" | "rules" | "handout" | "timeline" | "overview" | "other";

export interface AdventureSetting {
  /** Campaign or world name shown with the adventure. */
  name: string;
  /** How it should sound: style direction for music and ambience, any language. */
  sound: string;
  vocals_default: Vocals;
  /** Only ambience parts and sounds the text describes; no guesses. */
  literal_only: boolean;
  /** Reuse matching library assets before generating. */
  reuse_library: boolean;
}

export const DEFAULT_SETTING: AdventureSetting = {
  name: "",
  sound: "",
  vocals_default: "none",
  literal_only: false,
  reuse_library: true,
};

export interface SourceRef {
  /** 1-based page of the source document; 0 when unknown. */
  page: number;
  /** Passage in the source language. Empty when the item is a guess. */
  quote: string;
  /** The quote was found in the source text (whitespace, hyphenation and quote marks ignored). */
  verified: boolean;
}

export interface PlanItem {
  id: string;
  /** Planner's short handle; used to keep ids stable when the planner runs again. */
  key: string;
  layer: PlanLayer;
  /** Music: which state the brief is for. */
  state?: GameState;
  /** Ambience: soundscape (sub-place) the part belongs to. */
  soundscape_id?: string;
  label: string;
  /** English description, used for library matching and as the generation prompt. */
  prompt: string;
  vocals?: Vocals;
  takes?: number;
  /** Ambience only. */
  element?: { type: "continuous" | "occasional"; interval_s?: [number, number]; default_on: boolean; condition?: string };
  /** Ambience and sounds: id from SOUND_CATEGORIES; library matches stay within it. */
  category?: string;
  /** Music: one of MUSIC_MOODS; library matches must carry it. */
  mood?: string;
  /** Music: low, mid or high. */
  intensity?: Intensity;
  /** Sounds only: seconds; undefined lets the model choose. */
  duration_s?: number;
  status: PlanStatus;
  source: SourceRef | null;
  guess: boolean;
  /** Library assets (server ids) that fill this item. */
  asset_ids: string[];
  /** Generation request group on the server while it runs or after it ran. */
  request_group?: string;
  /** The GM changed prompt or status; a re-plan keeps those changes. */
  edited?: boolean;
  /**
   * Music the GM added by hand (own files, library tracks, takes made in play): one such line per
   * place and state. A re-plan keeps it as it is; it is never generated or matched.
   */
  manual?: boolean;
  /** Dropped by a later plan, or taken out by the GM; kept so ids are never reused. */
  removed?: boolean;
  /** The GM took it out: a later plan that proposes it again keeps it out (and it is never generated). */
  removed_by_gm?: boolean;
  /** The GM renamed it: a later plan keeps the GM's label. */
  label_by_gm?: boolean;
  /** A later plan describes the line quite differently from what its files were made for: worth a listen. */
  file_check?: boolean;
}

export interface PlanSoundscape {
  id: string;
  key: string;
  name: string;
}

export interface PlanRoute {
  to: string; // place id
  label: string;
}

export interface PlanPlace {
  id: string;
  key: string;
  name: string;
  summary: string;
  page_from: number;
  page_to: number;
  mood: string;
  /** From the guide's time table; 0 when not given. */
  planned_minutes: number;
  optional: boolean;
  fight: { planned: boolean; reason: string };
  routes: PlanRoute[];
  soundscapes: PlanSoundscape[];
  items: PlanItem[];
  /** What the GM set by hand for the playlist of a state: tracks taken out, the order, shuffle or in order. */
  music?: Partial<Record<GameState, PlaceMusic>>;
  /** Dropped by a later plan, or taken out by the GM; kept so ids are never reused. */
  removed?: boolean;
  /** The GM took the place out (removed its scene): it gets no scene and no sounds, also after planning again, until the GM puts it back. */
  removed_by_gm?: boolean;
  /** Set by the GM: a later plan keeps them. */
  name_by_gm?: boolean;
  mood_by_gm?: boolean;
}

export interface PlaceMusic {
  /** Server asset ids the GM took out of this playlist (also tracks added by hand and removed again). */
  hidden: string[];
  /** Server asset ids in the GM's order; tracks not listed follow in the plan's order. */
  order: string[];
  mode?: "shuffle" | "sequence";
}

export interface PlanSection {
  id: string;
  title: string;
  page_from: number;
  page_to: number;
  kind: SectionKind;
  place_id: string | null;
  /** Full text of the section's pages, kept for later guidance features. */
  text: string;
}

export interface AdventurePlan {
  /** Source language as the planner saw it, e.g. "German". */
  language: string;
  /** "Places, no fixed order" or similar, from the text. */
  structure: string;
  sections: PlanSection[];
  places: PlanPlace[];
  /** Setting-wide fallback music for places without their own fight or success music. */
  defaults: PlanItem[];
  planner: { provider: string; model: string; at: string; usage?: PlannerUsage };
  warnings: string[];
}

export interface PlannerUsage {
  input_tokens: number;
  output_tokens: number;
  /** Rough cost from list prices; null when the model's price is unknown. */
  usd: number | null;
}

// ---------- what the LLM returns ----------

export interface RawSource { quote: string; page: number; guess: boolean }
export interface RawMusic extends RawSource {
  key: string; state: GameState; label: string; prompt: string; vocals: Vocals; takes: number; status: "generate" | "on_demand";
  /** Optional in recordings made before categories existed. */
  mood?: string; intensity?: string;
}
export interface RawAmbience extends RawSource {
  key: string; soundscape_key: string; label: string; prompt: string; type: "continuous" | "occasional";
  interval_min_s: number; interval_max_s: number; default_on: boolean; condition: string; status: "generate" | "on_demand";
  category?: string;
}
export interface RawSound extends RawSource { key: string; label: string; prompt: string; duration_s: number; status: "generate" | "on_demand"; category?: string }
export interface RawPlace {
  key: string; name: string; summary: string; page_from: number; page_to: number; mood: string;
  planned_minutes: number; optional: boolean; fight_planned: boolean; fight_reason: string;
  routes: { to: string; label: string }[];
  soundscapes: { key: string; name: string }[];
  music: RawMusic[];
  ambience: RawAmbience[];
  sounds: RawSound[];
}
export interface RawPlan {
  language: string;
  structure: string;
  sections: { title: string; page_from: number; page_to: number; kind: SectionKind; place_key: string }[];
  places: RawPlace[];
  defaults: { fight: { label: string; prompt: string }; success: { label: string; prompt: string } };
}

export const SECTION_KINDS: SectionKind[] = ["place", "characters", "rules", "handout", "timeline", "overview", "other"];
export const MOODS = Object.keys(DEFAULT_MOODS);

/**
 * JSON schema for RawPlan. No nullable fields: 0 and "" mean "not given".
 * It goes into the prompt as text, and checkRawPlan checks answers against it. It is not sent as a
 * structured-output format: the Anthropic API rejects it there ("The compiled grammar is too large";
 * the nesting of places with their item lists is the cause, not one field), so validation is ours.
 */
export function rawPlanSchema(): Record<string, unknown> {
  const str = { type: "string" };
  const int = { type: "integer" };
  const bool = { type: "boolean" };
  const obj = (props: Record<string, unknown>) => ({ type: "object", properties: props, required: Object.keys(props), additionalProperties: false });
  const arr = (items: unknown) => ({ type: "array", items });
  const status = { type: "string", enum: ["generate", "on_demand"] };
  const src = { quote: str, page: int, guess: bool };
  // A plain string: the prompt lists the ids (soundCategoryList), and an unknown id is dropped when the
  // plan is read (the server then guesses one). 60 ids twice over would only lengthen the prompt.
  const category = str;
  return obj({
    language: str,
    structure: str,
    sections: arr(obj({ title: str, page_from: int, page_to: int, kind: { type: "string", enum: SECTION_KINDS }, place_key: str })),
    places: arr(obj({
      key: str, name: str, summary: str, page_from: int, page_to: int,
      mood: { type: "string", enum: MOODS },
      planned_minutes: int, optional: bool, fight_planned: bool, fight_reason: str,
      routes: arr(obj({ to: str, label: str })),
      soundscapes: arr(obj({ key: str, name: str })),
      music: arr(obj({ key: str, state: { type: "string", enum: GAME_STATES }, label: str, prompt: str, vocals: { type: "string", enum: ["none", "wordless", "lyrics"] }, takes: int,
        mood: { type: "string", enum: [...MUSIC_MOODS] }, intensity: { type: "string", enum: [...INTENSITIES] }, status, ...src })),
      ambience: arr(obj({
        key: str, soundscape_key: str, label: str, prompt: str, type: { type: "string", enum: ["continuous", "occasional"] },
        interval_min_s: int, interval_max_s: int, default_on: bool, condition: str, category, status, ...src,
      })),
      sounds: arr(obj({ key: str, label: str, prompt: str, duration_s: { type: "number" }, category, status, ...src })),
    })),
    defaults: obj({ fight: obj({ label: str, prompt: str }), success: obj({ label: str, prompt: str }) }),
  });
}

/** The sound category ids with labels, one per line, for the planner prompt. */
export function soundCategoryList(): string {
  return SOUND_CATEGORIES.map((c) => `${c.id}: ${c.label}`).join("\n");
}

/**
 * Fields whose enum the plan reader does not need: an unknown or missing value gets a fallback in
 * buildPlan (place mood -> Mystery, music mood -> from the state, intensity and category -> none,
 * section kind -> other). A retry costs a whole second planner call, so these never cause one.
 */
const LENIENT = new Set(["mood", "intensity", "category", "kind"]);

/**
 * Checks a parsed answer against rawPlanSchema(): types, required fields and the enums buildPlan relies
 * on (music state, status, vocals, ambience type). Extra fields are ignored. Returns problems with their
 * path (empty when fine), at most 20.
 */
export function checkRawPlan(x: unknown): string[] {
  const out: string[] = [];
  walk(rawPlanSchema(), x, "plan", "", out);
  if (Array.isArray((x as RawPlan | null)?.places) && !(x as RawPlan).places.length) out.push(NO_PLACES);
  return out.slice(0, 20);
}

type Schema = { type?: string; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema };

function walk(s: Schema, v: unknown, path: string, key: string, out: string[]) {
  if (out.length >= 20) return;
  const lenient = LENIENT.has(key);
  if (v === undefined || v === null) {
    if (!lenient) out.push(`${path} missing`);
    return;
  }
  const t = s.type;
  const ok =
    t === "object" ? typeof v === "object" && !Array.isArray(v)
    : t === "array" ? Array.isArray(v)
    : t === "integer" ? Number.isInteger(v)
    : t === "number" ? typeof v === "number" && Number.isFinite(v)
    : t === "string" || t === "boolean" ? typeof v === t
    : true;
  if (!ok) {
    if (!lenient) out.push(`${path} should be ${t === "integer" ? "an integer" : `a${t === "object" || t === "array" ? "n" : ""} ${t}`}`);
    return;
  }
  if (s.enum && !s.enum.includes(v) && !lenient) out.push(`${path} is ${JSON.stringify(v)}, not one of ${s.enum.join(", ")}`);
  if (t === "object" && s.properties) {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? Object.keys(s.properties)) walk(s.properties[k], o[k], `${path}.${k}`, k, out);
  }
  if (t === "array" && s.items) (v as unknown[]).forEach((item, i) => walk(s.items!, item, `${path}[${i}]`, "", out));
}

const NO_PLACES = "plan.places is empty: every adventure has at least one place";

/** What readRawPlan made of an answer: the plan, or the problems that make it unusable. */
export interface ReadPlan {
  plan: RawPlan | null;
  /** Why the answer cannot be used, for the second attempt and the message to the GM; empty when it can. */
  problems: string[];
  /** What was left out of a usable answer. */
  warnings: string[];
}

/**
 * Reads the planner's answer with patience: an answer is paid for, so what buildPlan can do without
 * gets a default, numbers written as text or with a fraction are read, and a line that makes no
 * sense is left out with a warning instead of costing the whole plan. An answer without places or
 * lines, or with more unreadable lines than readable ones, is not a plan.
 */
export function readRawPlan(x: unknown): ReadPlan {
  type Rec = Record<string, unknown>;
  const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
  const recs = (v: unknown): (Rec | null)[] => (Array.isArray(v) ? v.map(rec) : []);
  const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  const num = (v: unknown): number => { const n = typeof v === "string" && v.trim() ? Number(v) : v; return typeof n === "number" && Number.isFinite(n) ? n : 0; };
  const int = (v: unknown): number => Math.round(num(v));
  const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : d);
  const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

  const top = rec(x);
  if (!top) return { plan: null, problems: ["the answer is not a JSON object"], warnings: [] };
  const warnings: string[] = [];
  const problems: string[] = [];
  let read = 0, lost = 0;

  const places: RawPlace[] = [];
  recs(top.places).forEach((p, pi) => {
    const name = str(p?.name) || str(p?.key);
    if (!p || !name) { warnings.push(`Place ${pi + 1} of the planner's answer could not be read and was left out`); return; }
    const bad: string[] = [];
    /** The lines of one list; `more` gives the fields of its kind, or says what is wrong with the line. */
    const lines = <T>(k: string, more: (r: Rec) => T | string): (RawSource & { key: string; label: string; prompt: string; status: "generate" | "on_demand" } & T)[] =>
      recs(p[k]).flatMap((r, i) => {
        const label = str(r?.label) || str(r?.key);
        const at = `plan.places[${pi}].${k}[${i}]`;
        const own = !r || !label ? "has no label" : !str(r.prompt).trim() ? "has no prompt" : more(r);
        if (typeof own === "string") { lost++; problems.push(`${at} ${own}`); bad.push(label || "no name"); return []; }
        read++;
        return [{
          key: str(r!.key) || slug(label) || `${k}-${i + 1}`, label, prompt: str(r!.prompt), status: r!.status === "on_demand" ? "on_demand" as const : "generate" as const,
          quote: str(r!.quote), page: int(r!.page), guess: bool(r!.guess, false), ...own,
        }];
      });
    const category = (r: Rec) => str(r.category) || undefined;
    const place: RawPlace = {
      key: str(p.key) || slug(name) || `place-${pi + 1}`, name, summary: str(p.summary), page_from: int(p.page_from), page_to: int(p.page_to), mood: str(p.mood),
      planned_minutes: int(p.planned_minutes), optional: bool(p.optional, false), fight_planned: bool(p.fight_planned, false), fight_reason: str(p.fight_reason),
      routes: recs(p.routes).flatMap((r) => (r && str(r.to) ? [{ to: str(r.to), label: str(r.label) }] : [])),
      soundscapes: recs(p.soundscapes).flatMap((s) => { const n = str(s?.name) || str(s?.key); return n ? [{ key: str(s!.key) || slug(n), name: n }] : []; }),
      music: lines("music", (r) => (GAME_STATES.includes(r.state as GameState)
        ? { state: r.state as GameState, takes: int(r.takes) || 2, mood: str(r.mood) || undefined, intensity: str(r.intensity) || undefined,
            vocals: (["none", "wordless", "lyrics"].includes(str(r.vocals)) ? r.vocals : undefined) as Vocals }
        : `has the state ${JSON.stringify(r.state) ?? "(none)"}, not one of ${GAME_STATES.join(", ")}`)),
      ambience: lines("ambience", (r) => {
        const min = int(r.interval_min_s), max = int(r.interval_max_s);
        const type = r.type === "continuous" || r.type === "occasional" ? r.type : r.type === undefined || r.type === null ? (max > 0 ? "occasional" : "continuous") : null;
        return type
          ? { type, soundscape_key: str(r.soundscape_key), interval_min_s: min, interval_max_s: max, default_on: bool(r.default_on, true), condition: str(r.condition), category: category(r) }
          : `has the type ${JSON.stringify(r.type)}, not continuous or occasional`;
      }),
      sounds: lines("sounds", (r) => ({ duration_s: num(r.duration_s), category: category(r) })),
    };
    if (bad.length) warnings.push(`${name}: ${bad.length === 1 ? "1 line" : `${bad.length} lines`} of the planner's answer could not be read and ${bad.length === 1 ? "was" : "were"} left out (${bad.join(", ")})`);
    places.push(place);
  });
  if (!places.length) return { plan: null, problems: [NO_PLACES], warnings };
  if (!read) return { plan: null, problems: [...problems, "no place has any music, ambience or sounds"].slice(0, 20), warnings };
  if (lost > read) return { plan: null, problems: problems.slice(0, 20), warnings };

  const d = rec(top.defaults);
  const def = (k: "fight" | "success", label: string, prompt: string) => { const o = rec(d?.[k]); return { label: str(o?.label).trim() || label, prompt: str(o?.prompt).trim() || prompt }; };
  return {
    plan: {
      language: str(top.language), structure: str(top.structure),
      sections: recs(top.sections).flatMap((s) => (s && str(s.title)
        ? [{ title: str(s.title), page_from: int(s.page_from), page_to: int(s.page_to), kind: (str(s.kind) || "other") as SectionKind, place_key: str(s.place_key) }] : [])),
      places,
      defaults: {
        fight: def("fight", "Fallback fight", "Driving percussion and low strings, tense and propulsive"),
        success: def("success", "Fallback success", "Short warm phrase that rises and resolves on a bright major chord"),
      },
    },
    problems: [], warnings,
  };
}

// ---------- quotes ----------

const QUOTE_CHARS = /["'„“”‚‘’«»‹›`´\u200b\u2060\ufeff]/;
/** Every kind of hyphen and dash. PDF text and the planner's copy of it often use different ones, so none counts. */
const DASH = /[-\u00ad\u2010-\u2015\u2212]/;
/** Those a line end can put into a word. */
const HYPHEN = /[-\u00ad\u2010]/;

/**
 * Normalised form for quote matching plus a map back to positions in the original text (start and
 * end of what each character came from). Ignores case, quote marks, hyphenation at line ends
 * ("begin-\nnen"), other hyphens and dashes and runs of whitespace; an umlaut written as letter plus
 * combining mark (common in PDFs) is the same as the single character, and so is a ligature.
 */
function normalise(text: string): { s: string; map: number[]; end: number[] } {
  let s = "";
  const map: number[] = [], end: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (DASH.test(c)) {
      // soft line-break hyphen: drop it and the following whitespace
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (HYPHEN.test(c) && j > i + 1 && /\n/.test(text.slice(i + 1, j))) i = j - 1;
      continue;
    }
    if (QUOTE_CHARS.test(c)) continue;
    if (/\s/.test(c)) { space = true; continue; }
    if (space && s.length) { s += " "; map.push(i); end.push(i); }
    space = false;
    const from = i;
    while (text.charCodeAt(i + 1) >= 0x300 && /\p{M}/u.test(text[i + 1])) i++;
    if (i > from) c = text.slice(from, i + 1).normalize("NFC");
    else if (c >= "\ufb00" && c <= "\ufb06") c = c.normalize("NFKC");
    c = c.toLowerCase();
    s += c;
    for (let k = 0; k < c.length; k++) { map.push(from); end.push(i + 1); }
  }
  return { s, map, end };
}

/** Position [start, end) of a quote in a text, or null. */
export function locateQuote(text: string, quote: string): [number, number] | null {
  const q = normalise(quote).s.trim();
  if (q.length < 3) return null;
  const t = normalise(text);
  const at = t.s.indexOf(q);
  if (at < 0) return null;
  return [t.map[at], t.end[at + q.length - 1]];
}

/**
 * The pages of one text, normalised once, to look up many quotes: normalising every page for every
 * quote that is not there took seconds on a long book. A quote may run over a page break (page
 * numbers standing alone at a page's edge are skipped) and belongs to the page it starts on.
 */
export function quoteFinder(pages: string[]): (quote: string, hint: number) => number {
  const starts: number[] = [];
  let joined = "";
  for (const p of pages) {
    starts.push(joined.length);
    joined += `${p.replace(/^\s*\d{1,4}[ \t]*\r?\n/, "").replace(/\r?\n[ \t]*\d{1,4}\s*$/, "")}\n`;
  }
  const t = normalise(joined);
  // The same starts in the normalised text.
  const at: number[] = [];
  let k = 0;
  for (const s of starts) { while (k < t.map.length && t.map[k] < s) k++; at.push(k); }
  const pageOf = (pos: number) => { let lo = 0, hi = at.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (at[m] <= pos) lo = m; else hi = m - 1; } return lo + 1; };
  return (quote, hint) => {
    const q = normalise(quote).s.trim();
    if (q.length < 3) return 0;
    const from = (page: number) => { if (page < 1 || page > pages.length) return 0; const pos = t.s.indexOf(q, at[page - 1]); return pos < 0 ? 0 : pageOf(pos); };
    // The page given, then its neighbours, then the first anywhere.
    const here = from(hint);
    if (here && here === hint) return here;
    const before = from(hint - 1);
    if (before && before === hint - 1) return before;
    if (here === hint + 1) return here;
    return from(1);
  };
}

/** Finds the page holding the quote, trying the given page and its neighbours first; 0 when no page does. */
export const findQuotePage = (pages: string[], quote: string, hint: number): number => quoteFinder(pages)(quote, hint);

// ---------- display text ----------

/**
 * Joins the hard-wrapped lines of extracted PDF text into paragraphs: a line that ends a
 * sentence or is clearly shorter than its neighbours ends a paragraph; a hyphen at the line
 * end joins the word.
 */
export function paragraphs(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const lens = lines.filter(Boolean).map((l) => l.length).sort((a, b) => a - b);
  const typical = lens.length ? lens[Math.floor(lens.length * 0.75)] : 60;
  const out: string[] = [];
  let cur = "";
  for (const l of lines) {
    if (!l) { if (cur) out.push(cur); cur = ""; continue; }
    if (!cur) cur = l;
    else if (/[-­]$/.test(cur) && /^\p{Ll}/u.test(l)) cur = cur.replace(/[-­]$/, "") + l;
    else cur += " " + l;
    if (/[.:!?]["“”»]?$/.test(l) && l.length < typical * 0.9 || l.length < typical * 0.55) { out.push(cur); cur = ""; }
  }
  if (cur) out.push(cur);
  return out;
}

// ---------- building a plan with stable ids ----------

export interface PlanContext {
  pages: string[];
  setting: AdventureSetting;
  newId: () => string;
  provider: string;
  model: string;
  usage?: PlannerUsage;
  now?: string;
  /** What reading the answer left out (readRawPlan); shown with the plan's own warnings. */
  notes?: string[];
}

const nk = (s: string) => s.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function ref(r: RawSource, pageOf: (quote: string, hint: number) => number): { source: SourceRef | null; guess: boolean } {
  const quote = (r.quote ?? "").trim();
  if (!quote) return { source: r.page ? { page: r.page, quote: "", verified: false } : null, guess: true };
  const page = pageOf(quote, r.page);
  return { source: { page: page || r.page || 0, quote, verified: page > 0 }, guess: !!r.guess && page === 0 };
}

const clampInt = (v: number, lo: number, hi: number, d: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);

/** Two versions of a line that play the same way: a file made for one can fill the other. */
const sameKind = (a: PlanItem, b: PlanItem) => itemKind(a) === itemKind(b) && (a.layer !== "music" || a.state === b.state);

/** The GM took the line out. (Plans saved before the mark existed: a line removed and edited was.) */
const outByGm = (i: PlanItem) => i.removed_by_gm ?? !!(i.removed && i.edited);

/** The two versions of a line still describe about the same sound, by label or description. */
const alike = (a: PlanItem, b: PlanItem) => nk(a.label) === nk(b.label) || textSimilarity(a.label, b.label) >= 0.3 || textSimilarity(a.prompt, b.prompt) >= 0.2;

/**
 * A new version of a line with what belongs to it whatever the planner says: its id, its files and
 * what the GM changed by hand. The one place that decides this, for a place's lines and the
 * fallback music, for planning again and for going back to the previous plan.
 */
export function carryOver(old: PlanItem, next: PlanItem): PlanItem {
  const item: PlanItem = { ...next, id: old.id };
  // A file made as a steady bed is no single bark: files, and a description the GM wrote, stay with their kind.
  if (sameKind(old, next)) {
    item.asset_ids = old.asset_ids;
    item.request_group = old.request_group;
    if (old.edited) {
      Object.assign(item, { prompt: old.prompt, status: old.status, edited: true });
      for (const k of ["category", "mood", "intensity"] as const) if (old[k]) (item as unknown as Record<string, unknown>)[k] = old[k];
    }
    else if (old.status === "library" && old.asset_ids.length) item.status = "library";
    // A line with its files keeps being played: a later plan may not hide paid audio as "on demand".
    else if (old.asset_ids.length && old.status !== "on_demand" && item.status === "on_demand") item.status = old.status;
    if (old.asset_ids.length && (old.file_check || (!old.edited && !alike(old, next)))) item.file_check = true;
  }
  // What the GM did by hand stays: a line taken out stays out (and is not generated), a label stays.
  if (outByGm(old)) Object.assign(item, { removed: true, removed_by_gm: true, edited: true });
  if (old.label_by_gm) Object.assign(item, { label: old.label, label_by_gm: true });
  return item;
}

/**
 * Turns the planner's answer into an AdventurePlan. With a previous plan, places and items
 * that are the same thing (same key, or same name/label) keep their ids, assets and the GM's
 * edits; the rest of the previous plan stays, marked removed.
 */
export function buildPlan(raw: RawPlan, ctx: PlanContext, prev?: AdventurePlan): AdventurePlan {
  const warnings: string[] = [...(ctx.notes ?? [])];
  const pages = ctx.pages;
  const pageOf = quoteFinder(pages);
  const prevPlaces = prev?.places ?? [];
  const usedPlace = new Set<string>();
  const placeIdByKey = new Map<string, string>();

  /**
   * Pairs new entries with previous ones: every key match first, then names among what is left.
   * Deciding per entry in order would let an entry matched by name take the record (id, files,
   * the GM's edits) that a later entry holds by key. `fits` can refuse a pair.
   */
  const pairPrev = <T extends { key: string; id: string }, N>(list: T[], used: Set<string>, next: N[], key: (n: N) => string, name: (t: T) => string, want: (n: N) => string, fits: (t: T, n: N) => boolean = () => true): (T | undefined)[] => {
    const out: (T | undefined)[] = next.map((n) => {
      const hit = list.find((x) => !used.has(x.id) && x.key === key(n) && fits(x, n));
      if (hit) used.add(hit.id);
      return hit;
    });
    next.forEach((n, i) => {
      if (out[i]) return;
      const hit = list.find((x) => !used.has(x.id) && nk(name(x)) === nk(want(n)) && fits(x, n));
      if (hit) { used.add(hit.id); out[i] = hit; }
    });
    return out;
  };

  // pass 1: ids for places, so routes can point at them. Each place has its own id even when the
  // planner gave two places one key; a route to a repeated key goes to the first of them.
  const placeOld = pairPrev(prevPlaces, usedPlace, raw.places, (p) => p.key, (x) => x.name, (p) => p.name);
  const placeIds = raw.places.map((_p, pi) => placeOld[pi]?.id ?? ctx.newId());
  raw.places.forEach((p, pi) => { if (!placeIdByKey.has(p.key)) placeIdByKey.set(p.key, placeIds[pi]); });

  const places: PlanPlace[] = raw.places.map((p, pi) => {
    const old = placeOld[pi];
    const id = placeIds[pi];
    const rawScapes = p.soundscapes.length ? p.soundscapes : [{ key: `${p.key}-main`, name: p.name }];
    const oldScapes = pairPrev(old?.soundscapes ?? [], new Set(), rawScapes, (s) => s.key, (x) => x.name, (s) => s.name);
    const soundscapes: PlanSoundscape[] = rawScapes.map((s, i) => ({ id: oldScapes[i]?.id ?? ctx.newId(), key: s.key, name: s.name }));
    const scapeId = (k: string) => soundscapes.find((s) => s.key === k)?.id ?? soundscapes[0].id;

    // Music added by hand is not the planner's: it never matches a planned line and stays as it is.
    const oldItems = (old?.items ?? []).filter((x) => !x.manual);
    const usedItem = new Set<string>();
    const strict = ctx.setting.literal_only;
    /** A line as the planner gives it, before anything of the previous plan. */
    const fresh = (layer: PlanLayer, r: RawSource & { key: string; label: string; prompt: string; status: "generate" | "on_demand" }, extra: Partial<PlanItem>): PlanItem => {
      const { source, guess } = ref(r, pageOf);
      // Only what the text describes: a passage that is not in the text proves nothing, so the line is
      // not made on its own. It stays in the plan, since a good quote can also fail on a badly read PDF.
      const unproven = strict && layer !== "music" && !guess && !source?.verified;
      return { id: "", key: r.key, layer, label: r.label.trim(), prompt: r.prompt.trim(), status: unproven ? "on_demand" : r.status, source, guess, asset_ids: [], ...extra };
    };
    /**
     * The lines of one layer, each with its previous version's record. A line that now plays another
     * way (a bed that became a single sound) is a new line, unless the GM had taken the old one out:
     * then it stays out. The old one is kept as removed, with its files.
     */
    const layerItems = (next: PlanItem[]): PlanItem[] =>
      pairPrev(oldItems.filter((x) => x.layer === next[0]?.layer), usedItem, next, (n) => n.key, (x) => x.label, (n) => n.label, (o, n) => sameKind(o, n) || outByGm(o))
        .map((o, i) => (o ? carryOver(o, next[i]) : { ...next[i], id: ctx.newId() }));

    let items: PlanItem[] = [
      ...layerItems(p.music.map((m) => fresh("music", m, {
        state: m.state, vocals: m.vocals ?? ctx.setting.vocals_default, takes: clampInt(m.takes, 1, 6, 2),
        mood: isMusicMood(m.mood) ? m.mood : stateMood(m.state, p.mood),
        intensity: isIntensity(m.intensity) ? m.intensity : undefined,
      }))),
      ...layerItems(p.ambience.map((a) => fresh("ambience", a, {
        soundscape_id: scapeId(a.soundscape_key),
        category: isSoundCategory(a.category) ? a.category : undefined,
        element: {
          type: a.type, default_on: a.default_on, condition: a.condition?.trim() || undefined,
          interval_s: a.type === "occasional" ? orderPair(clampInt(a.interval_min_s, 1, 600, 8), clampInt(a.interval_max_s, 1, 900, 20)) : undefined,
        },
      }))),
      ...layerItems(p.sounds.map((s) => fresh("fx", s, { category: isSoundCategory(s.category) ? s.category : undefined, duration_s: s.duration_s > 0 ? Math.min(30, Math.max(0.5, s.duration_s)) : undefined }))),
    ];
    for (const o of oldItems) {
      const now = !usedItem.has(o.id) && !o.removed && (o.asset_ids.length || o.edited) ? items.find((n) => n.layer === o.layer && n.key === o.key && !sameKind(o, n)) : undefined;
      if (now) warnings.push(`${p.name}: “${o.label}” is now planned as another kind of line (“${now.label}”); its files and your changes stay with the old line, which is out of the plan`);
    }
    if (ctx.setting.literal_only) {
      const before = items.length;
      const guessed = items.filter((i) => i.layer !== "music" && i.guess);
      items = items.filter((i) => i.layer === "music" || !i.guess);
      if (items.length < before) warnings.push(`${p.name}: ${before - items.length} guessed parts left out (only what the text describes)`);
      const unproven = old?.removed_by_gm ? [] : items.filter((i) => i.layer !== "music" && !i.removed && !i.edited && i.status === "on_demand" && i.source?.quote && !i.source.verified);
      if (unproven.length) warnings.push(`${p.name}: ${unproven.length === 1 ? "1 line quotes a passage" : `${unproven.length} lines quote passages`} not found in the text, kept only on demand: ${unproven.map((i) => `“${i.label}”`).join(", ")}`);
      // A guessed line of an earlier plan is kept as removed, with its id and files, not erased.
      const known = new Set(oldItems.map((x) => x.id));
      for (const g of guessed) if (known.has(g.id)) items.push({ ...g, removed: true, removed_by_gm: g.removed_by_gm ?? false });
    }
    // A line the planner no longer proposes is kept as removed, and says who removed it: without
    // the mark, "removed and edited" would later read as taken out by the GM (the rule for old
    // plans, outByGm), and a line the GM only edited would stay out when the planner proposes it again.
    for (const o of oldItems) if (!usedItem.has(o.id)) items.push({ ...o, removed: true, removed_by_gm: outByGm(o) });
    items.push(...(old?.items ?? []).filter((x) => x.manual));

    return {
      id, key: p.key,
      // A name or mood the GM set stays.
      name: old?.name_by_gm ? old.name : p.name.trim(), summary: p.summary.trim(),
      page_from: clampInt(p.page_from, 0, pages.length, 0), page_to: clampInt(Math.max(p.page_to, p.page_from), 0, pages.length, 0),
      mood: old?.mood_by_gm ? old.mood : MOODS.includes(p.mood) ? p.mood : "Mystery",
      ...(old?.name_by_gm ? { name_by_gm: true } : {}), ...(old?.mood_by_gm ? { mood_by_gm: true } : {}),
      planned_minutes: clampInt(p.planned_minutes, 0, 600, 0), optional: !!p.optional,
      fight: { planned: !!p.fight_planned, reason: p.fight_reason.trim() },
      routes: p.routes.map((r) => ({ to: placeIdByKey.get(r.to) ?? "", label: r.label.trim() })).filter((r) => r.to && r.to !== id),
      soundscapes, items,
      ...(old?.music ? { music: old.music } : {}),
      ...(old?.removed_by_gm ? { removed: true, removed_by_gm: true } : {}),
    };
  });
  for (const o of prevPlaces) if (!usedPlace.has(o.id)) places.push({ ...o, removed: true });

  const unverified = places.filter((p) => !p.removed).flatMap((p) => p.items).filter((i) => !i.removed && i.source?.quote && !i.source.verified).length;
  if (unverified) warnings.push(`${unverified} quoted passages were not found word for word in the text`);

  const rawDefaults = [{ state: "fight" as const, ...raw.defaults.fight }, { state: "success" as const, ...raw.defaults.success }];
  const oldDefaults = pairPrev(prev?.defaults ?? [], new Set(), rawDefaults, (d) => `default-${d.state}`, (x) => x.label, (d) => d.label, (o, d) => o.state === d.state);
  const defaults = rawDefaults.map((d, i): PlanItem => {
    const next: PlanItem = {
      id: "", key: `default-${d.state}`, layer: "music", state: d.state, label: d.label.trim(), prompt: d.prompt.trim(),
      vocals: ctx.setting.vocals_default, takes: d.state === "fight" ? 2 : 1, mood: stateMood(d.state, ""), status: "generate", source: null, guess: false, asset_ids: [],
    };
    const o = oldDefaults[i];
    return o ? carryOver(o, next) : { ...next, id: ctx.newId() };
  });

  const prevSections = prev?.sections ?? [];
  const usedSec = new Set<string>();
  const sections: PlanSection[] = raw.sections.map((s) => {
    const from = clampInt(s.page_from, 1, pages.length || 1, 1);
    const to = clampInt(Math.max(s.page_to, s.page_from), from, pages.length || 1, from);
    const o = prevSections.find((x) => !usedSec.has(x.id) && nk(x.title) === nk(s.title));
    if (o) usedSec.add(o.id);
    return {
      id: o?.id ?? ctx.newId(), title: s.title.trim(), page_from: from, page_to: to,
      kind: SECTION_KINDS.includes(s.kind) ? s.kind : "other",
      place_id: s.place_key ? placeIdByKey.get(s.place_key) ?? null : null,
      text: pages.slice(from - 1, to).join("\n\n"),
    };
  });

  return {
    language: raw.language, structure: raw.structure, sections, places, defaults,
    planner: { provider: ctx.provider, model: ctx.model, at: ctx.now ?? new Date().toISOString(), usage: ctx.usage },
    warnings,
  };
}

/**
 * The previous plan again, with what happened since the new one: files made or found meanwhile, the
 * GM's changes and the music added by hand. What only the new plan had is kept as removed, so
 * no id and no file is lost, and going forward again works the same way.
 */
export function restorePlan(previous: AdventurePlan, current: AdventurePlan): AdventurePlan {
  const out = JSON.parse(JSON.stringify(previous)) as AdventurePlan;
  const cur = JSON.parse(JSON.stringify(current)) as AdventurePlan;
  const back = (i: PlanItem, c: PlanItem | undefined): PlanItem => {
    if (!c) return i;
    const { file_check: _new, ...now } = c; // the doubt was about the new description
    const { removed_by_gm: was, ...then } = i;
    if (was) delete then.removed;
    return { ...carryOver(now, then), ...(i.file_check ? { file_check: true } : {}) };
  };
  const drop = (i: PlanItem): PlanItem => ({ ...i, removed: true, removed_by_gm: outByGm(i) });
  for (const p of out.places) {
    const c = cur.places.find((x) => x.id === p.id);
    if (!c) continue;
    if (c.name_by_gm) Object.assign(p, { name: c.name, name_by_gm: true });
    if (c.mood_by_gm) Object.assign(p, { mood: c.mood, mood_by_gm: true });
    if (c.music) p.music = c.music;
    if (c.removed_by_gm) Object.assign(p, { removed: true, removed_by_gm: true });
    else if (p.removed_by_gm) { delete p.removed; delete p.removed_by_gm; }
    const ids = new Set(p.items.map((i) => i.id));
    p.items = [
      ...p.items.filter((i) => !i.manual).map((i) => back(i, c.items.find((x) => x.id === i.id))),
      ...c.items.filter((i) => !i.manual && !ids.has(i.id)).map(drop),
      ...c.items.filter((i) => i.manual),
    ];
  }
  const had = new Set(out.places.map((p) => p.id));
  out.places.push(...cur.places.filter((p) => !had.has(p.id)).map((p) => ({ ...p, removed: true })));
  out.defaults = out.defaults.map((d) => back(d, cur.defaults.find((x) => x.id === d.id)));
  return out;
}

export interface PlanChanges { places_added: string[]; places_dropped: string[]; lines_added: number; lines_dropped: number }

/** What a new plan changed against the previous one, for the GM: places by name, lines counted within the places both have. */
export function planChanges(previous: AdventurePlan, current: AdventurePlan): PlanChanges {
  const live = (p: AdventurePlan) => p.places.filter((x) => !x.removed);
  const was = live(previous), now = live(current);
  const lines = (p: PlanPlace) => activeItems(p).filter((i) => !i.manual).map((i) => i.id);
  let lines_added = 0, lines_dropped = 0;
  for (const p of now) {
    const o = was.find((x) => x.id === p.id);
    if (!o) continue;
    const a = new Set(lines(o)), b = new Set(lines(p));
    lines_added += [...b].filter((id) => !a.has(id)).length;
    lines_dropped += [...a].filter((id) => !b.has(id)).length;
  }
  return {
    places_added: now.filter((p) => !was.some((x) => x.id === p.id)).map((p) => p.name),
    // A place the GM took out is not the planner's change.
    places_dropped: was.filter((p) => !now.some((x) => x.id === p.id) && !current.places.find((x) => x.id === p.id)?.removed_by_gm).map((p) => p.name),
    lines_added, lines_dropped,
  };
}

/**
 * Notes in the plan which places the GM took out: their scene was in the scenes saved before and is
 * not in those saved now. A scene that is there again (put back, or kept because another device had
 * changed it) takes the mark away. Returns whether the plan changed.
 */
export function noteRemovedPlaces(plan: AdventurePlan, before: string[], now: string[]): boolean {
  const had = new Set(before), has = new Set(now);
  let changed = false;
  for (const p of plan.places) {
    if (had.has(p.id) && !has.has(p.id) && !p.removed_by_gm) { p.removed = p.removed_by_gm = true; changed = true; }
    else if (has.has(p.id) && p.removed_by_gm) { bringBackPlace(p); changed = true; }
  }
  return changed;
}

/** Puts a place the GM took out back into the plan. */
export function bringBackPlace(p: PlanPlace): void {
  if (!p.removed_by_gm) return;
  delete p.removed;
  delete p.removed_by_gm;
}

/** Music mood when the planner gave none: fight and success have their own, normal follows the place. */
function stateMood(state: GameState, placeMood: string): string {
  if (state === "fight") return "Danger";
  if (state === "success") return "Triumphant";
  return isMusicMood(placeMood) ? placeMood : "Mystery";
}

const orderPair = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a]);

// ---------- items as asset requests ----------

export function itemKind(i: PlanItem): AssetKind {
  if (i.layer === "music") return i.state === "success" ? "stinger" : "music";
  if (i.layer === "ambience") return i.element?.type === "occasional" ? "ambience_spot" : "ambience_bed";
  return "fx";
}

/** The request the library server matches and generates for a plan item. */
export function itemRequest(i: PlanItem, place: Pick<PlanPlace, "key" | "mood"> | null, setting: AdventureSetting): AssetRequestInput {
  const kind = itemKind(i);
  const tags = [place ? `place:${place.key}` : "", place ? `mood:${place.mood.toLowerCase()}` : ""].filter(Boolean);
  return {
    kind: i.layer === "music" ? "music" : kind,
    state: i.layer === "music" ? i.state : undefined,
    description: i.prompt,
    // The files are named after the line ("Dusty mill"), not after its prompt.
    name: i.layer === "music" ? i.label : undefined,
    tags,
    vocals: i.layer === "music" ? i.vocals ?? setting.vocals_default : undefined,
    takes: i.layer === "music" ? i.takes : undefined,
    duration_s: i.layer === "fx" ? i.duration_s : undefined,
    // Music filters by mood and intensity; sounds and ambience by category (the server guesses one when absent).
    mood: i.layer === "music" ? i.mood : undefined,
    intensity: i.layer === "music" ? i.intensity : undefined,
    category: i.layer === "music" ? undefined : i.category,
    policy: setting.reuse_library ? "auto" : "generate",
  };
}

/** Items that must be local before play. */
export const neededItems = (plan: AdventurePlan): PlanItem[] =>
  [...plan.places.filter((p) => !p.removed).flatMap((p) => p.items), ...plan.defaults].filter((i) => !i.removed && i.status !== "on_demand");

export const activeItems = (p: PlanPlace) => p.items.filter((i) => !i.removed);

// ---------- a place's playlist ----------

/**
 * The music lines the plan itself brings for a state: the place's own (not those added by hand),
 * or the adventure's defaults when the place has none with files (fight and success only).
 * `filled` says which files of a line count (the browser: those stored locally).
 */
function planMusicLines(plan: AdventurePlan, p: PlanPlace, state: GameState, filled: (i: PlanItem) => string[]): PlanItem[] {
  const own = activeItems(p).filter((i) => i.layer === "music" && i.state === state && !i.manual);
  return own.some((i) => filled(i).length) || state === "normal" ? own : plan.defaults.filter((d) => d.state === state && !d.removed);
}

const usableIds = (i: PlanItem) => (i.removed || i.status === "on_demand" ? [] : i.asset_ids);

/**
 * Server asset ids of a place's playlist for a state, as it plays: the plan's music, then the
 * tracks added by hand, without what the GM took out, in the GM's order (unlisted tracks follow).
 */
export function playlistIds(plan: AdventurePlan, p: PlanPlace, state: GameState, filled: (i: PlanItem) => string[] = usableIds): string[] {
  const byHand = activeItems(p).filter((i) => i.layer === "music" && i.state === state && i.manual);
  const m = p.music?.[state];
  const hidden = new Set(m?.hidden ?? []);
  const ids = [...new Set([...planMusicLines(plan, p, state, filled), ...byHand].flatMap(filled))].filter((id) => !hidden.has(id));
  const at = new Map((m?.order ?? []).map((id, k) => [id, k]));
  return ids.map((id, k) => ({ id, k })).sort((a, b) => (at.get(a.id) ?? 1e9 + a.k) - (at.get(b.id) ?? 1e9 + b.k)).map((x) => x.id);
}

export interface PlaylistChange {
  /** Put these tracks into the playlist (also brings back a track taken out before). */
  add?: string[];
  /** Like add, but leaves out what the GM took out: for a browser handing in what it still holds. */
  adopt?: string[];
  remove?: string[];
  /** The whole order as the GM sees it. */
  order?: string[];
  mode?: "shuffle" | "sequence";
}

/** Applies a change the GM made to a place's playlist. Ids are server asset ids. */
export function changePlaylist(plan: AdventurePlan, p: PlanPlace, state: GameState, ch: PlaylistChange, newId: () => string): void {
  const m = ((p.music ??= {})[state] ??= { hidden: [], order: [] });
  const fromPlan = new Set(planMusicLines(plan, p, state, usableIds).flatMap(usableIds));
  let line = p.items.find((i) => i.layer === "music" && i.state === state && i.manual);
  const put = (id: string, bringBack: boolean) => {
    if (m.hidden.includes(id)) { if (!bringBack) return; m.hidden = m.hidden.filter((x) => x !== id); }
    if (fromPlan.has(id)) return;
    if (!line) {
      line = {
        id: newId(), key: `own-${state}`, layer: "music", state, label: "Added by hand", prompt: "Music added by hand",
        status: "library", source: null, guess: false, asset_ids: [], manual: true, edited: true,
      };
      p.items.push(line);
    }
    if (!line.asset_ids.includes(id)) line.asset_ids.push(id);
  };
  for (const id of ch.add ?? []) put(id, true);
  for (const id of ch.adopt ?? []) put(id, false);
  for (const id of ch.remove ?? []) {
    if (line) line.asset_ids = line.asset_ids.filter((x) => x !== id);
    if (!m.hidden.includes(id)) m.hidden.push(id);
    m.order = m.order.filter((x) => x !== id);
  }
  // A line without tracks must not look like something to generate.
  if (line) line.removed = !line.asset_ids.length;
  if (ch.order) m.order = [...new Set(ch.order)];
  if (ch.mode === "shuffle" || ch.mode === "sequence") m.mode = ch.mode;
}

// ---------- plan -> live scenes ----------

/**
 * Scenes for the live screen. `local` maps a server asset id to the browser's local asset
 * (undefined when not downloaded). Places without their own fight or success music use the
 * plan's defaults. On-demand items are left out: they cost nothing until generated.
 */
export function buildScenes(plan: AdventurePlan, local: (serverId: string) => Asset | undefined): Scene[] {
  const assetsOf = (i: PlanItem) => (i.removed || i.status === "on_demand" ? [] : i.asset_ids.map(local).filter((a): a is Asset => !!a));
  const localIds = (i: PlanItem) => (i.removed || i.status === "on_demand" ? [] : i.asset_ids.filter((id) => local(id)));
  const live = new Set(plan.places.filter((p) => !p.removed).map((p) => p.id));
  return plan.places.filter((p) => live.has(p.id)).map((p): Scene => {
    const items = activeItems(p);
    const slots: MusicSlot[] = GAME_STATES.map((state) => {
      const all = playlistIds(plan, p, state, localIds).map(local).filter((a): a is Asset => !!a);
      const opener = all.find((a) => a.role === "opener");
      return { state, pins: all.filter((a) => a.role !== "opener").map((a) => a.id), mode: p.music?.[state]?.mode ?? "shuffle", opener: opener?.id ?? null };
    });
    const soundscapes: Soundscape[] = p.soundscapes.map((s) => ({
      id: s.id, name: s.name,
      elements: items.filter((i) => i.layer === "ambience" && i.soundscape_id === s.id).map((i): AmbienceElement => ({
        id: i.id, label: i.label, type: i.element?.type ?? "continuous", assets: assetsOf(i).map((a) => a.id),
        default_on: i.element?.default_on ?? true, level: i.element?.type === "occasional" ? 0.7 : 0.8,
        interval_s: i.element?.interval_s, pan_range: i.element?.type === "occasional" ? 0.6 : undefined,
        condition: i.element?.condition,
      })).filter((e) => e.assets.length),
    })).filter((s) => s.elements.length);
    const fx = items.filter((i) => i.layer === "fx").map((i) => ({ i, a: assetsOf(i)[0] })).filter((x) => x.a);
    // Keys 1 to 8 first, then any further sounds (played by click on the live screen).
    const pads: FxPad[] = Array.from({ length: Math.max(8, fx.length) }, (_, k) => ({ key: k + 1, label: fx[k]?.i.label ?? "", asset_id: fx[k]?.a.id ?? null }));
    return {
      id: p.id, name: p.name, summary: p.summary, default_mood: p.mood, slots,
      soundscapes: soundscapes.length ? soundscapes : [{ id: `${p.id}-amb`, name: "Ambience", elements: [] }],
      pads,
      routes: p.routes.map((r) => r.to).filter((id) => live.has(id)),
    };
  });
}

/**
 * A name for an adventure that came as pasted text: its first line (a heading without its marks),
 * cut at a word after about 60 characters. Before, every pasted adventure was called "pasted".
 */
export function titleFromText(text: string, fallback = "Pasted adventure"): string {
  const line = text.split(/\r?\n/).map((l) => l.replace(/^[#>\s*_=-]+/, "").replace(/[*_#\s]+$/, "").trim()).find((l) => /[\p{L}\p{N}]/u.test(l));
  if (!line) return fallback;
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 30)).replace(/[\s,;:·–-]+$/, "")}…`;
}
