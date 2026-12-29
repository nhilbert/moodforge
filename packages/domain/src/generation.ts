// Asset requests, match before generate, generation prompts and cost estimates
// (docs/domain-model.md: AssetRequest, "Match before generate", "FX on demand").
// Pure functions shared by the library server and the browser.
//
// Defaults follow the ElevenLabs listening test of 2026-12-01: fight music is a short
// crescendo opener plus a steadier, quieter bed; music comes as several shorter takes per
// slot rather than one long track, so a slot can rotate without audible repetition.

import type { Asset, AssetKind, GameState, Vocals } from "./types";
import { splitNegation, tokens } from "./text";
import { guessCategory, isIntensity, isMusicMood, isSoundCategory, type Intensity } from "./categories";

export type RequestPolicy = "auto" | "match_only" | "generate";

/** What a client asks for. One input can expand into several specs (fight: opener + bed). */
export interface AssetRequestInput {
  kind: AssetKind;
  /** English description of the sound; used for matching and as the default prompt. */
  description: string;
  tags?: string[];
  /** Tags that rule a library asset out; also turned into "No x." in music prompts. */
  exclude?: string[];
  vocals?: Vocals;
  /** Music only: expands fight into opener + bed and success into a stinger. */
  state?: GameState;
  duration_s?: number;
  loop?: boolean;
  /** Distinct assets wanted. Library matches count towards it. */
  takes?: number;
  /** Replaces the description as the base of the generation prompt. */
  prompt?: string;
  /** Short name for the files made (a plan line's label, "Dusty mill"); without one they are named after the description. */
  name?: string;
  /** auto: reuse matches, generate the rest; match_only: never generate; generate: ignore the library. */
  policy?: RequestPolicy;
  /** Sound effects and ambience: category id (SOUND_CATEGORIES); guessed from the description when absent. */
  category?: string;
  /** Music: one of MUSIC_MOODS; library matches must carry it. */
  mood?: string;
  intensity?: Intensity;
}

/** A fully resolved request for one kind of asset. */
export interface RequestSpec {
  kind: AssetKind;
  role?: "opener" | "bed";
  description: string;
  tags: string[];
  exclude: string[];
  vocals: Vocals;
  duration_s?: number;
  loop: boolean;
  takes: number;
  prompt: string;
  /** Short name for the files made; absent: named after the description. */
  name?: string;
  policy: RequestPolicy;
  category?: string;
  mood?: string;
  intensity?: Intensity;
}

/** Starting values; tune by ear. Lengths in seconds. */
export const REQUEST_DEFAULTS = {
  /** Music lengths here are the fallback; the GM sets them per state (MusicLengths, settings page). */
  music: { duration_s: 240, takes: 3 },
  fight_opener: { duration_s: 15, takes: 1 },
  fight_bed: { duration_s: 240, takes: 3 },
  stinger: { duration_s: 8, takes: 1 },
  success_stinger: { duration_s: 30, takes: 2 },
  /** ElevenLabs sound effects are capped at 30 s; two beds alternate so the loop is not heard. */
  ambience_bed: { duration_s: 30, takes: 2 },
  ambience_spot: { duration_s: 3, takes: 3 },
  /** Undefined duration: the model picks the length. */
  fx: { duration_s: undefined as number | undefined, takes: 1 },
} as const;

export const MAX_TAKES = 6;
export const SFX_MAX_S = 30;
export const SFX_MIN_S = 0.5;
export const MUSIC_MIN_S = 10;
export const MUSIC_MAX_S = 300;

const isMusic = (k: AssetKind) => k === "music" || k === "stinger";

/** Length of one music take per state, in seconds (settings page). The fight opener stays 15 s. */
export interface MusicLengths { normal_s: number; fight_s: number; success_s: number }
export const DEFAULT_MUSIC_LENGTHS: MusicLengths = {
  normal_s: REQUEST_DEFAULTS.music.duration_s,
  fight_s: REQUEST_DEFAULTS.fight_bed.duration_s,
  success_s: REQUEST_DEFAULTS.success_stinger.duration_s,
};

