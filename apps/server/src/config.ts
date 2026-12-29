// Server settings from environment variables. Locally they come from apps/server/.env
// (see .env.example); on the VPS from the service environment. Keys are never logged.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_RATES, type CreditRates } from "@moodforge/domain";
import { parseKeys, type LiveKitConfig } from "./live";

export interface Config {
  host: string;
  port: number;
  /** Bearer token for /api. Empty: no auth, only allowed on a loopback host. */
  token: string;
  dataDir: string;
  storage:
    | { kind: "local"; dir: string }
    | { kind: "s3"; bucket: string; region: string; endpoint?: string; prefix: string };
  elevenlabs: {
    apiKey: string;
    baseUrl: string;
    musicModel: string;
    sfxModel: string;
    outputFormat: string;
    musicConcurrency: number;
    sfxConcurrency: number;
  };
  anthropicApiKey: string;
  planner: {
    /** anthropic (needs ANTHROPIC_API_KEY), recorded (replays PLANNER_RECORDING), or none. */
    kind: "anthropic" | "recorded" | "none";
    model: string;
    effort: "low" | "medium" | "high" | "xhigh" | "max";
    baseUrl?: string;
    recording?: string;
    maxTokens: number;
  };
  rates: CreditRates;
  /** Monthly credit cap for generation; 0 = no cap (a deliberate choice; warned about at the start). */
  budgetCreditsMonth: number;
  /** Monthly limit in US dollars for the planner's model (plans, music prompts, moods); 0 = none. Environment only. */
  plannerBudgetUsdMonth: number;
  /** Built browser app to serve from /, if present (one origin in production). */
  webDist?: string;
  /** Online play (LiveKit next to this server); undefined: off. */
  livekit?: LiveKitConfig;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * Reads apps/server/.env, then the repository root .env (npm runs the server with
 * apps/server as working directory). Variables already set in the environment win.
 */
export function loadEnvFile(paths = [resolve(process.cwd(), ".env"), resolve(process.cwd(), "../../.env")]) {
  for (const p of paths) if (existsSync(p)) process.loadEnvFile(p);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const num = (k: string, d: number) => {
    const v = env[k];
    if (v === undefined || v === "") return d;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`${k} must be a number`);
    return n;
  };
  const dataDir = resolve(env.DATA_DIR || "./data");
  const host = env.HOST || "127.0.0.1";
  const token = env.MOODFORGE_TOKEN || "";
  if (!token && !LOOPBACK.has(host)) throw new Error("MOODFORGE_TOKEN is required when HOST is not a loopback address");

  const kind = (env.STORAGE || "local").toLowerCase();
  let storage: Config["storage"];
  if (kind === "s3") {
    if (!env.S3_BUCKET) throw new Error("S3_BUCKET is required when STORAGE=s3");
    storage = { kind: "s3", bucket: env.S3_BUCKET, region: env.S3_REGION || "eu-central-1", endpoint: env.S3_ENDPOINT || undefined, prefix: env.S3_PREFIX || "" };
  } else if (kind === "local") {
    storage = { kind: "local", dir: resolve(env.LOCAL_STORAGE_DIR || resolve(dataDir, "objects")) };
  } else throw new Error(`STORAGE must be local or s3, not ${kind}`);

  const webDist = env.WEB_DIST ? resolve(env.WEB_DIST) : undefined;
  return {
    host,
    port: num("PORT", 8787),
    token,
    dataDir,
    storage,
    elevenlabs: {
      apiKey: env.ELEVENLABS_API_KEY || "",
      baseUrl: env.ELEVENLABS_BASE_URL || "https://api.elevenlabs.io",
      musicModel: env.XI_MUSIC_MODEL || "music_v1",
      sfxModel: env.XI_SFX_MODEL || "eleven_text_to_sound_v2",
      outputFormat: env.XI_OUTPUT_FORMAT || "mp3_44100_128",
      musicConcurrency: num("XI_MUSIC_CONCURRENCY", 2),
      sfxConcurrency: num("XI_SFX_CONCURRENCY", 2),
    },
    anthropicApiKey: env.ANTHROPIC_API_KEY || "",
    planner: plannerConfig(env, num),
    rates: {
      music_per_min: num("XI_MUSIC_CREDITS_PER_MIN", DEFAULT_RATES.music_per_min),
      sfx_per_s: num("XI_SFX_CREDITS_PER_S", DEFAULT_RATES.sfx_per_s),
      sfx_default_s: DEFAULT_RATES.sfx_default_s,
    },
    budgetCreditsMonth: num("BUDGET_CREDITS_MONTH", 0),
    plannerBudgetUsdMonth: num("PLANNER_BUDGET_USD_MONTH", 0),
    webDist: webDist && existsSync(webDist) ? webDist : undefined,
    livekit: livekitConfig(env),
  };
}

