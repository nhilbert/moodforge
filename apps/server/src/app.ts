// Wires config, storage, database, generator and HTTP API together. Tests pass their own
// generator and a temporary data directory.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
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
import { MusicService } from "./music";
import { ScenesService } from "./scenes";
import { ServerSettings } from "./settings";
import { answerFiles, forgetAnswers } from "./planner/answers";
import { AnthropicPlanner } from "./planner/anthropic";
import { PlannerBudget } from "./planner/budget";
import { RecordedPlanner } from "./planner/recorded";
import type { LlmPlanner } from "./planner/types";
import { UrlSigner } from "./signer";
import { Spool } from "./spool";
import { LocalStore } from "./store/local";
import { S3Store } from "./store/s3";
import type { ObjectStore } from "./store/types";

export interface App {
  server: Server;
  db: Db;
  lib: LibraryService;
  gen: GenerationService;
  adventures: AdventureService;
  plannerBudget: PlannerBudget;
  backup: Backup;
  live: LiveService;
  settings: ServerSettings;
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

const answersDir = (cfg: Config) => join(cfg.dataDir, "planner-answers");

function makePlanner(cfg: Config, budget: PlannerBudget): LlmPlanner | null {
  const p = cfg.planner;
  if (p.kind === "anthropic")
    return new AnthropicPlanner({ apiKey: cfg.anthropicApiKey, model: p.model, effort: p.effort, baseURL: p.baseUrl, maxTokens: p.maxTokens, onUsage: (u) => budget.book(u), saveAnswer: answerFiles(answersDir(cfg), console.error) });
  if (p.kind === "recorded" && p.recording) return new RecordedPlanner(p.recording, 3000);
  return null;
}

export function createStore(cfg: Config): ObjectStore {
  return cfg.storage.kind === "local"
    ? new LocalStore(cfg.storage.dir)
    : new S3Store(cfg.storage.bucket, cfg.storage.region, cfg.storage.endpoint, cfg.storage.prefix);
}

/** Requests that are still open when the server stops get this long to end. */
const CLOSE_REQUESTS_MS = 2000;

export const dbPath = (cfg: Config) => join(cfg.dataDir, "moodforge.sqlite");

/**
 * Only one server may use a data folder: a second one would treat the first one's running jobs as
 * its own. The lock is an exclusive SQLite lock on a file of its own; the operating system releases
 * it when the process ends, also after a crash, so it never goes stale.
 */
export function lockDataDir(dataDir: string): DatabaseSync {
  const lock = new DatabaseSync(join(dataDir, "server.lock"));
  try {
    // Nothing is ever written, so no journal: without one, the lock also works on a full disk.
    lock.exec("PRAGMA journal_mode = OFF; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
  } catch (e) {
    lock.close();
    if ((e as { errcode?: number }).errcode !== 5) throw new Error(`The data folder ${dataDir} cannot be used: ${(e as Error).message}`);
    throw new Error(`Another moodforge server is already using ${dataDir}. Stop it first (two servers on one data folder would generate the same takes twice).`);
  }
  return lock;
}

/** Free bytes where `dir` is; a file system that does not say is taken to have room. */
function freeBytes(dir: string): number {
  try { const s = statfsSync(dir); return s.bavail * s.bsize; } catch { return Number.POSITIVE_INFINITY; }
}

export async function createApp(cfg: Config, opts: AppOptions = {}): Promise<App> {
  const log = opts.log ?? ((m: string) => console.log(m));
  mkdirSync(cfg.dataDir, { recursive: true });
  const lock = lockDataDir(cfg.dataDir);
  const store = createStore(cfg);
  const restored = await restoreIfMissing(dbPath(cfg), store, log);
  if (restored) log(`library index restored from ${restored.key}: ${restored.assets} files, ${restored.adventures} adventures. Backups are this server's from now on; stop the server they came from, if it still runs.`);
  const db = new Db(dbPath(cfg));
  const lib = new LibraryService(db, store, new UrlSigner(signingSecret(cfg.dataDir)));
  const backup = new Backup(db, store, cfg.dataDir, { log, delayMs: opts.backupDelayMs });
  try {
    const migrated = db.tx(() => lib.migrateCategories());
    if (migrated) log(`gave ${migrated} library sound(s) a category`);
  } catch (e) {
    // A full disk: what is there can still be listed and played; the next start does it.
    log(`library sounds were not given categories: ${(e as Error).message}`);
  }
  const settings = new ServerSettings(db, cfg.budgetCreditsMonth);
  const generator = opts.generator ?? new ElevenLabs(cfg.elevenlabs);
  const gen = new GenerationService(db, lib, generator, new Spool(join(cfg.dataDir, "spool")), {
    rates: cfg.rates,
    budgetCreditsMonth: () => settings.budgetCreditsMonth,
    musicLengths: () => settings.musicLengths,
    musicConcurrency: cfg.elevenlabs.musicConcurrency,
    sfxConcurrency: cfg.elevenlabs.sfxConcurrency,
    freeBytes: () => freeBytes(cfg.dataDir),
    log,
    ...opts.generation,
  });
  const plannerBudget = new PlannerBudget(db, cfg.plannerBudgetUsdMonth);
  const planner = opts.planner !== undefined ? opts.planner : makePlanner(cfg, plannerBudget);
  const adventures = new AdventureService(db, gen, planner, plannerBudget, log, () => settings.defaults);
  adventures.onDelete = (r) => forgetAnswers(answersDir(cfg), r.source.pages);
  const scenes = new ScenesService(db, adventures);
  const music = new MusicService(db, lib, planner, plannerBudget);
  const live = new LiveService(db, cfg.livekit, log, opts.fetcher);
  const server = createApi({
    db, lib, gen, adventures, scenes, music, plannerBudget, live, backup,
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
    livekitUrl: cfg.livekit?.url,
    log,
  });
  // Only a server that got its port may make paid calls: one that fails to start must not begin any.
  server.once("listening", () => {
    gen.start();
    backup.start();
  });
  let closing: Promise<void> | undefined;
  return {
    server, db, lib, gen, adventures, plannerBudget, backup, live, settings,
    // In this order, each step with a limit: no new requests, work that costs money stopped, open
    // requests cut off, then the last backup. Usually a second or two, up to about 12 with a slow storage.
    close() {
      return (closing ??= (async () => {
        const closed = new Promise<void>((res) => server.close(() => res()));
        server.closeIdleConnections();
        const cut = setTimeout(() => server.closeAllConnections(), CLOSE_REQUESTS_MS);
        music.stop();
        await Promise.all([closed, gen.stop(), adventures.stop()]);
        clearTimeout(cut);
        plannerBudget.flush();
        await backup.close();
        db.close();
        lock.close();
      })());
    },
  };
}