export function expandRequest(input: AssetRequestInput, lengths: MusicLengths = DEFAULT_MUSIC_LENGTHS): RequestSpec[] {
  const base = {
    description: input.description.trim(),
    tags: dedupe(input.tags ?? []),
    exclude: dedupe(input.exclude ?? []),
    vocals: isMusic(input.kind) ? input.vocals ?? "none" : ("none" as Vocals),
    policy: input.policy ?? "auto",
    ...(input.name?.trim() ? { name: input.name.trim().slice(0, 80) } : {}),
    ...(isMusic(input.kind)
      ? { mood: isMusicMood(input.mood) ? input.mood : undefined, intensity: isIntensity(input.intensity) ? input.intensity : undefined }
      : { category: isSoundCategory(input.category) ? input.category : guessCategory(splitNegation(input.description).positive, input.kind) }),
  };
  const make = (kind: AssetKind, d: { duration_s?: number; takes: number }, extra: Partial<RequestSpec> = {}): RequestSpec => {
    const spec: RequestSpec = {
      ...base,
      kind,
      duration_s: input.duration_s ?? (isMusic(kind) ? undefined : lengthInText(input.description)) ?? d.duration_s,
      takes: clamp(Math.round(input.takes ?? d.takes), 1, MAX_TAKES),
      loop: kind === "ambience_bed" ? true : !!input.loop,
      prompt: "",
      ...extra,
    };
    if (spec.duration_s !== undefined) spec.duration_s = clampDuration(kind, spec.duration_s);
    spec.prompt = (input.prompt?.trim() || base.description);
    return spec;
  };
  const withState = (s: GameState) => dedupe([...base.tags.filter((t) => !t.startsWith("state:")), `state:${s}`]);

  if (input.kind === "music" && input.state === "fight") {
    const tags = withState("fight");
    return [
      // The opener is one take; the takes count applies to the bed that carries the fight.
      make("music", REQUEST_DEFAULTS.fight_opener, { role: "opener", tags, takes: 1, duration_s: REQUEST_DEFAULTS.fight_opener.duration_s, intensity: "high" }),
      make("music", { ...REQUEST_DEFAULTS.fight_bed, duration_s: lengths.fight_s }, { role: "bed", tags, intensity: isIntensity(input.intensity) ? input.intensity : "mid" }),
    ];
  }
  if (input.kind === "music" && input.state === "success") {
    return [make("stinger", { ...REQUEST_DEFAULTS.success_stinger, duration_s: lengths.success_s }, { tags: withState("success") })];
  }
  if (input.kind === "music") {
    return [make("music", { ...REQUEST_DEFAULTS.music, duration_s: lengths.normal_s }, input.state ? { tags: withState(input.state) } : {})];
  }
  return [make(input.kind, REQUEST_DEFAULTS[input.kind])];
}

/**
 * A sound's length written in its description ("6 s", "4.5 sec", "10 seconds", "3 Sekunden"), so a
 * length can be asked for where there is no length field (Find a sound on the live screen).
 * A decade is no length ("1920s car horn", "80s synth"): written together with the s, only what a
 * sound can last counts.
 */
export function lengthInText(text: string): number | undefined {
  for (const m of text.matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)?)(\s*)(s|sec|secs|second|seconds|sek|sekunde|sekunden)\b/gi)) {
    const n = Number(m[1].replace(",", "."));
    if (!(n > 0) || n >= 1000 || (!m[2] && m[3].toLowerCase() === "s" && n > SFX_MAX_S)) continue;
    return n;
  }
  return undefined;
}

function clampDuration(kind: AssetKind, s: number): number {
  return isMusic(kind) ? clamp(s, MUSIC_MIN_S, MUSIC_MAX_S) : clamp(s, SFX_MIN_S, SFX_MAX_S);
}

// ---------- prompts ----------

