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

  async blob(id: string) {
    const a = this.map.get(id);
    return a ? db.files.get(a.file) : undefined;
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
    const title = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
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
