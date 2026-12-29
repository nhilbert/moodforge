// Request bodies as the services take them; what cannot be read that way is refused with a 400.

import {
  isIntensity, isMusicMood, isSoundCategory, INTENSITIES, MUSIC_MOODS,
  type AssetKind, type AssetRequestInput, type GameState, type PlaylistPatch, type RequestChoices, type RequestPolicy, type Vocals,
} from "@moodforge/domain";
import type { LibraryService } from "../library";
import type { MusicPromptInput } from "../planner/types";
import { HttpError } from "./errors";

export const GENERATOR_OFF = "Sound generation is off on the server: ELEVENLABS_API_KEY is not set. Sounds already in the library can still be used.";

export const KINDS: AssetKind[] = ["music", "stinger", "ambience_bed", "ambience_spot", "fx"];
export const VOCALS: Vocals[] = ["none", "wordless", "lyrics"];
const STATES: GameState[] = ["normal", "fight", "success"];
const POLICIES: RequestPolicy[] = ["auto", "match_only", "generate"];

/** A playlist change for a place: a state, lists of content hashes, shuffle or in order. */
export function parsePlaylist(v: unknown): PlaylistPatch | undefined {
  if (v === undefined || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (!STATES.includes(o.state as GameState)) throw new HttpError(400, `music.state must be one of ${STATES.join(", ")}`);
  const shas = (x: unknown, k: string) => {
    if (x === undefined) return undefined;
    if (!Array.isArray(x) || x.length > 500 || !x.every((s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s))) throw new HttpError(400, `music.${k} must be a list of content hashes`);
    return x as string[];
  };
  if (o.mode !== undefined && o.mode !== "shuffle" && o.mode !== "sequence") throw new HttpError(400, "music.mode must be shuffle or sequence");
  return { state: o.state as GameState, add: shas(o.add, "add"), adopt: shas(o.adopt, "adopt"), remove: shas(o.remove, "remove"), order: shas(o.order, "order"), mode: o.mode as PlaylistPatch["mode"] };
}

/**
 * The named fields of a change, each of the kind it must have; a wrong one is refused, so that a
 * change is never reported as made that was not. Fields left out (or null) stay undefined.
 */
export function fields<K extends Record<string, "string" | "boolean">>(b: unknown, kinds: K): { [P in keyof K]?: K[P] extends "string" ? string : boolean } {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "JSON object expected");
  const out: Record<string, unknown> = {};
  for (const [k, kind] of Object.entries(kinds)) {
    const v = (b as Record<string, unknown>)[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== kind) throw new HttpError(400, `${k} must be ${kind === "string" ? "text" : "true or false"}`);
    out[k] = v;
  }
  return out as ReturnType<typeof fields<K>>;
}

