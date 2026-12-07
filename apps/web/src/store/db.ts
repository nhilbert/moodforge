// Local store (architecture.md, "Local store"): IndexedDB for metadata and the session
// event log, OPFS (Origin Private File System) for audio files. This copy is what plays; the
// scenes of an adventure are also kept in step with the server (store/sceneSync.ts).

import type { Asset, LoggedEvent, Scene } from "@moodforge/domain";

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

let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbp)
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore("assets", { keyPath: "id" });
        d.createObjectStore("setup", { keyPath: "id" });
        d.createObjectStore("events", { keyPath: "id" });
        // Fallback for audio blobs when OPFS is unavailable.
        d.createObjectStore("blobs");
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  return dbp;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function store(name: string, mode: IDBTransactionMode = "readonly") {
  return (await db()).transaction(name, mode).objectStore(name);
}

export const assets = {
  all: async (): Promise<Asset[]> => req((await store("assets")).getAll()),
  put: async (a: Asset) => req((await store("assets", "readwrite")).put(a)),
  delete: async (id: string) => req((await store("assets", "readwrite")).delete(id)),
};

// What this browser and the server last agreed on per adventure (store/sceneSync.ts). It is only
// valid for the scenes it was agreed for: scenes that replace them (another adventure opened, the
// test-tone demo, "Delete everything") do not descend from it, and a sync against it would read
// every scene they lack as deleted here.
export const syncBaseKey = (adventureId: string) => `moodforge.sync.${adventureId}`;
function forgetSyncBases(which: (adventureId: string) => boolean) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith("moodforge.sync.") && which(k.slice("moodforge.sync.".length))) localStorage.removeItem(k);
    }
  } catch { /* storage blocked: there is no base to forget */ }
}

export const setup = {
  get: async (): Promise<Setup | undefined> => req((await store("setup")).get("current")),
  async put(s: Setup) {
    const before = await setup.get();
    // Scenes of an adventure that this browser did not hold a moment ago start without a base:
    // the next sync then merges with nothing deleted on either side.
    if (s.adventure_id && before?.adventure_id !== s.adventure_id) forgetSyncBases((id) => id === s.adventure_id);
    if (s.scenes.length && s.emptied_by_gm) { s = { ...s }; delete s.emptied_by_gm; }
    return req((await store("setup", "readwrite")).put(s));
  },
};

export const events = {
  add: async (e: LoggedEvent) => req((await store("events", "readwrite")).put(e)),
  all: async (): Promise<LoggedEvent[]> => req((await store("events")).getAll()),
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
    await req((await store("blobs", "readwrite")).put(blob, name));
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
    await req((await store("blobs", "readwrite")).delete(name));
  },
};

export async function clearAll(): Promise<void> {
  const d = await db();
  for (const n of ["assets", "setup", "events", "blobs"]) await req(d.transaction(n, "readwrite").objectStore(n).clear());
  forgetSyncBases(() => true);
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("audio", { recursive: true });
  } catch {
    /* nothing stored */
  }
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
