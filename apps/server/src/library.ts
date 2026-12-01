// Ingest into the shared library: hash, store under audio/<sha256>.<ext>, measure, index.
// The same file stored twice collapses to one asset (content addressing).

import { createHash } from "node:crypto";
import { newId, type Asset } from "@moodforge/domain";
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
    this.db.putAsset(asset);
    this.onChange();
    return { asset, duplicate: false };
  }

  update(id: string, patch: Partial<Pick<Asset, "title" | "description" | "tags" | "status" | "vocals" | "moods" | "family_id" | "role">>): Asset | undefined {
    const a = this.db.asset(id);
    if (!a) return undefined;
    const next = { ...a, ...patch, id: a.id };
    this.db.putAsset(next);
    this.onChange();
    return next;
  }

  url(a: Asset, expiresInS = 3600): string {
    return this.signer.url(a.object_key!, expiresInS);
  }
}
