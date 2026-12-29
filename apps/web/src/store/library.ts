// Local library: imported files and test tones. Files go to OPFS, metadata to IndexedDB.

import { newId, normalisationGain, type Asset, type AssetKind } from "@moodforge/domain";
import { probe } from "../audio/loudness";
import * as db from "./db";
import { ApiError, codeOf, isFull, NO_ROOM, type ErrorCode } from "./errors";
import { hearTabs } from "./tabs";
import { canHash, freeRoom, sha256 } from "./transfer";

export { canHash, sha256 };

export const ACCEPT = ".mp3,.wav,.ogg,.oga,.flac,.m4a,.aac,.opus,.webm,audio/*";

export class InvalidFile extends Error {
  constructor(readonly filename: string) {
    super(`“${filename}” is not an audio file this browser can play. Use MP3, WAV, OGG, FLAC or M4A.`);
  }
}

/** Why a file is not here although it was asked for. */
export interface Missing { code: ErrorCode; text: string; at: number; tries: number }

export class Library {
  private map = new Map<string, Asset>();
  private listeners = new Set<() => void>();

  constructor() {
    // The other tabs of this browser write to the same store: what they add, label or delete counts here too.
    hearTabs((m) => {
      if (m.is === "asset") void db.assets.get(m.id).then((a) => {
        if (a) this.map.set(a.id, a); else { this.map.delete(m.id); this.stopFetch(m.id); }
        this.changed();
      }, () => undefined);
      if (m.is === "cleared") this.forget();
    });
  }

  async load() {
    for (const a of await db.assets.all()) this.map.set(a.id, a);
    this.changed();
  }

  /** Reads the entries another tab may have added meanwhile. */
  async refresh() {
    let more = false;
    for (const a of await db.assets.all()) if (!this.map.has(a.id)) { this.map.set(a.id, a); more = true; }
    if (more) this.changed();
  }

  get(id: string | null | undefined) { return id ? this.map.get(id) : undefined; }
  all() { return [...this.map.values()]; }
  byKind(...k: AssetKind[]) { return this.all().filter((a) => k.includes(a.kind) && a.status === "active"); }
  get size() { return this.map.size; }

