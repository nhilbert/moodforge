// Copy every audio file from one store to another (local folder -> S3), verify each copy
// by hash, and check that every asset in the index has its file at the destination.
// The source is left untouched.

import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { Db } from "./db";
import { contentTypeOf, type ObjectStore } from "./store/types";

export interface MigrationReport {
  copied: number;
  already: number;
  failed: { key: string; error: string }[];
  /** Assets in the index whose file is at neither store. */
  missing: string[];
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export async function copyObjects(db: Db, from: ObjectStore, to: ObjectStore, log: (m: string) => void = () => undefined): Promise<MigrationReport> {
  const r: MigrationReport = { copied: 0, already: 0, failed: [], missing: [] };
  for (const key of await from.list("audio/")) {
    try {
      if (await to.exists(key)) {
        r.already++;
        continue;
      }
      const body = (await from.get(key))!;
      await to.put(key, body, contentTypeOf(extname(key).slice(1)));
      const back = await to.get(key);
      if (!back || sha(back) !== sha(body)) throw new Error("copy does not match the original");
      r.copied++;
      log(`copied ${key} (${Math.round(body.length / 1024)} KB)`);
    } catch (e) {
      r.failed.push({ key, error: (e as Error).message });
      log(`failed ${key}: ${(e as Error).message}`);
    }
  }
  for (const a of db.assets()) if (a.object_key && !(await to.exists(a.object_key))) r.missing.push(`${a.id} ${a.title}`);
  return r;
}
