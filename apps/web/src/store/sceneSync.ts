// Scenes in step across devices. Each browser keeps and edits its own copy (play never waits for
// the network); the server keeps one document per adventure. A sync turns this browser's scenes
// into that form (files named by content hash, own files uploaded first), merges them three-way
// with the server's document against what both last agreed on (domain/sync.ts), saves the result
// on the server and takes over here what came from other devices. Files this browser lacks are
// listed at once and fetched in the background, or the moment they are needed.
//
// The adventure's name is kept in step too, but not merged: the server holds the one name. A sync
// shows it here; a name given here while the server was away is sent first.
//
// Scenes built by hand are kept like an adventure's: the first scene gives them an id here
// (`claim`), the next sync makes their record on the server. Scenes with test tones are not synced.

import { mapSceneAssets, mergeScenes, newId, sceneAssets, type Asset, type Scene } from "@moodforge/domain";
import * as db from "./db";
import type { Library } from "./library";
import { adventures, ApiError, scenesDoc, shareWithServer } from "./server";

export interface SyncStatus {
  /** off: nothing to sync · waiting: the server is not reachable, changes are sent later */
  state: "off" | "idle" | "syncing" | "fetching" | "waiting" | "error";
  text: string;
}

/** What this browser and the server last agreed on, per adventure. */
interface Base { version: number; scenes: Scene[] }
const readBase = (id: string): Base | null => { try { return JSON.parse(localStorage.getItem(db.syncBaseKey(id)) ?? "null") as Base | null; } catch { return null; } };
const writeBase = (id: string, b: Base) => { try { localStorage.setItem(db.syncBaseKey(id), JSON.stringify(b)); } catch { /* no room or private mode: the next sync merges without a base, which only keeps more */ } };

/** The same text for the same content, whatever order the fields were written in. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).filter(([, y]) => y !== undefined).sort(([a], [b]) => a.localeCompare(b))) : x);

class NotSynced extends Error {}

/** Scenes that play test tones: those files are made in the browser and never go to the server. */
export const usesTestTones = (lib: Library, scenes: Scene[]) =>
  scenes.some((sc) => sceneAssets(sc).some((id) => lib.get(id)?.source === "test_tone"));

export class SceneSync {
  status: SyncStatus = { state: "off", text: "" };
  /** Set by the app: stores scenes that changed through a sync and shows them. */
  apply: (s: db.Setup) => Promise<void> = async () => undefined;
  /**
   * Set by the app: gives scenes built by hand the id they are kept under, if they still have none
   * and still have scenes. Runs in line with the edits, so neither undoes the other.
   */
  claim: ((id: string) => Promise<void>) | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;

  constructor(private lib: Library) {}

