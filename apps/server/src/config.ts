// Server settings from environment variables. Locally they come from apps/server/.env
// (see .env.example); on the VPS from the service environment. Keys are never logged.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_RATES, type CreditRates } from "@moodforge/domain";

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
  /** For the LLM planner (next step); not used yet. */
  anthropicApiKey: string;
  rates: CreditRates;
  /** Monthly credit cap for generation; 0 = no cap. */
  budgetCreditsMonth: number;
  /** Built browser app to serve from /, if present (one origin in production). */
  webDist?: string;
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
    rates: {
      music_per_min: num("XI_MUSIC_CREDITS_PER_MIN", DEFAULT_RATES.music_per_min),
      sfx_per_s: num("XI_SFX_CREDITS_PER_S", DEFAULT_RATES.sfx_per_s),
      sfx_default_s: DEFAULT_RATES.sfx_default_s,
    },
    budgetCreditsMonth: num("BUDGET_CREDITS_MONTH", 0),
    webDist: webDist && existsSync(webDist) ? webDist : undefined,
  };
}