/** Variation lines for takes after the first, so takes of one request differ audibly. */
export const TAKE_VARIATIONS = [
  "Use a different lead instrument than usual for this style.",
  "Sparser arrangement with more space between phrases.",
  "Slightly different harmonic colour, same atmosphere.",
  "Different rhythmic figure, same tempo range.",
  "Warmer, lower register.",
];

/** Generation prompt for one take (0-based). Music gets guidance for use at the table. */
export function generationPrompt(spec: RequestSpec, take = 0): string {
  const parts = [sentence(spec.prompt)];
  if (isMusic(spec.kind)) {
    const len = spec.duration_s ? Math.round(spec.duration_s) : undefined;
    if (spec.vocals === "wordless") parts.push("Wordless choir, vowels only, no lyrics, no intelligible words.");
    if (spec.vocals === "lyrics") parts.push("With sung lyrics.");
    if (spec.role === "opener")
      parts.push(`Short opening of a fight: starts at once, rises in a fast crescendo over about ${len ?? 15} seconds and ends on a strong hit.`);
    else if (spec.role === "bed")
      parts.push("Steady driving rhythm at a consistent, moderate intensity. No build-up, no crescendo, no big climax. Leaves room for speech.");
    else if (spec.kind === "stinger")
      parts.push(`Short cue that resolves and ends cleanly within ${len ?? 8} seconds.`);
    else
      parts.push("Background score for a tabletop role-playing scene: consistent level, no sudden loud passages, leaves room for speech.");
    for (const t of spec.exclude) parts.push(`No ${tagValue(t)}.`);
    if (take > 0) parts.push(TAKE_VARIATIONS[(take - 1) % TAKE_VARIATIONS.length]);
  } else if (spec.kind === "ambience_bed") {
    parts.push("Continuous background ambience with an even density, no single prominent events.");
  } else if (spec.kind === "ambience_spot") {
    parts.push("One single short sound, isolated, no background.");
  }
  return parts.join(" ");
}

// ---------- cost ----------

export interface CreditRates {
  /** Measured 2026-12-01: about 11 credits per second, loop or not (samples/LISTENING-GUIDE.md). */
  sfx_per_s: number;
  /** Not published per minute and not returned by the API; configurable estimate. */
  music_per_min: number;
  /** Length assumed for sound effects without a set duration. */
  sfx_default_s: number;
}

export const DEFAULT_RATES: CreditRates = { sfx_per_s: 11.2, music_per_min: 1600, sfx_default_s: 5 };

/** Estimated credits for one take of a spec. */
export function estimateTakeCredits(spec: Pick<RequestSpec, "kind" | "duration_s">, rates: CreditRates = DEFAULT_RATES): number {
  if (isMusic(spec.kind)) return Math.ceil(((spec.duration_s ?? 60) / 60) * rates.music_per_min);
  return Math.ceil((spec.duration_s ?? rates.sfx_default_s) * rates.sfx_per_s);
}

// ---------- matching ----------

export interface MatchCandidate {
  asset: Asset;
  score: number;
}

/** Shown as a good match (pre-selected in the picker). Starting value; calibrate with the decision log. */
export const MATCH_THRESHOLD = 0.5;
/** Reused without asking (policy auto) only at or above this score (research R2: start at 0.8). */
export const AUTO_REUSE_THRESHOLD = 0.8;
/** Matches offered to the GM. */
export const MATCH_LIMIT = 3;
/** Music that played in more sessions than this (recent window) counts as half a take. */
export const WORN_AFTER_SESSIONS = 4;

/** Dice coefficient of two token sets, 0..1. */
export function textSimilarity(a: string, b: string): number {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return (2 * common) / (x.size + y.size);
}

const LEVEL = { low: 0, mid: 1, high: 2 } as const;

