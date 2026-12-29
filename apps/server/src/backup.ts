// Copies of the SQLite library index in object storage, next to the audio files, so the library
// survives a lost machine and can move to another one.
//
//   backups/moodforge-latest.sqlite        what a machine without an index starts from
//   backups/moodforge-latest.json          which installation wrote it (its id) and when
//   backups/<id>/moodforge-<day>.sqlite    one copy per day of each installation
//   backups/<id>/moodforge-latest.sqlite   the latest copy of an installation that may not write the shared one
//   backups/moodforge-<day>.sqlite         daily copies from before installations had ids
//
// Every index has an installation id. Only the installation that owns moodforge-latest.sqlite
// writes it; another one on the same bucket (an old laptop with the settings still in place) keeps
// its copies in its own folder and says so, instead of replacing the good index with its own.
//
// Restoring is how a library moves: the restored index gets an id of its own and takes the shared
// copy over from the installation it came from. Should that one still run, it finds out with its
// next backup and stops writing the shared copy. Nothing is lost either way.

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { newId } from "@moodforge/domain";
import { SCHEMA_VERSION, type Db } from "./db";
import { RESTORE_HOLD } from "./generation";
import { StorageError, type ObjectStore } from "./store/types";

export const LATEST = "backups/moodforge-latest.sqlite";
export const OWNER = "backups/moodforge-latest.json";
const TYPE = "application/vnd.sqlite3";
const DAY = 86_400_000;
/** A backup runs at least once a day; two hours more and something is wrong. */
const LATE_MS = DAY + 2 * 3_600_000;

const ID = "backup:installation";
/** The installation a restored index came from: its shared copy may be taken over. */
const TAKES_OVER = "backup:takes-over";
const STATUS = "backup:status";
/** Set while the index holds changes no backup has; survives a crash. */
const DIRTY = "backup:dirty";
/** An index restored only to try it out: never backed up. */
const OFF = "backup:off";

interface Owner { installation: string; at: string }

export interface BackupStatus {
  /** The last copy that reached storage. */
  last_at?: string;
  /** Why the last try failed, or why the shared copy is left alone. */
  last_error?: string;
  /** Changes are waiting for the next backup. */
  pending: boolean;
  /** No copy for more than a day although there should be one, or the shared copy belongs to another installation. */
  late: boolean;
  off?: boolean;
  installation: string;
}

export interface BackupOptions {
  log?: (m: string) => void;
  /** Quiet time after a change before a backup. */
  delayMs?: number;
  /** Changes that keep coming put a backup off no longer than this. */
  maxWaitMs?: number;
}

export class Backup {
  private timer?: NodeJS.Timeout;
  private daily?: NodeJS.Timeout;
  private running: Promise<boolean> | null = null;
  private dirtySince = 0;
  private failures = 0;
  private closed = false;
  private readonly startedAt = Date.now();
  private state: { last_at?: string; last_error?: string; refused?: boolean };
  private readonly log: (m: string) => void;
  private readonly delayMs: number;
  private readonly maxWaitMs: number;

  constructor(private readonly db: Db, private readonly store: ObjectStore, private readonly dataDir: string, o: BackupOptions = {}) {
    this.log = o.log ?? (() => undefined);
    this.delayMs = o.delayMs ?? 60_000;
    this.maxWaitMs = o.maxWaitMs ?? 10 * 60_000;
    this.state = db.setting(STATUS) ?? {};
    db.onChange = () => this.changed();
  }

  /** This index's id; made when first needed (undefined while the database cannot be written). */
  private installation(): string | undefined {
    const had = this.db.setting<string>(ID);
    if (had) return had;
    const id = newId();
    try { this.db.putSetting(ID, id, { quiet: true }); } catch { return undefined; }
    return id;
  }

  /** Catches up on what the last process left, and looks once a day that backups still work. */
  start() {
    if (this.db.setting(OFF)) return this.log("this index was restored to try it out: it is not backed up");
    if (this.db.setting(DIRTY) || this.db.setting(TAKES_OVER)) this.changed();
    // Checked hourly: a laptop sleeps through a daily timer.
    this.daily = setInterval(() => this.checkDaily(), 3_600_000);
    this.daily.unref();
    setTimeout(() => this.checkDaily(), this.delayMs).unref();
  }

