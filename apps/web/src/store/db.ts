// Local store (architecture.md, "Local store"): IndexedDB for metadata and the session
// event log, OPFS (Origin Private File System) for audio files. This copy is what plays; the
// scenes of an adventure are also kept in step with the server (store/sceneSync.ts).

import type { Asset, LoggedEvent, Scene } from "@moodforge/domain";
import { tellTabs } from "./tabs";

const DB_NAME = "moodforge";
const DB_VERSION = 1;

export interface Setup {
  id: "current";
  name: string;
  scenes: Scene[];
  /**
   * The scenes' document on the server, which keeps them in step across devices: a planned
   * adventure's (built in the prep view), or a set built by hand (`by_hand`), which gets its id
   * here the moment it has a scene and its record on the server with the next sync.
   */
  adventure_id?: string;
  /** Built by hand in the Scenes tab: no adventure text and no plan behind it. */
  by_hand?: boolean;
  /**
   * The adventure was renamed here while the server could not be reached: the next sync sends
   * the name (store/sceneSync.ts). Without it, the name the server has is the one shown.
   */
  name_unsent?: boolean;
  /**
   * The GM removed the last scene by hand: the empty list is meant, and the sync may remove the
   * scenes on the server too. Without it, no scenes here while the server has some is never read
   * as "deleted everything" (store/sceneSync.ts). Dropped as soon as there is a scene again.
   */
  emptied_by_gm?: boolean;
}

/** The adventure whose plan these scenes come from; none for scenes built by hand. */
export const planId = (s: Setup): string | undefined => (s.by_hand ? undefined : s.adventure_id);

/** What the app has to tell the GM about the database itself (main.tsx shows it). */
export type DbNotice =
  /** Another tab still runs an older version of the app and keeps the database from being updated. */
  | "blocked"
  /** A tab with a newer version of the app updated the database: this one has to be reloaded. */
  | "outdated";
let notice: (n: DbNotice) => void = () => undefined;
export const onDbNotice = (f: (n: DbNotice) => void) => { notice = f; };

let dbp: Promise<IDBDatabase> | null = null;

/**
 * Brings the database from version `old` (0: new) to DB_VERSION, one step after the other. A new
 * version gets a step of its own below; the ones before stay as they are, for browsers that skipped some.
 */
function migrate(d: IDBDatabase, old: number) {
  if (old < 1) {
    d.createObjectStore("assets", { keyPath: "id" });
    d.createObjectStore("setup", { keyPath: "id" });
    d.createObjectStore("events", { keyPath: "id" });
    // Fallback for audio blobs when OPFS is unavailable.
    d.createObjectStore("blobs");
  }
}

function db(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  const opening: Promise<IDBDatabase> = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = (e) => migrate(r.result, e.oldVersion);
    r.onblocked = () => notice("blocked");
    r.onsuccess = () => {
      const d = r.result;
      // Another tab wants to update or delete the database: an open connection would make it wait for good.
      d.onversionchange = (e) => { d.close(); dbp = null; if (e.newVersion) notice("outdated"); };
      // The browser closed it (its data was cleared, a disk error): the next access opens it anew.
      d.onclose = () => { dbp = null; };
      res(d);
    };
    r.onerror = () => rej(r.error);
  });
  // A failed start can be tried again.
  opening.catch(() => { if (dbp === opening) dbp = null; });
  return (dbp = opening);
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function store(name: string) {
  return (await db()).transaction(name).objectStore(name);
}

/**
 * A change to one or more stores. Resolves when it is really stored: a request can succeed and its
 * transaction still fail afterwards (no room), and then nothing was written.
 */
async function write(names: string | string[], f: (t: IDBTransaction) => void): Promise<void> {
  const t = (await db()).transaction(names, "readwrite");
  return new Promise((res, rej) => {
    t.oncomplete = () => res();
    t.onerror = t.onabort = () => rej(t.error ?? new DOMException("The change was not stored.", "AbortError"));
    try { f(t); } catch (e) { try { t.abort(); } catch { /* over already */ } rej(e); }
  });
}

