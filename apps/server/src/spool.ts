// Takes that are made and paid for but not yet in object storage and the index. Each is written to
// DATA_DIR/spool before anything else happens to it, so an outage of the storage, a full database
// disk or a crash loses none of them (generation.ts stores them as soon as it can).
//
// Two files per take: <job>.json says what it is, <job>.audio is the sound. The sound gets its name
// last, so a file with that name is complete.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RequestSpec } from "@moodforge/domain";
import type { ObjectStore } from "./store/types";

/** Where takes wait in object storage that a stopping server could not write to its own disk. */
const RESCUED = "unsaved/";

export interface SpooledTake {
  job_id: string;
  request_id: string;
  family_id: string;
  take: number;
  /** As it was when the take was made: the order may have been changed since. */
  spec: RequestSpec;
  provider: string;
  model: string;
  params: Record<string, unknown>;
  format: string;
  credits: number;
  credits_source: "provider" | "estimate";
  trace_id?: string;
  generation_ms: number;
  made_at: string;
}

export class Spool {
  /** Takes that could not even be written here (disk full): kept in memory, better than nothing. */
  private readonly memory = new Map<string, { info: SpooledTake; audio: Buffer }>();

  constructor(private readonly dir: string) {}

  private file(job: string, ext: "json" | "audio") { return join(this.dir, `${job}.${ext}`); }

  /** Keeps a take; returns why it is only in memory, if it is. */
  async put(info: SpooledTake, audio: Buffer): Promise<string | undefined> {
    try {
      await mkdir(this.dir, { recursive: true });
      const tmp = this.file(info.job_id, "audio") + ".tmp";
      await writeFile(this.file(info.job_id, "json"), JSON.stringify(info), { flush: true });
      await writeFile(tmp, audio, { flush: true });
      await rename(tmp, this.file(info.job_id, "audio"));
      this.memory.delete(info.job_id);
      return undefined;
    } catch (e) {
      this.memory.set(info.job_id, { info, audio });
      return (e as Error).message;
    }
  }

  /** Jobs with a take kept here, oldest name first (job ids sort by time). */
  jobs(): string[] {
    const files = existsSync(this.dir) ? readdirSync(this.dir) : [];
    return [...new Set([...files.filter((f) => f.endsWith(".audio")).map((f) => f.slice(0, -".audio".length)), ...this.memory.keys()])].sort();
  }

  /** What a kept take is; undefined when its description is missing or damaged. */
  info(job: string): SpooledTake | undefined {
    const m = this.memory.get(job);
    if (m) return m.info;
    try { return JSON.parse(readFileSync(this.file(job, "json"), "utf8")) as SpooledTake; } catch { return undefined; }
  }

  async audio(job: string): Promise<Buffer> {
    return this.memory.get(job)?.audio ?? readFile(this.file(job, "audio"));
  }

  async remove(job: string) {
    this.memory.delete(job);
    // The sound first: a description alone is not taken for a take.
    await rm(this.file(job, "audio"), { force: true });
    await rm(this.file(job, "json"), { force: true });
  }

  /**
   * Before the process ends: what is only in memory gets another try at the disk, then a place in
   * object storage, which may well work while the server's disk is full. Returns how many are lost.
   */
  async flush(store: ObjectStore): Promise<number> {
    for (const { info, audio } of [...this.memory.values()]) {
      if (!(await this.put(info, audio))) continue;
      try {
        await store.put(`${RESCUED}${info.job_id}.audio`, audio, "application/octet-stream");
        await store.put(`${RESCUED}${info.job_id}.json`, Buffer.from(JSON.stringify(info)), "application/json");
        this.memory.delete(info.job_id);
      } catch { /* counted below */ }
    }
    return this.memory.size;
  }

  /** On start: takes the last stop could only put into object storage. `known`: jobs that have theirs already. */
  async fetchRescued(store: ObjectStore, known: (job: string) => boolean): Promise<number> {
    let n = 0;
    for (const key of await store.list(RESCUED)) {
      if (!key.endsWith(".json")) continue;
      const job = key.slice(RESCUED.length, -".json".length), sound = `${RESCUED}${job}.audio`;
      if (!known(job)) {
        const [info, audio] = [await store.get(key), await store.get(sound)];
        if (!info || !audio) continue;
        await this.put(JSON.parse(info.toString("utf8")) as SpooledTake, audio);
        n++;
        continue; // its copy stays until the take is in the library: the next start clears it
      }
      // The recommended S3 user may not delete: then it stays, and does no harm.
      await store.delete(key).then(() => store.delete(sound)).catch(() => undefined);
    }
    return n;
  }
}