/** The fields of an asset the API lets callers change; unknown or invalid values are dropped. */
export function assetPatch(body: unknown): Parameters<LibraryService["update"]>[1] {
  const b = (body ?? {}) as Record<string, unknown>;
  const patch: Parameters<LibraryService["update"]>[1] = {};
  if (typeof b.title === "string") patch.title = b.title;
  if (typeof b.description === "string") patch.description = b.description;
  if (b.kind !== undefined) {
    if (!KINDS.includes(b.kind as AssetKind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
    patch.kind = b.kind as AssetKind;
  }
  if (Array.isArray(b.tags)) patch.tags = b.tags.filter((t): t is string => typeof t === "string");
  if (b.status === "active" || b.status === "rejected" || b.status === "archived") patch.status = b.status;
  if (VOCALS.includes(b.vocals as Vocals)) patch.vocals = b.vocals as Vocals;
  if (b.category !== undefined) {
    if (!isSoundCategory(b.category)) throw new HttpError(400, "unknown category; see GET /api/vocabulary");
    patch.category = b.category;
  }
  if (Array.isArray(b.moods)) patch.moods = b.moods.filter(isMusicMood);
  if (typeof b.loop === "boolean") patch.loop = b.loop;
  if (b.intensity !== undefined) patch.intensity = isIntensity(b.intensity) ? b.intensity : undefined;
  if (Array.isArray(b.aliases)) patch.aliases = b.aliases.filter((t): t is string => typeof t === "string").slice(0, 12);
  return patch;
}

/**
 * `request_key` of a call that costs money: the browser makes one per click, so a repeated call (an
 * answer that got lost, a second try) is recognised and buys nothing twice. Optional: older apps send none.
 */
export function requestKey(b: unknown): string | undefined {
  const k = (b as { request_key?: unknown } | null)?.request_key;
  if (k === undefined || k === null) return undefined;
  if (typeof k !== "string" || !/^[\w-]{8,64}$/.test(k)) throw new HttpError(400, "request_key must be 8 to 64 letters, digits, - or _");
  return k;
}

export function parseInput(b: unknown): AssetRequestInput {
  if (!b || typeof b !== "object") throw new HttpError(400, "JSON object expected");
  const o = b as Record<string, unknown>;
  if (!KINDS.includes(o.kind as AssetKind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
  if (typeof o.description !== "string" || !o.description.trim()) throw new HttpError(400, "description required");
  if (o.description.length > 1000) throw new HttpError(400, "description too long");
  const strs = (v: unknown, k: string) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new HttpError(400, `${k} must be a list of strings`);
    return v as string[];
  };
  const opt = <T>(v: unknown, allowed: T[], k: string): T | undefined => {
    if (v === undefined) return undefined;
    if (!allowed.includes(v as T)) throw new HttpError(400, `${k} must be one of ${allowed.join(", ")}`);
    return v as T;
  };
  const num = (v: unknown, k: string) => {
    if (v === undefined) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new HttpError(400, `${k} must be a positive number`);
    return v;
  };
  if (o.category !== undefined && !isSoundCategory(o.category)) throw new HttpError(400, "unknown category; see GET /api/vocabulary");
  if (o.mood !== undefined && !isMusicMood(o.mood)) throw new HttpError(400, `mood must be one of ${MUSIC_MOODS.join(", ")}`);
  return {
    kind: o.kind as AssetKind,
    category: o.category as string | undefined,
    mood: o.mood as string | undefined,
    intensity: opt(o.intensity, [...INTENSITIES], "intensity"),
    description: o.description,
    tags: strs(o.tags, "tags"),
    exclude: strs(o.exclude, "exclude"),
    vocals: opt(o.vocals, VOCALS, "vocals"),
    state: opt(o.state, STATES, "state"),
    policy: opt(o.policy, POLICIES, "policy"),
    duration_s: num(o.duration_s, "duration_s"),
    takes: num(o.takes, "takes"),
    loop: typeof o.loop === "boolean" ? o.loop : undefined,
    prompt: typeof o.prompt === "string" ? o.prompt.slice(0, 2000) : undefined,
    name: typeof o.name === "string" ? o.name.slice(0, 80) : undefined,
  };
}

export function parseChoices(b: unknown): RequestChoices | undefined {
  const c = (b as { choices?: unknown })?.choices;
  if (c === undefined) return undefined;
  if (!c || typeof c !== "object" || Array.isArray(c)) throw new HttpError(400, "choices must be an object keyed by spec (fx, music, music:opener, ...)");
  const out: RequestChoices = {};
  for (const [k, v] of Object.entries(c as Record<string, unknown>)) {
    const o = v as { use?: unknown; generate?: unknown };
    if (!o || !Array.isArray(o.use) || !o.use.every((x) => typeof x === "string")) throw new HttpError(400, `choices.${k}.use must be a list of asset ids`);
    if (o.generate !== undefined && (typeof o.generate !== "number" || o.generate < 0)) throw new HttpError(400, `choices.${k}.generate must be a number`);
    out[k] = { use: o.use as string[], generate: o.generate as number | undefined };
  }
  return out;
}

/** What the planner's model is told for one music prompt. */
export function parseMusicPrompt(b: unknown): MusicPromptInput {
  const o = (b ?? {}) as Record<string, unknown>;
  const text = (v: unknown, k: string, max: number) => {
    if (v === undefined || v === null) return "";
    if (typeof v !== "string") throw new HttpError(400, `${k} must be text`);
    if (v.length > max) throw new HttpError(400, `${k} too long`);
    return v;
  };
  if (!STATES.includes(o.state as GameState)) throw new HttpError(400, `state must be one of ${STATES.join(", ")}`);
  if (o.kind !== undefined && o.kind !== "music" && o.kind !== "stinger") throw new HttpError(400, "kind must be music or stinger");
  if (o.mood !== undefined && !isMusicMood(o.mood)) throw new HttpError(400, `mood must be one of ${MUSIC_MOODS.join(", ")}`);
  if (o.intensity !== undefined && !isIntensity(o.intensity)) throw new HttpError(400, `intensity must be one of ${INTENSITIES.join(", ")}`);
  if (o.vocals !== undefined && !VOCALS.includes(o.vocals as Vocals)) throw new HttpError(400, `vocals must be one of ${VOCALS.join(", ")}`);
  return {
    scene: text(o.scene, "scene", 200), summary: text(o.summary, "summary", 2000), draft: text(o.draft, "draft", 1000),
    state: o.state as GameState, kind: (o.kind as "music" | "stinger" | undefined) ?? "music",
    mood: o.mood as string | undefined, intensity: o.intensity as string | undefined, vocals: o.vocals as Vocals | undefined,
  };
}