  private checkDaily() {
    const due = !this.state.last_at || Date.now() - Date.parse(this.state.last_at) >= DAY;
    if (due && !this.dirtySince && !this.closed) void this.run({ unchanged: true });
  }

  /** The database changed (called by Db): back up after a quiet minute, or after ten busy ones. */
  private changed() {
    if (this.closed) return;
    if (!this.dirtySince) {
      this.dirtySince = Date.now();
      try { this.db.putSetting(DIRTY, true, { quiet: true }); } catch { /* the change itself fails too */ }
    }
    if (this.failures) return; // the next try is set already
    this.schedule(Math.min(this.delayMs, Math.max(0, this.dirtySince + this.maxWaitMs - Date.now())));
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), ms);
    this.timer.unref();
  }

  /** On shutdown: a last backup if there is something to back up, within `deadlineMs`. */
  async close(deadlineMs = 4000) {
    clearInterval(this.daily);
    clearTimeout(this.timer);
    const left = this.dirtySince || this.running ? this.flush() : Promise.resolve();
    let t: NodeJS.Timeout | undefined;
    const late = new Promise<void>((r) => { t = setTimeout(() => (this.log("the last backup did not finish in time: it is made at the next start"), r()), deadlineMs); });
    await Promise.race([left, late]);
    clearTimeout(t);
    clearTimeout(this.timer);
    this.closed = true;
  }

  /** Runs a pending backup now. */
  async flush() {
    await this.running;
    if (this.dirtySince) await this.run();
  }

  /**
   * Makes a backup; false when it failed (see status). `takeOver`: also when another installation
   * owns the shared copy. `unchanged`: only the shared copy, nothing new for the daily ones (the key
   * for storage cannot delete, so they would pile up).
   */
  run(o: { takeOver?: boolean; unchanged?: boolean } = {}): Promise<boolean> {
    this.running ??= this.attempt(o).finally(() => (this.running = null));
    return this.running;
  }

  status(): BackupStatus {
    const off = !!this.db.setting(OFF);
    const age = this.state.last_at ? Date.now() - Date.parse(this.state.last_at) : Number.POSITIVE_INFINITY;
    // Just started after a long sleep: the first backup may still be on its way.
    const late = age > LATE_MS && (!!this.state.last_error || Date.now() - this.startedAt > LATE_MS - DAY);
    return {
      last_at: this.state.last_at, last_error: this.state.last_error, pending: !!this.dirtySince,
      late: !off && (late || !!this.state.refused), ...(off ? { off } : {}), installation: this.db.setting<string>(ID) ?? "",
    };
  }

  private async attempt(o: { takeOver?: boolean; unchanged?: boolean }): Promise<boolean> {
    clearTimeout(this.timer);
    const since = this.dirtySince;
    this.dirtySince = 0; // what changes from here on is for the next one
    try {
      if (this.db.setting(OFF)) return false;
      const refused = await this.upload(!!o.takeOver, !o.unchanged);
      this.failures = 0;
      this.state = { last_at: new Date().toISOString(), ...(refused ? { last_error: refused, refused: true } : {}) };
      this.remember(!this.dirtySince);
      // A change that came in meanwhile set its own timer.
      return true;
    } catch (e) {
      this.dirtySince ||= since || Date.now();
      this.failures++;
      this.state = { ...this.state, last_error: (e as Error).message };
      this.remember(false);
      this.log(`backup failed: ${(e as Error).message}`);
      if (!this.closed) this.schedule(Math.min(3_600_000, this.delayMs * 2 ** Math.min(this.failures, 10)));
      return false;
    }
  }

  private remember(clean: boolean) {
    try {
      this.db.putSetting(STATUS, this.state, { quiet: true });
      if (clean) this.db.putSetting(DIRTY, undefined, { quiet: true });
    } catch { /* shown from memory until the process ends */ }
  }

  /** Returns why the shared copy was left alone, if it was. */
  private async upload(takeOver: boolean, daily: boolean): Promise<string | undefined> {
    const id = this.installation();
    if (!id) throw new Error("the server cannot write its database");
    const tmp = join(this.dataDir, `backup-${process.pid}.sqlite`);
    let body: Buffer;
    try {
      rmSync(tmp, { force: true });
      this.db.sql.prepare("VACUUM INTO ?").run(tmp);
      body = readFileSync(tmp);
    } finally {
      rmSync(tmp, { force: true });
    }
    const day = new Date().toISOString().slice(0, 10);
    const other = takeOver ? undefined : await this.ownedByOther(id);
    if (other) await this.store.put(`backups/${id}/moodforge-latest.sqlite`, body, TYPE);
    else {
      // The owner first: should this end half-way, the next run sees its own mark and finishes.
      await this.store.put(OWNER, Buffer.from(JSON.stringify({ installation: id, at: new Date().toISOString() } satisfies Owner)), "application/json");
      await this.store.put(LATEST, body, TYPE);
      if (this.db.setting(TAKES_OVER)) this.db.putSetting(TAKES_OVER, undefined, { quiet: true });
    }
    if (daily) await this.store.put(`backups/${id}/moodforge-${day}.sqlite`, body, TYPE);
    this.log(other ? `backup: ${other}` : `library index backed up (${Math.round(body.length / 1024)} KB)`);
    return other;
  }

  private async ownedByOther(id: string): Promise<string | undefined> {
    const HOW = "If this server is the right one, run: npm run backup -w @moodforge/server -- --take-over. If not, give it a storage prefix of its own (S3_PREFIX).";
    const owner = await readOwner(this.store);
    if (owner) {
      if (owner.installation === id || owner.installation === this.db.setting<string>(TAKES_OVER)) return undefined;
      return `The shared backup belongs to another moodforge server (last written ${owner.at.slice(0, 16).replace("T", " ")} UTC), so it was left alone. This server's copies are in backups/${id}/. ${HOW}`;
    }
    // Written by a version that left no name: ours if it holds nothing this index does not have.
    const latest = await this.store.get(LATEST);
    if (!latest || this.db.setting(TAKES_OVER)) return undefined;
    const missing = this.missingHere(latest);
    if (!missing) return undefined;
    return `The shared backup holds ${missing} file(s) or adventure(s) this server does not know: it seems to come from another moodforge server and was left alone. This server's copies are in backups/${id}/. ${HOW}`;
  }

  /** Files and adventures in a backup that this index does not have. */
  private missingHere(body: Buffer): number {
    const tmp = join(this.dataDir, `backup-check-${process.pid}.sqlite`);
    writeFileSync(tmp, body);
    let old: DatabaseSync | undefined;
    try {
      old = new DatabaseSync(tmp, { readOnly: true });
      const ids = (t: string) => (old!.prepare(`SELECT id FROM ${t}`).all() as { id: string }[]).map((r) => r.id);
      return ids("assets").filter((x) => !this.db.asset(x)).length + ids("adventures").filter((x) => !this.db.adventure(x)).length;
    } catch {
      return 0; // damaged: nothing worth keeping
    } finally {
      old?.close();
      rmSync(tmp, { force: true });
    }
  }
}

