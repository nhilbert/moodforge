// Copies of the SQLite library index in object storage, next to the audio files, so the
// library survives a lost laptop and can move to the VPS: backups/moodforge-latest.sqlite
// plus one file per day. A missing local database is restored from the latest copy on start.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db";
import type { ObjectStore } from "./store/types";

export const LATEST = "backups/moodforge-latest.sqlite";
const TYPE = "application/vnd.sqlite3";

export class Backup {
  private timer?: NodeJS.Timeout;
  private running: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly store: ObjectStore,
    private readonly dataDir: string,
    private readonly log: (m: string) => void = () => undefined,
    private readonly delayMs = 60_000,
  ) {}

  /** Back up after a quiet minute; many changes in a row lead to one upload. */
  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), this.delayMs);
    this.timer.unref();
  }

  /** Runs a pending backup now (on shutdown). */
  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      await this.run();
    }
    await this.running;
  }

  run(): Promise<void> {
    this.running ??= this.upload().finally(() => (this.running = null));
    return this.running;
  }

  private async upload() {
    const tmp = join(this.dataDir, `backup-${process.pid}.sqlite`);
    try {
      rmSync(tmp, { force: true });
      this.db.sql.prepare("VACUUM INTO ?").run(tmp);
      const body = readFileSync(tmp);
      const day = new Date().toISOString().slice(0, 10);
      await this.store.put(LATEST, body, TYPE);
      await this.store.put(`backups/moodforge-${day}.sqlite`, body, TYPE);
      this.log(`library index backed up (${Math.round(body.length / 1024)} KB)`);
    } catch (e) {
      this.log(`backup failed: ${(e as Error).message}`);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}

/** Restores the index from storage when this machine has none yet. Returns true if restored. */
export async function restoreIfMissing(dbPath: string, store: ObjectStore): Promise<boolean> {
  if (existsSync(dbPath)) return false;
  const body = await store.get(LATEST);
  if (!body) return false;
  writeFileSync(dbPath, body);
  return true;
}
