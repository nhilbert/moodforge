// Local filesystem store for running on the laptop. Presigned URLs are served by this
// server under /files/<key>?exp=..&sig=.. (HMAC), so the browser code is the same as with S3.

import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile, rename } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ObjectStore } from "./types";

export class LocalStore implements ObjectStore {
  readonly name = "local";
  constructor(
    private readonly root: string,
    private readonly secret: string,
    /** Base for presigned URLs; relative by default so it works behind any origin. */
    private readonly baseUrl = "",
  ) {}

  private path(key: string): string {
    if (!/^[\w./-]+$/.test(key) || key.split("/").includes("..")) throw new Error(`bad key ${key}`);
    const p = resolve(this.root, key);
    if (!p.startsWith(resolve(this.root) + sep)) throw new Error(`bad key ${key}`);
    return p;
  }

  async put(key: string, body: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    await writeFile(tmp, body);
    await rename(tmp, p);
  }

  async get(key: string): Promise<Buffer | undefined> {
    try {
      return await readFile(this.path(key));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.path(key))).isFile();
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  async list(prefix: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (d: string) => {
      let ents;
      try {
        ents = await readdir(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else if (!e.name.endsWith(".tmp")) out.push(relative(this.root, p).split(sep).join("/"));
      }
    };
    await walk(resolve(this.root));
    return out.filter((k) => k.startsWith(prefix)).sort();
  }

  sign(key: string, exp: number): string {
    return createHmac("sha256", this.secret).update(`${key}\n${exp}`).digest("base64url");
  }

  async presignGet(key: string, expiresInS: number): Promise<string> {
    const exp = Math.floor(Date.now() / 1000) + expiresInS;
    return `${this.baseUrl}/files/${key}?exp=${exp}&sig=${this.sign(key, exp)}`;
  }

  /** Checks a /files URL's signature and expiry. */
  verify(key: string, exp: string | null, sig: string | null): boolean {
    const e = Number(exp);
    if (!sig || !Number.isFinite(e) || e < Date.now() / 1000) return false;
    const want = Buffer.from(this.sign(key, e));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  }
}