/** Hard filters: an asset that fails one is never offered for this spec. */
export function eligible(spec: RequestSpec, a: Asset): boolean {
  if (a.status !== "active" || a.kind !== spec.kind) return false;
  if (isMusic(spec.kind) && (a.vocals ?? "none") !== spec.vocals) return false;
  if (!isMusic(spec.kind) && spec.category && (a.category ?? "other") !== spec.category) return false;
  if (spec.mood && !(a.moods ?? []).includes(spec.mood)) return false;
  if (spec.intensity && a.intensity && Math.abs(LEVEL[spec.intensity] - LEVEL[a.intensity]) > 1) return false;
  if (negationConflict(spec.description, a.description ?? a.title)) return false;
  if (spec.role === "opener" && a.role !== "opener") return false;
  if (spec.role !== "opener" && a.role === "opener") return false;
  if (spec.loop && !a.loop) return false;
  const tags = new Set((a.tags ?? []).map(norm));
  if (spec.exclude.some((t) => tags.has(norm(t)))) return false;
  // Fight and success music must be tagged as such; normal music may be untagged (imports),
  // but never fight or success music.
  const wantState = spec.tags.find((t) => t.startsWith("state:"));
  if (wantState === "state:normal") {
    if (tags.has("state:fight") || tags.has("state:success")) return false;
  } else if (wantState && !tags.has(norm(wantState))) return false;
  if (spec.kind === "fx" && spec.duration_s && a.duration_ms) {
    const r = a.duration_ms / 1000 / spec.duration_s;
    if (r < 0.5 || r > 2) return false;
  }
  return true;
}

/** "with birds" against "no birds", either way round. */
export function negationConflict(request: string, asset: string): boolean {
  const r = splitNegation(request), a = splitNegation(asset);
  const rPos = tokens(r.positive), aPos = tokens(a.positive);
  for (const t of r.negated) if (aPos.has(t)) return true;
  for (const t of a.negated) if (rPos.has(t)) return true;
  return false;
}

/**
 * Tags that say where a request was planned, not what it should sound like: the place it belongs
 * to and that place's mood (music mood is a hard filter already). They do not count in the score,
 * so the same sound planned for another place or adventure is reused, and a different sound of
 * the same place is not.
 */
const WHERE_TAGS = /^(state|place|mood):/;

export function matchScore(spec: RequestSpec, a: Asset): number {
  const wanted = splitNegation(spec.description).positive;
  // Compare against the description and every request text this asset was accepted for.
  const texts = [a.description ?? a.title, ...(a.aliases ?? [])];
  const text = Math.max(...texts.map((t) => textSimilarity(wanted, splitNegation(t).positive)));
  const want = spec.tags.filter((t) => !WHERE_TAGS.test(t)).map(norm);
  let score = text;
  if (want.length) {
    const have = new Set((a.tags ?? []).map(norm));
    score = 0.5 * (want.filter((t) => have.has(t)).length / want.length) + 0.5 * text;
  }
  // Same category already says a lot ("dog barking" vs "hound baying" share no word):
  // such candidates are offered, but only clear text overlap reaches the auto-reuse level.
  return spec.category && spec.category !== "other" ? CATEGORY_BASE + (1 - CATEGORY_BASE) * score : score;
}

/** Score share earned by a matching category alone. */
export const CATEGORY_BASE = 0.3;

export function matchAssets(spec: RequestSpec, assets: Iterable<Asset>, limit = 5): MatchCandidate[] {
  const out: MatchCandidate[] = [];
  for (const a of assets) {
    if (!eligible(spec, a)) continue;
    const score = matchScore(spec, a);
    if (score > 0) out.push({ asset: a, score: Math.round(score * 1000) / 1000 });
  }
  return out.sort((p, q) => q.score - p.score).slice(0, limit);
}

export interface RequestPlan {
  /** The best MATCH_LIMIT candidates, for the GM to pick from. */
  matches: MatchCandidate[];
  /** Library assets used for this request. */
  reuse: string[];
  /** Reused music that played in many sessions already; it counts as half a take. */
  worn: string[];
  /** Takes to generate. */
  generate: number;
  estimated_credits: number;
}

