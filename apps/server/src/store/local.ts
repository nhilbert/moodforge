// Local filesystem store for running on the laptop.

import { mkdir, readFile, readdir, rm, stat, writeFile, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join, relative, resolve, sep } from "node:path";
import { storageError, type ObjectStore } from "./types";

export class LocalStore implements ObjectStore {
  readonly name = "local";
  constructor(private readonly root: string) {}

  private path(key: string): string {
    if (!/^[\w./-]+$/.test(key) || key.split("/").includes("..")) throw new Error(`bad key ${key}`);
    const p = resolve(this.root, key);
    if (!p.startsWith(resolve(this.root) + sep)) throw new Error(`bad key ${key}`);
    return p;
  }

  async put(key: string, body: Buffer): Promise<void> {
    const p = this.path(key);
    try {
      await mkdir(dirname(p), { recursive: true });
      // A name of its own: the same file can arrive twice at once.
      const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, body);
        await rename(tmp, p);
      } catch (e) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw e;
      }
    } catch (e) {
      throw storageError("local", e);
    }
  }

  async get(key: string): Promise<Buffer | undefined> {
    try {
      return await readFile(this.path(key));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw storageError("local", e);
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
}