/**
 * What to say at the start about limits that are missing: without one, a mistake or a leaked token
 * can spend whatever the account holds. `creditCap` is the cap in force, which the app may have set.
 */
export function budgetWarnings(cfg: Pick<Config, "elevenlabs" | "planner" | "plannerBudgetUsdMonth">, creditCap: number): string[] {
  const out: string[] = [];
  if (cfg.elevenlabs.apiKey && !(creditCap > 0)) out.push("no monthly limit on ElevenLabs credits. Set BUDGET_CREDITS_MONTH in .env (60000 is a start).");
  if (cfg.planner.kind === "anthropic" && !(cfg.plannerBudgetUsdMonth > 0)) out.push("no monthly limit on what the planner's model costs. Set PLANNER_BUDGET_USD_MONTH in .env (20 is a start).");
  return out;
}

/** A token this short can be guessed or is a word; the server still starts, or an update would lock its GM out. */
const TOKEN_MIN = 24;

export function tokenWarnings(cfg: Pick<Config, "token">): string[] {
  return cfg.token && cfg.token.length < TOKEN_MIN
    ? [`MOODFORGE_TOKEN is short (${cfg.token.length} characters). Whoever guesses it can spend your credits: set a random one, for example from "openssl rand -base64 32", and enter it in Settings on each device.`]
    : [];
}

/** Online play needs both LIVEKIT_URL and LIVEKIT_KEYS; with neither it is off, with one of them it is a mistake. */
function livekitConfig(env: NodeJS.ProcessEnv): LiveKitConfig | undefined {
  const url = (env.LIVEKIT_URL || "").replace(/\/+$/, "");
  const keys = env.LIVEKIT_KEYS || "";
  if (!url && !keys) return undefined;
  if (!url || !keys) throw new Error("Online play needs both LIVEKIT_URL and LIVEKIT_KEYS (or neither)");
  if (!/^wss?:\/\//.test(url)) throw new Error("LIVEKIT_URL must start with ws:// or wss://");
  const k = parseKeys(keys);
  if (!k) throw new Error('LIVEKIT_KEYS must be one pair "key: secret"');
  if (k.apiSecret.length < 32) throw new Error("The LiveKit secret in LIVEKIT_KEYS must be at least 32 characters");
  const apiUrl = (env.LIVEKIT_API_URL || url.replace(/^ws/, "http")).replace(/\/+$/, "");
  return { url, apiUrl, ...k };
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

function plannerConfig(env: NodeJS.ProcessEnv, num: (k: string, d: number) => number): Config["planner"] {
  const kind = (env.PLANNER || (env.ANTHROPIC_API_KEY ? "anthropic" : "none")).toLowerCase();
  if (kind !== "anthropic" && kind !== "recorded" && kind !== "none") throw new Error(`PLANNER must be anthropic, recorded or none, not ${kind}`);
  if (kind === "anthropic" && !env.ANTHROPIC_API_KEY) throw new Error("PLANNER=anthropic needs ANTHROPIC_API_KEY");
  if (kind === "recorded" && !env.PLANNER_RECORDING) throw new Error("PLANNER=recorded needs PLANNER_RECORDING (path to a recorded plan)");
  const effort = (env.PLANNER_EFFORT || "medium") as Config["planner"]["effort"];
  if (!EFFORTS.includes(effort)) throw new Error(`PLANNER_EFFORT must be one of ${EFFORTS.join(", ")}`);
  return {
    kind,
    model: env.PLANNER_MODEL || "claude-opus-5-5",
    effort,
    baseUrl: env.PLANNER_BASE_URL || undefined,
    recording: env.PLANNER_RECORDING ? resolve(env.PLANNER_RECORDING) : undefined,
    maxTokens: num("PLANNER_MAX_TOKENS", 128_000),
  };
}