  onChange(f: () => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  private changed() { for (const f of this.listeners) f(); }

  /** Linear playback gain that brings the asset to the loudness target. */
  trim(id: string) { return normalisationGain(this.map.get(id)?.loudness_lufs); }
  /** Where the sound of a music file ends, in seconds; undefined when not measured. */
  end(id: string) { const ms = this.map.get(id)?.audible_end_ms; return ms ? ms / 1000 : undefined; }

  /** Set by the app: downloads a file of the server library, found by its content hash, and checks it. */
  fetcher: ((a: Asset, signal: AbortSignal) => Promise<Blob>) | null = null;
  private fetching = new Map<string, { run: Promise<Blob | undefined>; ctl: AbortController }>();
  private missing = new Map<string, Missing>();
  /** The storage was full with this much room left: no download is tried until there is more. */
  private fullAt: number | null = null;

  /** Why the file is not here, when the last attempt to fetch it failed. */
  why(id: string) { return this.missing.get(id); }

  /** The file as it lies in this browser. An empty one, or one of the wrong size, is left over from a write that failed: it counts as missing. */
  private async stored(a: Asset) {
    const got = await db.files.get(a.file);
    return got && got.size > 0 && (!a.bytes || got.size === a.bytes) ? got : undefined;
  }

  /** The file of an asset. One that is not here (only listed, or lost from this browser) is fetched from the server library now. */
  async blob(id: string) {
    const a = this.map.get(id);
    if (!a) return undefined;
    const have = await this.stored(a);
    if (have) return have;
    if (!a.remote && !a.sha256) return undefined;
    return this.fetchRemote(a);
  }

  /** Several askers share one download; a failed one can be tried again later (`why` says what was wrong). */
  private fetchRemote(a: Asset): Promise<Blob | undefined> {
    const running = this.fetching.get(a.id);
    if (running) return running.run;
    if (!this.fetcher) return Promise.resolve(undefined);
    const ctl = new AbortController();
    const run = (async () => {
      let blob: Blob | undefined;
      try {
        blob = await this.fetcher!(a, ctl.signal);
        await this.keep(a, blob);
        this.missing.delete(a.id);
        return blob;
      } catch (e) {
        if (!this.map.has(a.id)) return undefined; // deleted meanwhile
        const full = isFull(e);
        if (full) this.fullAt = (await freeRoom()) ?? 0;
        this.missing.set(a.id, {
          code: full ? "full" : codeOf(e) ?? "internal", text: full ? NO_ROOM : (e as Error).message,
          at: Date.now(), tries: (this.missing.get(a.id)?.tries ?? 0) + 1,
        });
        // No room to keep it: whoever asked can still play it this once.
        return full ? blob : undefined;
      } finally {
        this.fetching.delete(a.id);
      }
    })();
    this.fetching.set(a.id, { run, ctl });
    return run;
  }
  private stopFetch(id: string) { this.fetching.get(id)?.ctl.abort(); this.missing.delete(id); }

  /** Stores the file of an asset this browser only listed, and measures it if that was not done. */
  private async keep(a: Asset, blob: Blob) {
    const next: Asset = { ...a, bytes: blob.size };
    delete next.remote;
    if (next.loudness_lufs === undefined || (isMusic(next) && next.audible_end_ms === undefined)) {
      const m = await probe(blob);
      next.loudness_lufs ??= m.lufs;
      if (isMusic(next)) next.audible_end_ms ??= m.end_ms ?? 0;
    }
    if (this.map.has(a.id)) await db.files.put(a.file, blob);
    // Deleted while it was on its way: it does not come back.
    const now = this.map.get(a.id);
    if (!now) { await db.files.delete(a.file); throw new ApiError(`“${a.title}” was deleted.`, "stopped"); }
    // Labels changed during the download stay.
    const entry: Asset = { ...now, bytes: next.bytes, loudness_lufs: now.loudness_lufs ?? next.loudness_lufs, audible_end_ms: now.audible_end_ms ?? next.audible_end_ms };
    delete entry.remote;
    await this.update(entry);
  }

  /**
   * A file this browser only lists, given by hand (dropped or picked) instead of fetched: stored
   * as that asset's file. The caller has made sure it is the same content (by hash).
   */
  async fill(id: string, blob: Blob): Promise<Asset | undefined> {
    const a = this.map.get(id);
    if (!a) return undefined;
    if (!a.remote) return a;
    try { await this.keep(a, blob); }
    catch (e) { throw isFull(e) ? new ApiError(NO_ROOM, "full") : e; }
    return this.map.get(id);
  }

  /**
   * Lists a file of the server library that this browser does not hold yet, so scenes can refer to
   * it at once; the file itself comes when it is first needed. Returns the copy already here, if any.
   */
  async placeholder(server: Asset): Promise<Asset> {
    const have = server.sha256 ? this.all().find((x) => x.sha256 === server.sha256) : undefined;
    if (have) return have;
    const id = newId();
    const { provenance: _p, object_key: _o, ...meta } = server;
    const a: Asset = { ...meta, id, file: `${id}.${server.format}`, status: "active", remote: true };
    // Listed before it is stored: two askers at once must not make two entries, and "Delete
    // everything" in between must find it.
    this.map.set(id, a);
    try { await db.assets.put(a); } catch (e) { this.map.delete(id); throw isFull(e) ? new ApiError(NO_ROOM, "full") : e; }
    this.changed();
    return a;
  }

  /**
   * Looks whether the given files really are here, and marks those that are gone (the browser cleared
   * some, a write failed) as only listed, so they are fetched again. Files that are only here and gone
   * cannot be: they are counted as lost.
   */
  async check(ids: string[]): Promise<{ here: number; toFetch: string[]; lost: string[] }> {
    const out = { here: 0, toFetch: [] as string[], lost: [] as string[] };
    for (const id of new Set(ids)) {
      const a = this.map.get(id);
      if (!a) { out.lost.push(id); continue; }
      if (!a.remote && (await this.stored(a))) { out.here++; continue; }
      if (!a.remote && !a.sha256) { out.lost.push(id); continue; }
      if (!a.remote) await this.update({ ...a, remote: true });
      out.toFetch.push(id);
    }
    return out;
  }

  /** Whether a file that could not be fetched is left alone for now. */
  private async wait(a: Asset): Promise<boolean> {
    const m = this.missing.get(a.id);
    if (this.fullAt !== null) {
      const room = await freeRoom();
      if (room === undefined || room <= this.fullAt + 1024 * 1024) { this.missing.set(a.id, { code: "full", text: NO_ROOM, at: Date.now(), tries: m?.tries ?? 1 }); return true; }
      this.fullAt = null;
    }
    // Gone from the server, or damaged there: asked for again after 5 minutes, then ever more rarely.
    return !!m && ["not_found", "damaged"].includes(m.code) && Date.now() - m.at < 5 * 60_000 * 6 ** Math.min(3, m.tries - 1);
  }

  /**
   * Fetches those of the given files that are still only listed, one after another. Returns the ones
   * that could not be fetched. `again`: the GM asked for it, so nothing is left alone.
   */
  async fetchAll(ids: string[], progress?: (done: number, total: number) => void, again = false): Promise<Asset[]> {
    const todo = [...new Set(ids)].map((id) => this.map.get(id)).filter((a): a is Asset => !!a?.remote)
      // Those that failed before go last, so that one the server cannot deliver holds up no other.
      .sort((a, b) => (this.missing.get(a.id)?.tries ?? 0) - (this.missing.get(b.id)?.tries ?? 0));
    if (again) this.fullAt = null;
    const failed: Asset[] = [];
    let stop: Missing | undefined, offline = 0;
    for (const [i, a] of todo.entries()) {
      progress?.(i, todo.length);
      if (!this.map.get(a.id)?.remote) continue; // deleted, or fetched by someone else meanwhile
      // What stopped this one stops the next as well (no connection, no room, no sign-in).
      if (stop) { this.missing.set(a.id, { ...stop, tries: this.missing.get(a.id)?.tries ?? 0 }); failed.push(a); continue; }
      if (!again && (await this.wait(a))) { failed.push(a); continue; }
      await this.blob(a.id);
      const now = this.map.get(a.id);
      if (!now?.remote) { offline = 0; continue; }
      failed.push(now);
      const m = this.missing.get(a.id);
      // No answer for one file may be that file's trouble; for two in a row it is the connection's.
      offline = m?.code === "offline" ? offline + 1 : 0;
      if (m && (offline >= 2 || ["signin", "auth", "full"].includes(m.code))) stop = m;
    }
    if (todo.length) progress?.(todo.length, todo.length);
    return failed;
  }

  async add(blob: Blob, kind: AssetKind, title: string, source: Asset["source"], extra: Partial<Asset> = {}): Promise<Asset> {
    const id = newId();
    const ext = (extra.format ?? (blob.type.split("/")[1] || "bin")).replace("mpeg", "mp3").replace("x-wav", "wav");
    const a: Asset = {
      id, kind, title, source,
      file: `${id}.${ext}`,
      format: ext,
      bytes: blob.size,
      status: "active",
      created_at: new Date().toISOString(),
      vocals: kind === "music" || kind === "stinger" ? "none" : undefined,
      ...extra,
    };
    if (a.loudness_lufs === undefined || (isMusic(a) && a.audible_end_ms === undefined)) {
      const m = await probe(blob);
      a.loudness_lufs ??= m.lufs;
      if (isMusic(a)) a.audible_end_ms ??= m.end_ms ?? 0;
    }
    try {
      await db.files.put(a.file, blob);
      await db.assets.put(a);
    } catch (e) {
      await db.files.delete(a.file).catch(() => undefined); // a file nothing lists would only take up room
      throw isFull(e) ? new ApiError(NO_ROOM, "full") : e;
    }
    this.map.set(id, a);
    this.changed();
    return a;
  }

  /** Imports a file the GM picked; refuses anything this browser cannot decode. */
  async importFile(f: File, kind: AssetKind): Promise<Asset> {
    const ext = f.name.split(".").pop()?.toLowerCase() || "bin";
    const title = titleOf(f.name);
    const p = await probe(f);
    if (!p.playable) throw new InvalidFile(f.name);
    return this.add(f, kind, title, "imported", { format: ext, loudness_lufs: p.lufs, ...(kind === "music" || kind === "stinger" ? { audible_end_ms: p.end_ms ?? 0 } : {}) });
  }

  /** Measure files stored before loudness measurement existed. Runs once per file, one at a time. */
  async measureMissing(onEach: () => void = () => {}) {
    for (const a of this.all()) {
      const needEnd = isMusic(a) && a.audible_end_ms === undefined;
      if (a.loudness_lufs !== undefined && !needEnd) continue;
      const b = await db.files.get(a.file);
      if (!b) continue;
      const m = await probe(b);
      // NaN and 0 mark "tried, undecodable" so a file is not retried on every start.
      await this.update({
        ...(this.map.get(a.id) ?? a),
        loudness_lufs: a.loudness_lufs ?? m.lufs ?? Number.NaN,
        ...(isMusic(a) ? { audible_end_ms: m.end_ms ?? 0 } : {}),
      });
      onEach();
    }
  }

  /** Stores a changed entry. One that was deleted meanwhile stays deleted. */
  async update(a: Asset) {
    if (!this.map.has(a.id)) return;
    await db.assets.put(a);
    if (!this.map.has(a.id)) return;
    this.map.set(a.id, a);
    this.changed();
  }

  async remove(id: string) {
    const a = this.map.get(id);
    if (!a) return;
    // First out of the list: whatever still works on the file finds it gone.
    this.map.delete(id);
    this.stopFetch(id);
    this.fullAt = null;
    await db.files.delete(a.file);
    await db.assets.delete(id);
    this.changed();
  }

  /**
   * Deletes only the file: the server library has it, and it is fetched again when it is needed. The
   * caller makes sure that the server really has it.
   */
  async removeHere(id: string) {
    const a = this.map.get(id);
    if (!a?.sha256 || a.remote) return;
    // The entry first: a listed file that is still here is harmless, a missing one that counts as here is not.
    await this.update({ ...a, remote: true });
    await db.files.delete(a.file);
    this.fullAt = null;
  }

  private forget() {
    for (const f of this.fetching.values()) f.ctl.abort();
    this.map.clear();
    this.missing.clear();
    this.fullAt = null;
    this.changed();
  }

  async clear() {
    this.forget();
    await db.clearAll();
    this.changed();
  }
}

/** Music and stingers get their audible end measured (crossfades start there, not at the file end). */
function isMusic(a: Asset) { return a.kind === "music" || a.kind === "stinger"; }

/** The title a file gets from its name: "tavern_theme-02.mp3" becomes "tavern theme 02". */
export const titleOf = (filename: string) => filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
