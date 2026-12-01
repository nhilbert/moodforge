// Local library: imported files and test tones. Files go to OPFS, metadata to IndexedDB.

import { newId, type Asset, type AssetKind } from "@moodforge/domain";
import * as db from "./db";

export const ACCEPT = ".mp3,.wav,.ogg,.oga,.flac,.m4a,.aac,.opus,.webm,audio/*";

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
    await db.files.put(a.file, blob);
    await db.assets.put(a);
    this.map.set(id, a);
    this.changed();
    return a;
  }

  async importFile(f: File, kind: AssetKind): Promise<Asset> {
    const ext = f.name.split(".").pop()?.toLowerCase() || "bin";
    const title = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    return this.add(f, kind, title, "imported", { format: ext });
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