async function readOwner(store: ObjectStore): Promise<Owner | undefined> {
  const b = await store.get(OWNER);
  try {
    const o = b && (JSON.parse(b.toString("utf8")) as Partial<Owner>);
    return o && typeof o.installation === "string" && typeof o.at === "string" ? (o as Owner) : undefined;
  } catch {
    return undefined;
  }
}

// ---- restoring ----

export interface RestoredIndex { key: string; assets: number; adventures: number; bytes: number }

/** The daily copies in storage, newest first; with several installations, the shared copy's owner first per day. */
export async function dailyBackups(store: ObjectStore): Promise<{ day: string; key: string }[]> {
  const owner = (await readOwner(store))?.installation;
  const rank = (k: string) => (owner && k.startsWith(`backups/${owner}/`) ? 0 : k.split("/").length === 2 ? 1 : 2);
  return (await store.list("backups/"))
    .flatMap((key) => { const m = /\/moodforge-(\d{4}-\d{2}-\d{2})\.sqlite$/.exec(key); return m ? [{ day: m[1], key }] : []; })
    .sort((a, b) => b.day.localeCompare(a.day) || rank(a.key) - rank(b.key));
}

/**
 * Puts a backup in place of the index at `dbPath`. It is written next to it, checked, prepared and
 * only then given its name; an index that is there is moved aside with its journal, never deleted.
 * The restored index starts no waiting job and gets an id of its own (see the top of this file);
 * `tryOut` keeps it from ever being backed up.
 */