  onChange(f: () => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  private set(state: SyncStatus["state"], text: string) {
    if (this.status.state === state && this.status.text === text) return;
    this.status = { state, text };
    for (const f of this.listeners) f();
  }

  /** Sync soon: after a change here, when the app comes to the front, and now and then. */
  request(delayMs = 1500) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.now(); }, delayMs);
  }

  /** Sync now. Resolves when this browser and the server agree, or when it could not be done (see status). */
  now(): Promise<void> {
    // A run already going may be about other scenes (another adventure was opened since): wait for
    // it, then sync what is stored now, so the caller gets this setup in step.
    if (this.running) return this.running.then(() => this.now());
    this.running = this.rounds()
      .catch((e) => {
        this.failed = true;
        this.set(e instanceof ApiError && e.code === "offline" ? "waiting" : "error",
          e instanceof ApiError && e.code === "offline" ? "Server not reachable: changes here are sent when it is back" : `Sync failed: ${(e as Error).message}`);
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  /**
   * Sends now what this browser has not sent yet. Resolves true when the server has all of it,
   * false when something stays here only (no server, a failed sync, test tones).
   */
  async settle(): Promise<boolean> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.now();
    return !this.unsent(await db.setup.get());
  }

  /** Whether these scenes, or their name, hold something the server has not got. */
  unsent(setup: db.Setup | undefined): boolean {
    if (!setup) return false;
    const id = setup.adventure_id;
    if (!id) return setup.scenes.length > 0;
    if (setup.name_unsent) return true;
    const base = readBase(id);
    if (!base) return setup.scenes.length > 0 || !!setup.emptied_by_gm;
    const held = setup.scenes.flatMap((sc) => [...sceneAssets(sc), ...(sc.plan_seen ?? [])]).map((x) => this.lib.get(x));
    if (held.some((a) => a && !a.sha256)) return true; // a file not uploaded yet
    return canon(mapSceneAssets(setup.scenes, (x) => this.lib.get(x)?.sha256 ?? null)) !== canon(base.scenes);
  }

  private async rounds() {
    // A round starts over when another device saved in between or something changed here meanwhile.
    for (let round = 0; round < 8; round++) {
      const setup = await db.setup.get();
      // Scenes built by hand get their id with their first scene; the next round syncs them.
      if (setup && !setup.adventure_id && setup.scenes.length && this.claim && !usesTestTones(this.lib, setup.scenes)) {
        await this.claim(newId());
        continue;
      }
      const id = setup?.adventure_id;
      if (!setup || !id) { this.set("off", ""); return; }
      this.set("syncing", "Syncing scenes…");
      const snapshot = canon(setup.scenes);
      let mine: Scene[];
      try { mine = await this.portable(setup.scenes); } catch (e) { if (e instanceof NotSynced) { this.set("off", ""); return; } throw e; }
      const remote = await scenesDoc.get(id);
      // A set built by hand that the server does not know yet gets its record first (once it has a scene).
      if (setup.by_hand && remote.name === undefined) {
        if (!mine.length) { this.set("off", ""); return; }
        await adventures.byHand(id, setup.name);
        continue;
      }
      const stored = readBase(id);
      // A base newer than the server's document belongs to a document that is gone: start without one.
      // No scenes here at all while the server has some is never taken as "deleted everything here":
      // without a base the merge keeps the server's scenes. The one exception is the GM removing
      // the last scene by hand, which is marked; without it that scene came back a second later.
      const emptyHere = !mine.length && !!remote.scenes?.length && !setup.emptied_by_gm;
      const base = stored && stored.version <= remote.version && !emptyHere ? stored : null;

      const merged = remote.scenes === null || (base && base.version === remote.version)
        ? mine // nobody else saved since we last agreed: this browser's scenes are the news
        : mergeScenes(base ? base.scenes : null, mine, remote.scenes);

      let version = remote.version;
      if (remote.scenes === null || canon(merged) !== canon(remote.scenes)) {
        const r = await scenesDoc.put(id, remote.version, merged);
        if ("conflict" in r) continue;
        version = r.version;
      }
      // The name: one given here that the server has not got yet goes there, else the server's comes here.
      // Only a name marked as not sent goes: a name that merely differs may be the old one, and
      // sending it would undo what another device renamed.
      const unsent = !!setup.name_unsent && remote.name !== undefined;
      const name = remote.name === undefined ? setup.name
        : unsent && setup.name.trim() && setup.name !== remote.name ? (await adventures.update(id, { name: setup.name })).name
        : remote.name;
      const changed = canon(merged) !== canon(mine);
      if (changed || unsent || name !== setup.name) {
        // Other devices changed something: take it over, unless this browser changed again meanwhile.
        const now = await db.setup.get();
        if (!now || now.adventure_id !== id || canon(now.scenes) !== snapshot || now.name !== setup.name) continue;
        const next: db.Setup = { ...now, name, scenes: changed ? await this.local(merged, remote.assets) : now.scenes };
        if (unsent) delete next.name_unsent;
        await this.apply(next);
      }
      writeBase(id, { version, scenes: merged });
      this.failed = false;
      // Files are fetched beside the sync, not in it: one slow or stalled download must not keep
      // the next sync (edits made here) from reaching the server.
      if (this.fetchingFiles) this.set("fetching", this.fetchText); // the sync is done; what still runs is the fetch
      void this.fetchFiles();
      return;
    }
    this.set("error", "Sync did not settle; it tries again shortly");
    this.request(20_000);
  }

  /** This browser's scenes with files named by content hash. Own files the server lacks are uploaded first. */
  private async portable(scenes: Scene[]): Promise<Scene[]> {
    const ids = new Set(scenes.flatMap((sc) => [...sceneAssets(sc), ...(sc.plan_seen ?? [])]));
    for (const id of ids) {
      const a = this.lib.get(id);
      if (!a || a.sha256) continue;
      if (a.source === "test_tone") throw new NotSynced();
      this.set("syncing", `Uploading “${a.title}”…`);
      await shareWithServer(this.lib, a);
    }
    return mapSceneAssets(scenes, (id) => this.lib.get(id)?.sha256 ?? null);
  }

  /** Synced scenes with this browser's ids. Files it does not hold are listed now and fetched later. */
  private async local(scenes: Scene[], known: Asset[]): Promise<Scene[]> {
    const here = new Map(this.lib.all().filter((a) => a.sha256).map((a) => [a.sha256!, a]));
    const server = new Map(known.filter((a) => a.sha256).map((a) => [a.sha256!, a]));
    for (const sha of new Set(scenes.flatMap((sc) => [...sceneAssets(sc), ...(sc.plan_seen ?? [])]))) {
      const a = server.get(sha);
      if (!here.has(sha) && a) here.set(sha, await this.lib.placeholder(a));
    }
    return mapSceneAssets(scenes, (sha) => here.get(sha)?.id ?? null);
  }

  /** The last sync did not get through: its message stays until one does, whatever a fetch that still runs reports. */
  private failed = false;
  private fetchText = "Fetching sounds…";

  /** Fetches the files the scenes use and this browser only lists, so play works without the network. */
  private fetchingFiles: Promise<void> | null = null;
  /** A sync asked for a fetch while one ran: its list of files is older than the scenes are now, so another follows. */
  private fetchAgain = false;
  private fetchFiles(): Promise<void> {
    if (this.fetchingFiles) { this.fetchAgain = true; return this.fetchingFiles; }
    this.fetchingFiles = (async () => {
      do { this.fetchAgain = false; await this.fetchFilesNow(); } while (this.fetchAgain);
    })().finally(() => { this.fetchingFiles = null; });
    return this.fetchingFiles;
  }
  private async fetchFilesNow() {
    const setup = await db.setup.get();
    const ids = (setup?.scenes ?? []).flatMap(sceneAssets);
    const failed = await this.lib.fetchAll(ids, (done, total) => {
      this.fetchText = `Fetching sounds ${Math.min(done + 1, total)} of ${total}…`;
      if (!this.failed) this.set("fetching", this.fetchText);
    });
    // A sync that failed meanwhile keeps its message. And when another round follows (a later sync
    // listed more files), that one says how it ended.
    if (this.failed || this.fetchAgain) return;
    this.set(failed ? "waiting" : "idle", failed ? `${failed} sound${failed === 1 ? "" : "s"} not fetched yet: they come when the server is reachable` : "Scenes are in step with your other devices");
  }
}
