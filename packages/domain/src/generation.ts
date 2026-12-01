// Asset requests, match before generate, generation prompts and cost estimates
// (docs/domain-model.md: AssetRequest, "Match before generate", "FX on demand").
// Pure functions shared by the library server and the browser.
//
// Defaults follow the ElevenLabs listening test of 2026-12-01: fight music is a short
// crescendo opener plus a steadier, quieter bed; music comes as several shorter takes per
// slot rather than one long track, so a slot can rotate without audible repetition.

import type { Asset, AssetKind, GameState, Vocals } from "./types";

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
  /** auto: reuse matches, generate the rest; match_only: never generate; generate: ignore the library. */
  policy?: RequestPolicy;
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
  policy: RequestPolicy;
}

/** Starting values; tune by ear. Lengths in seconds. */
export const REQUEST_DEFAULTS = {
  music: { duration_s: 60, takes: 3 },
  fight_opener: { duration_s: 15, takes: 1 },
  fight_bed: { duration_s: 60, takes: 3 },
  stinger: { duration_s: 8, takes: 1 },
  success_stinger: { duration_s: 8, takes: 2 },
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

export function expandRequest(input: AssetRequestInput): RequestSpec[] {
  const base = {
    description: input.description.trim(),
    tags: dedupe(input.tags ?? []),
    exclude: dedupe(input.exclude ?? []),
    vocals: isMusic(input.kind) ? input.vocals ?? "none" : ("none" as Vocals),
    policy: input.policy ?? "auto",
  };
  const make = (kind: AssetKind, d: { duration_s?: number; takes: number }, extra: Partial<RequestSpec> = {}): RequestSpec => {
    const spec: RequestSpec = {
      ...base,
      kind,
      duration_s: input.duration_s ?? d.duration_s,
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
      make("music", REQUEST_DEFAULTS.fight_opener, { role: "opener", tags, takes: 1, duration_s: REQUEST_DEFAULTS.fight_opener.duration_s }),
      make("music", REQUEST_DEFAULTS.fight_bed, { role: "bed", tags }),
    ];
  }
  if (input.kind === "music" && input.state === "success") {
    return [make("stinger", REQUEST_DEFAULTS.success_stinger, { tags: withState("success") })];
  }
  if (input.kind === "music") {
    return [make("music", REQUEST_DEFAULTS.music, input.state ? { tags: withState(input.state) } : {})];
  }
  return [make(input.kind, REQUEST_DEFAULTS[input.kind])];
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

/** Matches at or above this score are reused without asking (policy auto). Tune with real libraries. */
export const MATCH_THRESHOLD = 0.5;

const STOP = new Set(
  "a an and are as at be by for from in into is it its of on or the this to with without very some small large big slightly short long sound sounds noise".split(" "),
);

export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    out.add(stem(raw));
  }
  return out;
}

function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("es")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/** Dice coefficient of two token sets, 0..1. */
export function textSimilarity(a: string, b: string): number {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return (2 * common) / (x.size + y.size);
}

/** Hard filters: an asset that fails one is never offered for this spec. */
export function eligible(spec: RequestSpec, a: Asset): boolean {
  if (a.status !== "active" || a.kind !== spec.kind) return false;
  if (isMusic(spec.kind) && (a.vocals ?? "none") !== spec.vocals) return false;
  if (spec.role === "opener" && a.role !== "opener") return false;
  if (spec.role !== "opener" && a.role === "opener") return false;
  if (spec.loop && !a.loop) return false;
  const tags = new Set((a.tags ?? []).map(norm));
  if (spec.exclude.some((t) => tags.has(norm(t)))) return false;
  if (spec.tags.some((t) => t.startsWith("state:")) && !spec.tags.filter((t) => t.startsWith("state:")).every((t) => tags.has(norm(t))))
    return false;
  if (spec.kind === "fx" && spec.duration_s && a.duration_ms) {
    const r = a.duration_ms / 1000 / spec.duration_s;
    if (r < 0.5 || r > 2) return false;
  }
  return true;
}

export function matchScore(spec: RequestSpec, a: Asset): number {
  const text = textSimilarity(spec.description, [a.description ?? a.title, ...(a.tags ?? []).map(tagValue)].join(" "));
  const want = spec.tags.filter((t) => !t.startsWith("state:")).map(norm);
  if (!want.length) return text;
  const have = new Set((a.tags ?? []).map(norm));
  const tag = want.filter((t) => have.has(t)).length / want.length;
  return 0.5 * tag + 0.5 * text;
}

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
  matches: MatchCandidate[];
  /** Library assets used for this request. */
  reuse: string[];
  /** Takes to generate. */
  generate: number;
  estimated_credits: number;
}

/** Match before generate: reuse matches above the threshold, generate what is still missing. */
export function planRequest(spec: RequestSpec, assets: Iterable<Asset>, rates: CreditRates = DEFAULT_RATES, threshold = MATCH_THRESHOLD): RequestPlan {
  const matches = matchAssets(spec, assets, Math.max(5, spec.takes));
  const reuse = spec.policy === "generate" ? [] : matches.filter((m) => m.score >= threshold).slice(0, spec.takes).map((m) => m.asset.id);
  const generate = spec.policy === "match_only" ? 0 : spec.takes - reuse.length;
  return { matches, reuse, generate, estimated_credits: generate * estimateTakeCredits(spec, rates) };
}

// ---------- helpers ----------

const norm = (t: string) => t.trim().toLowerCase();
const tagValue = (t: string) => (t.includes(":") ? t.slice(t.indexOf(":") + 1) : t).replace(/[-_]/g, " ");
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function dedupe(xs: string[]): string[] {
  return [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
}