export async function restoreIndex(dbPath: string, store: ObjectStore, key: string, o: { tryOut?: boolean } = {}): Promise<RestoredIndex & { moved?: string }> {
  const body = await store.get(key);
  if (!body) throw new Error(`There is no backup ${key}.`);
  const tmp = `${dbPath}.restoring`;
  for (const x of ["", "-wal", "-shm", "-journal"]) rmSync(tmp + x, { force: true });
  try {
    writeFileSync(tmp, body, { flush: true });
    const found = prepare(tmp, key, (await readOwner(store))?.installation ?? "", !!o.tryOut);
    const moved = moveAside(dbPath);
    renameSync(tmp, dbPath);
    return { ...found, key, bytes: body.length, moved };
  } finally {
    for (const x of ["", "-wal", "-shm", "-journal"]) rmSync(tmp + x, { force: true });
  }
}

/** Checks a downloaded index and marks it as restored. Throws when it is damaged or too new. */
function prepare(file: string, key: string, owner: string, tryOut: boolean): { assets: number; adventures: number } {
  let sql: DatabaseSync | undefined;
  try {
    sql = new DatabaseSync(file);
    const check = sql.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    if (check.integrity_check !== "ok") throw new Error(check.integrity_check);
    const version = Number((sql.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (version > SCHEMA_VERSION) throw new Error("it was written by a newer moodforge; update this one first");
    const count = (t: string) => Number((sql!.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    const found = { assets: count("assets"), adventures: count("adventures") };
    sql.exec("BEGIN; CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
    const set = sql.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
    const from = (sql.prepare("SELECT value FROM settings WHERE key = ?").get(ID) as { value: string } | undefined)?.value;
    set.run(ID, JSON.stringify(newId()));
    // The owner now, not the one in the copy: a chain of moves ends with the last one.
    set.run(TAKES_OVER, JSON.stringify(owner || (from ? JSON.parse(from) : "unknown")));
    set.run(RESTORE_HOLD, "true");
    if (tryOut) set.run(OFF, "true");
    sql.prepare("DELETE FROM settings WHERE key IN (?, ?)").run(STATUS, DIRTY);
    sql.exec("COMMIT");
    return found;
  } catch (e) {
    throw new Error(`The backup ${key} cannot be used: ${(e as Error).message}`);
  } finally {
    sql?.close();
  }
}

/**
 * An index and its journal files get another name. Also without an index: a journal left behind
 * (-wal) would be replayed into the restored one and damage it.
 */
function moveAside(dbPath: string): string | undefined {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const to = join(dirname(dbPath), `${basename(dbPath)}.before-restore-${stamp}`);
  let moved: string | undefined;
  for (const x of ["", "-wal", "-shm"]) if (existsSync(dbPath + x)) { renameSync(dbPath + x, to + x); moved = to; }
  return moved;
}

/**
 * Gives a machine without an index the latest one from storage; undefined when there is nothing to
 * restore. A damaged latest copy is passed over for the newest daily one that is sound. When none
 * is, it throws: starting with an empty library would hide what happened.
 */
export async function restoreIfMissing(dbPath: string, store: ObjectStore, log: (m: string) => void = () => undefined): Promise<RestoredIndex | undefined> {
  if (existsSync(dbPath)) return undefined;
  if (!(await store.exists(LATEST))) return undefined;
  const errors: string[] = [];
  const attempt = async (key: string) => {
    try { return await restoreIndex(dbPath, store, key); } catch (e) {
      // Storage out of reach says nothing about the copy: an older one must not take its place.
      if (e instanceof StorageError) throw e;
      errors.push((e as Error).message);
      log((e as Error).message);
      return undefined;
    }
  };
  const latest = await attempt(LATEST);
  if (latest) return latest;
  for (const d of (await dailyBackups(store)).slice(0, 10)) {
    const r = await attempt(d.key);
    if (r) return r;
  }
  throw new Error(`The library index could not be restored from storage. ${errors[0]} See docs/s3-setup.md, "Restoring the index".`);
}
