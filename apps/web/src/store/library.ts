// Local library: imported files and test tones. Files go to OPFS, metadata to IndexedDB.

import { newId, normalisationGain, type Asset, type AssetKind } from "@moodforge/domain";
import { probe } from "../audio/loudness";
import * as db from "./db";

export const ACCEPT = ".mp3,.wav,.ogg,.oga,.flac,.m4a,.aac,.opus,.webm,audio/*";

export class InvalidFile extends Error {
  constructor(readonly filename: string) {
    super(`“${filename}” is not an audio file this browser can play. Use MP3, WAV, OGG, FLAC or M4A.`);
  }
}

export class Library {
  private map = new Map<string, Asset>();
  private listeners = new Set<() => void>();

  async load() {
    for (const a of await db.assets.all()) this.map.set(a.id, a);
    this.changed();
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

  /** Set by the app: downloads a file of the server library, found by its content hash. */
  fetcher: ((a: Asset) => Promise<Blob>) | null = null;
  private fetching = new Map<string, Promise<Blob | undefined>>();

  /** The file of an asset. One this browser only lists (`remote`) is fetched from the server library now. */
  async blob(id: string) {
    const a = this.map.get(id);
    if (!a) return undefined;
    const got = await db.files.get(a.file);
    // An empty file, or one of the wrong size, is left over from a write that failed: it counts as missing.
    const have = got && got.size > 0 && (!a.bytes || got.size === a.bytes) ? got : undefined;
    if (have) return have;
    if (!a.remote && !(got && a.sha256)) return undefined;
    return this.fetchRemote(a);
  }

  /** Several askers share one download; a failed one (offline, no room) can be tried again later. */
  private fetchRemote(a: Asset): Promise<Blob | undefined> {
    const running = this.fetching.get(a.id);
    if (running) return running;
    const run = (async () => {
      if (!this.fetcher) return undefined;
      try {
        const blob = await this.fetcher(a);
        // Only the file the library means is stored: a cut-off or wrong download is not. A page
        // that is not served securely cannot hash (no crypto.subtle): there the size has to do,
        // or nothing could be fetched at all.
        const wrong = !a.sha256 ? false : canHash() ? (await sha256(blob)) !== a.sha256 : !!a.bytes && blob.size !== a.bytes;
        if (wrong) throw new Error("download does not match its content hash");
        await this.keep(a, blob);
        return blob;
      } catch {
        return undefined;
      } finally {
        this.fetching.delete(a.id);
      }
    })();
    this.fetching.set(a.id, run);
    return run;
  }

  /** Stores the file of an asset this browser only listed, and measures it if that was not done. */
  private async keep(a: Asset, blob: Blob) {
    await db.files.put(a.file, blob);
    const next: Asset = { ...(this.map.get(a.id) ?? a), bytes: blob.size };
    delete next.remote;
    if (next.loudness_lufs === undefined || (isMusic(next) && next.audible_end_ms === undefined)) {
      const m = await probe(blob);
      next.loudness_lufs ??= m.lufs;
      if (isMusic(next)) next.audible_end_ms ??= m.end_ms ?? 0;
    }
    await this.update(next);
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
    catch (e) {
      if ((e as DOMException).name === "QuotaExceededError")
        throw new Error("This browser has no room for more sound files. Free disk space, or delete what you no longer need under Settings › This browser.");
      throw e;
    }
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
    await db.assets.put(a);
    this.map.set(id, a);
    this.changed();
    return a;
  }

  /** Fetches those of the given files that are still only listed, one after another. Returns how many could not be fetched. */
  async fetchAll(ids: string[], progress?: (done: number, total: number) => void): Promise<number> {
    const todo = [...new Set(ids)].map((id) => this.map.get(id)).filter((a): a is Asset => !!a?.remote);
    let failed = 0;
    for (const [i, a] of todo.entries()) {
      progress?.(i, todo.length);
      if (!(await this.blob(a.id))) failed++;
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
      if ((e as DOMException).name === "QuotaExceededError")
        throw new Error("This browser has no room for more sound files. Free disk space, or delete what you no longer need under Settings › This browser.");
      throw e;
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
        ...a,
        loudness_lufs: a.loudness_lufs ?? m.lufs ?? Number.NaN,
        ...(isMusic(a) ? { audible_end_ms: m.end_ms ?? 0 } : {}),
      });
      onEach();
    }
  }

  async update(a: Asset) {
    await db.assets.put(a);
    this.map.set(a.id, a);
    this.changed();
  }

  async remove(id: string) {
    const a = this.map.get(id);
    if (!a) return;
    await db.files.delete(a.file);
    await db.assets.delete(id);
    this.map.delete(id);
    this.changed();
  }

  async clear() {
    await db.clearAll();
    this.map.clear();
    this.changed();
  }
}

/** Music and stingers get their audible end measured (crossfades start there, not at the file end). */
function isMusic(a: Asset) { return a.kind === "music" || a.kind === "stinger"; }

/** The title a file gets from its name: "tavern_theme-02.mp3" becomes "tavern theme 02". */
export const titleOf = (filename: string) => filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();

/** The content hash the server library names files by. */
/** Whether this page can hash at all: only one served securely (https, or localhost) can. */
export const canHash = () => !!globalThis.crypto?.subtle;

export async function sha256(b: Blob): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", await b.arrayBuffer());
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