/** Key that names one spec of an expanded request in a choice map: "music:opener", "fx". */
// ---- titles of generated files
// "Dusty mill", "Dusty mill #2", "Skirmish (fight opener)", "Skirmish (fight)", "Small victory (stinger)".
// Without a name the description stands in, cut to 48 characters: until 2026-12 every file was named
// that way, and the takes of one line could only be told apart by their number.

type Titled = Pick<RequestSpec, "kind" | "role" | "description"> & { name?: string };
const cutTitle = (d: string) => (d.length > 48 ? `${d.slice(0, 47).trimEnd()}…` : d);
const roleSuffix = (s: Pick<RequestSpec, "kind" | "role">) =>
  s.role === "opener" ? " (fight opener)" : s.role === "bed" ? " (fight)" : s.kind === "stinger" ? " (stinger)" : "";

/** The title of take number `take` (0 is the first) of a request. */
export function assetTitle(spec: Titled, take: number): string {
  return `${spec.name?.trim() || cutTitle(spec.description)}${roleSuffix(spec)}${take > 0 ? ` #${take + 1}` : ""}`;
}

/** The same title with the first take number that no file in `taken` carries yet. */
export function freeAssetTitle(spec: Titled, take: number, taken: Iterable<string>): string {
  const have = new Set(taken);
  let n = take;
  while (have.has(assetTitle(spec, n))) n++;
  return assetTitle(spec, n);
}

/** The file still carries the name it was given from its description: nobody renamed it. */
export function isDescriptionTitle(title: string, description: string | undefined): boolean {
  if (!description?.trim()) return false;
  const base = title.replace(/ #\d+$/, "").replace(/ \((fight opener|fight|stinger)\)$/, "");
  return base === cutTitle(description.trim());
}

export const specKey = (s: Pick<RequestSpec, "kind" | "role">) => (s.role ? `${s.kind}:${s.role}` : s.kind);

export type RequestChoices = Record<string, { use: string[]; generate?: number }>;

export interface PlanOptions {
  rates?: CreditRates;
  /** Sessions each asset played in (recent window), from the play log. */
  exposure?: Map<string, number>;
  /** The GM's pick: these assets, and optionally an explicit number of new takes. */
  choice?: { use: string[]; generate?: number };
}

/**
 * Match before generate. Without a choice, policy auto reuses only near-certain matches
 * (AUTO_REUSE_THRESHOLD) and generates the rest; the picker sends a choice instead.
 */
export function planRequest(spec: RequestSpec, assets: Iterable<Asset>, o: PlanOptions = {}): RequestPlan {
  const list = [...assets];
  // Enough candidates to fill every take from the library; the GM is shown the best few.
  const ranked = matchAssets(spec, list, Math.max(MATCH_LIMIT, spec.takes));
  const matches = ranked.slice(0, MATCH_LIMIT);
  let reuse: string[];
  if (o.choice) {
    const ok = new Set(list.filter((a) => eligible(spec, a)).map((a) => a.id));
    reuse = [...new Set(o.choice.use)].filter((id) => ok.has(id));
  } else if (spec.policy === "generate") reuse = [];
  else reuse = ranked.filter((m) => m.score >= AUTO_REUSE_THRESHOLD).slice(0, spec.takes).map((m) => m.asset.id);
  const worn = isMusic(spec.kind) ? reuse.filter((id) => (o.exposure?.get(id) ?? 0) > WORN_AFTER_SESSIONS) : [];
  const covered = reuse.length - worn.length / 2;
  let generate = o.choice?.generate ?? Math.max(0, Math.ceil(spec.takes - covered - 1e-9));
  if (spec.policy === "match_only") generate = 0;
  generate = clamp(Math.round(generate), 0, MAX_TAKES);
  return { matches, reuse, worn, generate, estimated_credits: generate * estimateTakeCredits(spec, o.rates ?? DEFAULT_RATES) };
}

// ---------- helpers ----------

const norm = (t: string) => t.trim().toLowerCase();
const tagValue = (t: string) => (t.includes(":") ? t.slice(t.indexOf(":") + 1) : t).replace(/[-_]/g, " ");
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function dedupe(xs: string[]): string[] {
  return [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
}
