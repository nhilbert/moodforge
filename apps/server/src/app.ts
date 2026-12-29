// Wires config, storage, database, generator and HTTP API together. Tests pass their own
// generator and a temporary data directory.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Server } from "node:http";
import { createApi } from "./api";
import { Backup, restoreIfMissing } from "./backup";
import type { Config } from "./config";
import { Db } from "./db";
import { ElevenLabs, type AudioGenerator } from "./elevenlabs";
import { GenerationService, type GenerationOptions } from "./generation";
import { LibraryService } from "./library";
import { LiveService } from "./live";
import { AdventureService } from "./adventures";
import { ServerSettings } from "./settings";
import { answerFiles } from "./planner/answers";
import { AnthropicPlanner } from "./planner/anthropic";
import { RecordedPlanner } from "./planner/recorded";
import type { LlmPlanner } from "./planner/types";
import { UrlSigner } from "./signer";
import { LocalStore } from "./store/local";
import { S3Store } from "./store/s3";
import type { ObjectStore } from "./store/types";

export interface App {
  server: Server;
  db: Db;
  lib: LibraryService;
  gen: GenerationService;
  adventures: AdventureService;
  backup: Backup;
  live: LiveService;
  close(): Promise<void>;
}

export interface AppOptions {
  generator?: AudioGenerator;
  generation?: Partial<GenerationOptions>;
  /** How the live service reaches LiveKit's API (tests pass a fake). */
  fetcher?: typeof fetch;
  backupDelayMs?: number;
  log?: (m: string) => void;
  /** null: no planner; undefined: from the config. */
  planner?: LlmPlanner | null;
}

/** Secret for signing download links; created once and kept in the data directory. */
function signingSecret(dataDir: string): string {
  const p = join(dataDir, "signing.key");
  if (existsSync(p)) return readFileSync(p, "utf8").trim();
  const s = randomBytes(32).toString("base64url");
  writeFileSync(p, s, { mode: 0o600 });
  return s;
}

function makePlanner(cfg: Config, db: Db): LlmPlanner | null {
  const p = cfg.planner;
  if (p.kind === "anthropic")
    return new AnthropicPlanner({ apiKey: cfg.anthropicApiKey, model: p.model, effort: p.effort, baseURL: p.baseUrl, maxTokens: p.maxTokens, onUsage: (u) => db.logLlm(u), saveAnswer: answerFiles(join(cfg.dataDir, "planner-answers"), console.error) });
  if (p.kind === "recorded" && p.recording) return new RecordedPlanner(p.recording, 3000);
  return null;
}

export function createStore(cfg: Config): ObjectStore {
  return cfg.storage.kind === "local"
    ? new LocalStore(cfg.storage.dir)
    : new S3Store(cfg.storage.bucket, cfg.storage.region, cfg.storage.endpoint, cfg.storage.prefix);
}

export const dbPath = (cfg: Config) => join(cfg.dataDir, "moodforge.sqlite");

/**
 * Only one server may use a data folder: a second one would treat the first one's running jobs as
 * its own. The lock is an exclusive SQLite lock on a file of its own; the operating system releases
 * it when the process ends, also after a crash, so it never goes stale.
 */
function lockDataDir(dataDir: string): DatabaseSync {
  const lock = new DatabaseSync(join(dataDir, "server.lock"));
  try {
    lock.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
  } catch {
    lock.close();
    throw new Error(`Another moodforge server is already using ${dataDir}. Stop it first (two servers on one data folder would generate the same takes twice).`);
  }
  return lock;
}

export async function createApp(cfg: Config, opts: AppOptions = {}): Promise<App> {
  const log = opts.log ?? ((m: string) => console.log(m));
  mkdirSync(cfg.dataDir, { recursive: true });
  const lock = lockDataDir(cfg.dataDir);
  const store = createStore(cfg);
  if (await restoreIfMissing(dbPath(cfg), store)) log("library index restored from storage backup");
  const db = new Db(dbPath(cfg));
  const lib = new LibraryService(db, store, new UrlSigner(signingSecret(cfg.dataDir)));
  const backup = new Backup(db, store, cfg.dataDir, log, opts.backupDelayMs);
  lib.onChange = () => backup.schedule();
  const migrated = lib.migrateCategories();
  if (migrated) log(`gave ${migrated} library sound(s) a category`);
  const settings = new ServerSettings(db, cfg.budgetCreditsMonth);
  const generator = opts.generator ?? new ElevenLabs(cfg.elevenlabs);
  const gen = new GenerationService(db, lib, generator, {
    rates: cfg.rates,
    budgetCreditsMonth: () => settings.budgetCreditsMonth,
    musicLengths: () => settings.musicLengths,
    musicConcurrency: cfg.elevenlabs.musicConcurrency,
    sfxConcurrency: cfg.elevenlabs.sfxConcurrency,
    log,
    ...opts.generation,
  });
  const planner = opts.planner !== undefined ? opts.planner : makePlanner(cfg, db);
  const adventures = new AdventureService(db, gen, planner, log, () => settings.defaults, cfg.plannerBudgetUsdMonth);
  const live = new LiveService(db, cfg.livekit, log, opts.fetcher);
  const server = createApi({
    db, lib, gen, adventures, live,
    settings,
    token: cfg.token,
    generatorReady: !!opts.generator || !!cfg.elevenlabs.apiKey,
    storageName: store.name,
    info: {
      storage: cfg.storage.kind === "local" ? { kind: "local", where: "server disk" } : { kind: "s3", where: `${cfg.storage.bucket} (${cfg.storage.region})` },
      elevenlabs: { key: !!cfg.elevenlabs.apiKey, music_model: cfg.elevenlabs.musicModel, sfx_model: cfg.elevenlabs.sfxModel },
      anthropic: { key: !!cfg.anthropicApiKey, planner: cfg.planner.kind, model: cfg.planner.kind === "anthropic" ? cfg.planner.model : null, effort: cfg.planner.effort },
      rates: cfg.rates,
      online_play: !!cfg.livekit,
    },
    webDist: cfg.webDist,
  });
  gen.start();
  return {
    server, db, lib, gen, adventures, backup, live,
    async close() {
      await adventures.stop();
      await gen.stop();
      await new Promise<void>((res) => server.close(() => res()));
      await backup.flush();
      db.close();
      lock.close();
    },
  };
}