export const assets = {
  all: async (): Promise<Asset[]> => req((await store("assets")).getAll()),
  get: async (id: string): Promise<Asset | undefined> => req((await store("assets")).get(id)),
  put: async (a: Asset) => { await write("assets", (t) => t.objectStore("assets").put(a)); tellTabs({ is: "asset", id: a.id }); },
  delete: async (id: string) => { await write("assets", (t) => t.objectStore("assets").delete(id)); tellTabs({ is: "asset", id }); },
};

// What this browser and the server last agreed on per adventure (store/sceneSync.ts). It is only
// valid for the scenes it was agreed for: scenes that replace them (another adventure opened, the
// test-tone demo, "Delete everything") do not descend from it, and a sync against it would read
// every scene they lack as deleted here.
export const syncBaseKey = (adventureId: string) => `moodforge.sync.${adventureId}`;
export function forgetSyncBases(which: (adventureId: string) => boolean) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith("moodforge.sync.") && which(k.slice("moodforge.sync.".length))) localStorage.removeItem(k);
    }
  } catch { /* storage blocked: there is no base to forget */ }
}

/** The stored scenes. Read and written through store/setupStore.ts only, which also tells everyone who shows them. */
export const setup = {
  get: async (): Promise<Setup | undefined> => req((await store("setup")).get("current")),
  /**
   * Reads, changes and writes in one transaction: whatever else wants to write, here or in another
   * tab, comes before it or after it. `f` returns what to store, or null to leave it as it is.
   */
  async change(f: (now: Setup | undefined) => Setup | null): Promise<void> {
    let failed: unknown;
    try {
      await write("setup", (t) => {
        const s = t.objectStore("setup");
        const r = s.get("current");
        r.onsuccess = () => {
          try { const next = f(r.result as Setup | undefined); if (next) s.put(next); }
          catch (e) { failed = e; t.abort(); }
        };
      });
    } catch (e) { throw failed ?? e; }
  },
};

export const events = {
  add: (e: LoggedEvent) => write("events", (t) => t.objectStore("events").put(e)),
  all: async (): Promise<LoggedEvent[]> => req((await store("events")).getAll()),
  delete: (ids: string[]) => write("events", (t) => { for (const id of ids) t.objectStore("events").delete(id); }),
};

// ---- audio files ----

async function opfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle("audio", { create: true });
  } catch {
    return null;
  }
}

export const files = {
  async put(name: string, blob: Blob): Promise<void> {
    const dir = await opfsDir();
    if (dir) {
      try {
        const fh = await dir.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        try { await w.write(blob); await w.close(); }
        catch (e) { await w.abort().catch(() => undefined); throw e; }
      } catch (e) {
        // Disk full, quota, a closed tab: no empty or half-written file may stay behind and pass as stored.
        await dir.removeEntry(name).catch(() => undefined);
        throw e;
      }
      return;
    }
    await write("blobs", (t) => t.objectStore("blobs").put(blob, name));
  },
  async get(name: string): Promise<Blob | undefined> {
    const dir = await opfsDir();
    if (dir) {
      try {
        return await (await dir.getFileHandle(name)).getFile();
      } catch {
        /* fall through to IndexedDB */
      }
    }
    return req((await store("blobs")).get(name));
  },
  async delete(name: string): Promise<void> {
    const dir = await opfsDir();
    if (dir) await dir.removeEntry(name).catch(() => undefined);
    await write("blobs", (t) => t.objectStore("blobs").delete(name));
  },
};

export async function clearAll(): Promise<void> {
  const all = ["assets", "setup", "events", "blobs"];
  await write(all, (t) => { for (const n of all) t.objectStore(n).clear(); });
  forgetSyncBases(() => true);
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("audio", { recursive: true });
  } catch {
    /* nothing stored */
  }
  tellTabs({ is: "cleared" });
}

/**
 * Deletes the whole database with its files, for a browser in which it can no longer be opened
 * (ui/StartFailed.tsx). Rejects when another tab keeps it open.
 */
export async function destroy(): Promise<void> {
  await dbp?.then((d) => d.close(), () => undefined);
  dbp = null;
  await new Promise<void>((res, rej) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = () => res();
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error("moodforge is open in another tab or window. Close it there, then try again."));
  });
  forgetSyncBases(() => true);
  try { await (await navigator.storage.getDirectory()).removeEntry("audio", { recursive: true }); } catch { /* nothing stored */ }
}

/** Ask the browser not to evict our storage. Result shown in the status pill. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
