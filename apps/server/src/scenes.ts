// The scenes documents, one per adventure: saved on top of a version, with the last versions kept.

import type { Asset, Scene, ScenesAnswer, ScenesRestored, SceneVersionsAnswer } from "@moodforge/domain";
import { DELETED, type AdventureService } from "./adventures";
import type { Db, ScenesDoc } from "./db";
import { Deleted, NotFound } from "./errors";

export class ScenesService {
  constructor(private readonly db: Db, private readonly adventures: Pick<AdventureService, "scenesSaved">) {}

  /** The document as the devices get it, with the adventure's name and the library's files it uses. */
  view(id: string): ScenesAnswer { return this.answer(id, this.doc(id)); }

  /** The document as stored. One of a deleted adventure is refused, not empty: a device would fill it again. */
  private doc(id: string): ScenesDoc | undefined {
    if (this.db.deleted(id)) throw new Deleted(DELETED);
    return this.db.scenes(id);
  }

  private answer(id: string, x: ScenesDoc | undefined): ScenesAnswer {
    return { version: x?.version ?? 0, updated_at: x?.updated_at ?? null, name: this.db.adventure(id)?.name, scenes: (x?.scenes as Scene[] | undefined) ?? null, assets: x ? this.referencedAssets(x.scenes) : [] };
  }

  /** The library's files a scenes document refers to (every 64-digit hash in it), so a browser can list and fetch what it lacks. */
  private referencedAssets(scenes: unknown): Asset[] {
    const shas = new Set(JSON.stringify(scenes).match(/"[0-9a-f]{64}"/g)?.map((s) => s.slice(1, -1)) ?? []);
    return [...shas].map((s) => this.db.assetBySha(s)).filter((a): a is Asset => !!a && a.status === "active");
  }

  /**
   * Saves on top of version `base`; `conflict` is the current document when another device saved in
   * between. Reads, compares and writes with no await: two saves that both build on one version must
   * not both succeed.
   */
  save(id: string, base: number, scenes: unknown[]) {
    const doc = this.doc(id);
    if ((doc?.version ?? 0) !== base) return { conflict: this.answer(id, doc) };
    const next = this.put(id, doc?.scenes, scenes);
    return { saved: { version: next.version, updated_at: next.updated_at } };
  }

  /** Scenes and plan together or not at all: a place whose scene is back is in the plan again, one whose scene is gone is out. */
  private put(id: string, before: unknown[] | undefined, scenes: unknown[]): ScenesDoc {
    return this.db.tx(() => {
      const next = this.db.putScenes(id, scenes);
      this.adventures.scenesSaved(id, before, next.scenes);
      return next;
    });
  }

  versions(id: string): SceneVersionsAnswer { return { current: this.db.scenes(id)?.version ?? 0, versions: this.db.sceneVersions(id) }; }

  version(id: string, version: number): ScenesDoc {
    const v = Number.isSafeInteger(version) ? this.db.sceneVersion(id, version) : undefined;
    if (!v) throw new NotFound("not found");
    return v;
  }

  /** Saves an old version's content as the newest, which the devices take over like any other change. */
  restore(id: string, version: number): ScenesRestored {
    this.doc(id);
    const old = this.version(id, version);
    const next = this.put(id, this.db.scenes(id)?.scenes, old.scenes);
    return { version: next.version, updated_at: next.updated_at, restored: old.version };
  }
}
