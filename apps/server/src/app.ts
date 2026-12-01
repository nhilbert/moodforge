// Wires config, storage, database, generator and HTTP API together. Tests pass their own
// generator and a temporary data directory.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { createApi } from "./api";
import type { Config } from "./config";
import { Db } from "./db";
import { ElevenLabs, type AudioGenerator } from "./elevenlabs";
import { GenerationService, type GenerationOptions } from "./generation";
import { LibraryService } from "./library";
import { LocalStore } from "./store/local";
import { S3Store } from "./store/s3";
import type { ObjectStore } from "./store/types";

export interface App {
  server: Server;
  db: Db;
  lib: LibraryService;
  gen: GenerationService;
  close(): Promise<void>;
}

/** Secret for signing local file URLs; created once and kept in the data directory. */
function signingSecret(dataDir: string): string {
  const p = join(dataDir, "signing.key");
  if (existsSync(p)) return readFileSync(p, "utf8").trim();
  const s = randomBytes(32).toString("base64url");
  writeFileSync(p, s, { mode: 0o600 });
  return s;
}

export function createApp(cfg: Config, opts: { generator?: AudioGenerator; generation?: Partial<GenerationOptions> } = {}): App {
  mkdirSync(cfg.dataDir, { recursive: true });
  const db = new Db(join(cfg.dataDir, "moodforge.sqlite"));
  const store: ObjectStore =
    cfg.storage.kind === "local"
      ? new LocalStore(cfg.storage.dir, signingSecret(cfg.dataDir))
      : new S3Store(cfg.storage.bucket, cfg.storage.region, cfg.storage.endpoint, cfg.storage.prefix);
  const lib = new LibraryService(db, store);
  const generator = opts.generator ?? new ElevenLabs(cfg.elevenlabs);
  const gen = new GenerationService(db, lib, generator, {
    rates: cfg.rates,
    budgetCreditsMonth: cfg.budgetCreditsMonth,
    musicConcurrency: cfg.elevenlabs.musicConcurrency,
    sfxConcurrency: cfg.elevenlabs.sfxConcurrency,
    log: (m) => console.log(m),
    ...opts.generation,
  });
  const server = createApi({
    db, lib, gen,
    token: cfg.token,
    budgetCreditsMonth: cfg.budgetCreditsMonth,
    generatorReady: !!opts.generator || !!cfg.elevenlabs.apiKey,
    storageName: store.name,
    webDist: cfg.webDist,
  });
  gen.start();
  return {
    server, db, lib, gen,
    async close() {
      await gen.stop();
      await new Promise<void>((res) => server.close(() => res()));
      db.close();
    },
  };
}
