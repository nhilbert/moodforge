// Ingest into the shared library: hash, store under audio/<sha256>.<ext>, measure, index.
// The same file stored twice collapses to one asset (content addressing).

import { createHash } from "node:crypto";
import { guessCategory, mentionsDoor, newId, type Asset } from "@moodforge/domain";
import { analyse } from "./audio";
import type { Db } from "./db";
import type { UrlSigner } from "./signer";
import { contentTypeOf, type ObjectStore } from "./store/types";

export type IngestMeta = Omit<Partial<Asset>, "id" | "file" | "format" | "bytes" | "sha256" | "object_key"> & Pick<Asset, "kind" | "title" | "source">;

export class LibraryService {
  /** Called after the index changed (backups). */
  onChange: () => void = () => undefined;

  constructor(private readonly db: Db, readonly store: ObjectStore, readonly signer: UrlSigner) {}

  async ingest(body: Buffer, format: string, meta: IngestMeta): Promise<{ asset: Asset; duplicate: boolean }> {
    const ext = format.toLowerCase().replace(/^\./, "").replace("mpeg", "mp3");
    const sha256 = createHash("sha256").update(body).digest("hex");
    const existing = this.db.assetBySha(sha256);
    if (existing) return { asset: existing, duplicate: true };

    const object_key = `audio/${sha256}.${ext}`;
    if (!(await this.store.exists(object_key))) await this.store.put(object_key, body, contentTypeOf(ext));
    const m = await analyse(body);
    const asset: Asset = {
      status: "active",
      created_at: new Date().toISOString(),
      vocals: meta.kind === "music" || meta.kind === "stinger" ? "none" : undefined,
      ...meta,
      id: newId(),
      file: `${sha256}.${ext}`,
      format: ext,
      bytes: body.length,
      sha256,
      object_key,
      duration_ms: m?.duration_ms ?? meta.duration_ms,
      loudness_lufs: m?.loudness_lufs ?? meta.loudness_lufs,
    };
    if (asset.kind !== "music" && asset.kind !== "stinger" && !asset.category) asset.category = guessCategory(asset.description ?? asset.title, asset.kind);
    this.db.putAsset(asset);
    this.onChange();
    return { asset, duplicate: false };
  }

  /** Remembers a request text the GM accepted this asset for (at most 12, newest last). */
  addAlias(id: string, text: string) {
    const a = this.db.asset(id);
    const t = text.trim();
    if (!a || !t || t === a.description || a.aliases?.includes(t)) return;
    this.db.putAsset({ ...a, aliases: [...(a.aliases ?? []), t].slice(-12) });
    this.onChange();
  }

  /**
   * Gives every sound effect and ambience asset without a category one (guessed from its
   * description) and returns how many were changed. Runs on start; idempotent.
   *
   * Once per library it also puts right what an earlier guess got wrong (door categories, below).
   * Only once: nothing records whether a category was guessed or chosen, so on later starts a door
   * category is taken as chosen (by the planner, an upload or the GM) and left alone. Guessed again
   * on every start, a chosen one changed with the next restart and its plan line no longer found
   * its sound.
   */
  migrateCategories(): number {
    const DOORS_DONE = "migration:door-categories";
    const doors = !this.db.setting<boolean>(DOORS_DONE);
    let n = 0;
    for (const a of this.db.assets()) {
      if (a.kind === "music" || a.kind === "stinger") continue;
      // An earlier guess filed sounds under doors for a material alone ("coins on a wooden table");
      // the category is a hard filter in matching, so such sounds were never found. Guessed again.
      const text = a.description ?? a.title;
      if (doors && a.category?.startsWith("door-") && !mentionsDoor(text)) {
        const next = guessCategory(text, a.kind);
        if (next !== a.category) { this.db.putAsset({ ...a, category: next }); n++; }
        continue;
      }
      if (a.category) continue;
      this.db.putAsset({ ...a, category: guessCategory(a.description ?? a.title, a.kind) });
      n++;
    }
    if (doors) this.db.putSetting(DOORS_DONE, true);
    if (n) this.onChange();
    return n;
  }

  /**
   * Changes what the library says about a file. A file filed under another kind (music to sound,
   * say) gets what that kind needs: a sound or ambience a category (guessed unless given), music
   * a vocals label.
   */
  update(id: string, patch: Partial<Pick<Asset, "kind" | "title" | "description" | "tags" | "status" | "vocals" | "moods" | "family_id" | "role" | "category" | "intensity" | "aliases" | "loop">>): Asset | undefined {
    const a = this.db.asset(id);
    if (!a) return undefined;
    const next = { ...a, ...patch, id: a.id };
    const music = next.kind === "music" || next.kind === "stinger";
    if (!music && !next.category) next.category = guessCategory(next.description ?? next.title, next.kind);
    if (music && !next.vocals) next.vocals = "none";
    this.db.putAsset(next);
    this.onChange();
    return next;
  }

  url(a: Asset, expiresInS = 3600): string {
    return this.signer.url(a.object_key!, expiresInS);
  }
}
