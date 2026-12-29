// Scenes in step across devices. Each browser keeps and edits its own copy (play never waits for
// the network); the server keeps one document per adventure. A sync turns this browser's scenes
// into that form (files named by content hash, store/portable.ts), merges them three-way with the
// server's document against what both last agreed on (domain/sync.ts), saves the result on the
// server and takes over here what came from other devices.
//
// Files move beside the sync, never in it: scenes go out at once, without the own files the server
// does not have yet; those are uploaded one by one and join the scenes with the sync that follows.
// So a file that cannot be sent holds up nothing else. Files this browser lacks are listed at once
// and fetched in the background, or the moment they are needed.
//
// A file this browser knows nothing about (its entry got lost, another tab added it) is never
// reported to the server as removed.
//
// The adventure's name is kept in step too, but not merged: the server holds the one name. A sync
// shows it here; a name given here while the server was away is sent first.
//
// Scenes built by hand are kept like an adventure's: the first sync gives them an id here and makes
// their record on the server. Scenes with test tones are not synced.
//
// Of several tabs one syncs at a time (store/tabs.ts).

import { mapSceneAssets, mergeScenes, newId, sceneAssets, type Asset, type Scene } from "@moodforge/domain";
import * as db from "./db";
import { ApiError, codeOf, NO_ROOM, type ErrorCode } from "./errors";
import type { Library } from "./library";
import { canon, isHash, sendable } from "./portable";
import { adventures, scenesDoc, shareWithServer, syncPlays } from "./server";
import { setupStore } from "./setupStore";
import { oneTabAtATime } from "./tabs";

export interface SyncStatus {
  /** off: nothing to sync · waiting: the server is not reachable, changes are sent later */
  state: "off" | "idle" | "syncing" | "fetching" | "waiting" | "error";
  text: string;
}

/** An own file that is not on the server, because sending it failed. */
export interface Stuck { asset: Asset; code: ErrorCode; text: string }

/** What this browser and the server last agreed on, per adventure. `refs`: the content hash of each file id used here then. */
interface Base { version: number; scenes: Scene[]; refs?: Record<string, string> }
/**
 * A save on its way to the server. If only its answer gets lost, the server has `sent` as its next
 * version, and `mine` (the scenes as they were here) is what both sides have in common; else it is still `before`.
 */
interface Sent { sent: Scene[]; mine: Base; before: Base | null }
const readStored = (id: string): Base | Sent | null => { try { return JSON.parse(localStorage.getItem(db.syncBaseKey(id)) ?? "null") as Base | Sent | null; } catch { return null; } };
/** What was agreed on last, given what the server has now: a save whose answer got lost counts if it arrived. */
function readBase(id: string, remote?: { version: number; scenes: Scene[] | null }): Base | null {
  const b = readStored(id);
  if (!b || !("sent" in b)) return b;
  return remote?.version === b.mine.version + 1 && remote.scenes && canon(remote.scenes) === canon(b.sent) ? b.mine : b.before;
}
const writeBase = (id: string, b: Base | Sent) => { try { localStorage.setItem(db.syncBaseKey(id), JSON.stringify(b)); } catch { /* no room or private mode: the next sync merges without a base, which only keeps more */ } };

/** Everything that was stored here was deleted, or is about to be: the run ends without a trace. */
class Stopped extends Error {}

const used = (scenes: Scene[]) => new Set(scenes.flatMap((sc) => [...sceneAssets(sc), ...(sc.plan_seen ?? [])]));

/** Scenes that play test tones: those files are made in the browser and never go to the server. */
export const usesTestTones = (lib: Library, scenes: Scene[]) =>
  scenes.some((sc) => sceneAssets(sc).some((id) => lib.get(id)?.source === "test_tone"));

export class SceneSync {
  status: SyncStatus = { state: "off", text: "" };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  /** Counts up with `stop`: a run that started before it ends at its next step. */
  private era = 0;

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

  /** The server can be used again: what waited for it goes now, without the pause after a failed upload. */
  serverBack(delayMs = 500) {
    // Not a file a gateway refused: that makes the server look away for a moment, and it would be sent over and over.
    for (const [id, f] of this.failures) if (f.code === "offline" && !f.gateway) this.failures.delete(id);
    this.request(delayMs);
  }

  /** Sync now. Resolves when this browser and the server agree, or when it could not be done (see status). */
  now(): Promise<void> {
    // A run already going may be about other scenes (another adventure was opened since): wait for
    // it, then sync what is stored now, so the caller gets this setup in step.
    if (this.running) return this.running.then(() => this.now());
    const era = this.era;
    this.running = oneTabAtATime("sync", () => this.rounds(era))
      .catch((e) => {
        if (e instanceof Stopped || era !== this.era) return;
        this.failed = true;
        const text = codeOf(e) === "offline" ? "Server not reachable: changes here are sent when it is back"
          : codeOf(e) === "signin" || codeOf(e) === "auth" ? `Changes wait in this browser: ${(e as Error).message}`
          : codeOf(e) === "deleted" ? (e as Error).message
          : `Sync failed: ${(e as Error).message}`;
        this.set(codeOf(e) === "offline" ? "waiting" : "error", text);
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  /** Ends what runs and what is due, before everything stored here is deleted. The next `request` starts anew. */
  stop() {
    this.era++;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.failures.clear();
    this.failed = false;
    this.set("off", "");
  }

  /**
   * Sends now what this browser has not sent yet, its own files too. Resolves true when the server
   * has all of it, false when something stays here only (no server, a failed sync, test tones, a file
   * that cannot be sent).
   */
  async settle(): Promise<boolean> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    // The GM waits for the answer: files that only lacked the connection get another try now.
    for (const [id, f] of this.failures) if (f.code === "offline") this.failures.delete(id);
    await this.now();
    // A run already going may have passed by a file that is to be tried again.
    const before = await this.uploading;
    if (!this.failed && ((await this.upload()) || before)) await this.now();
    return !this.unsent(await setupStore.get());
  }

  /** Whether these scenes, or their name, hold something the server has not got. */
  unsent(setup: db.Setup | undefined): boolean {
    if (!setup) return false;
    const id = setup.adventure_id;
    if (!id) return setup.scenes.length > 0;
    if (setup.name_unsent) return true;
    const base = readBase(id);
    if (!base) return setup.scenes.length > 0 || !!setup.emptied_by_gm;
    const all = used(setup.scenes);
    if ([...all].some((x) => { const a = this.lib.get(x); return a && !a.sha256; })) return true; // a file not uploaded yet
    return canon(sendable(mapSceneAssets(setup.scenes, this.namer(base).name), base.scenes)) !== canon(base.scenes);
  }

  /**
   * Names files the way the server does: by content hash. An own file without one keeps its id
   * (store/portable.ts leaves it out on the way). A file that is not in the library is looked up in
   * what was last agreed on; one that is not there either is `lost`.
   */
  private namer(base: Base | null) {
    const lost = new Set<string>();
    const name = (id: string) => {
      const a = this.lib.get(id);
      if (a) return a.sha256 ?? id;
      if (isHash(id)) return id;
      const sha = base?.refs?.[id];
      if (!sha) lost.add(id);
      return sha ?? null;
    };
    return { name, lost };
  }

  private alive(era: number) { if (era !== this.era) throw new Stopped(); }

  private async rounds(era: number) {
    // A round starts over when another device saved in between or something changed here meanwhile.
    for (let round = 0; round < 8; round++) {
      this.alive(era);
      const setup = await setupStore.get();
      if (!setup || (!setup.adventure_id && !setup.scenes.length)) { this.set("off", ""); return; }
      // An entry another tab made may not have arrived in this one yet.
      if ([...used(setup.scenes)].some((x) => !this.lib.get(x) && !isHash(x))) await this.lib.refresh();
      if (usesTestTones(this.lib, setup.scenes)) { this.set("off", ""); return; }
      const id = setup.adventure_id;
      if (!id) {
        // Scenes built by hand are kept under an id of their own; the next round syncs them.
        this.alive(era);
        await setupStore.update((x) => { if (x.adventure_id || !x.scenes.length) return false; x.adventure_id = newId(); x.by_hand = true; }, "sync");
        continue;
      }
      this.set("syncing", "Syncing scenes…");
      const snapshot = canon(setup.scenes);
      const remote = await scenesDoc.get(id);
      this.alive(era);
      const stored = readBase(id, remote);
      const names = this.namer(stored);
      const mine = mapSceneAssets(setup.scenes, names.name);
      // A set built by hand that the server does not know yet gets its record first (once it has a scene).
      if (setup.by_hand && remote.name === undefined) {
        if (!mine.length) { this.set("off", ""); return; }
        await adventures.byHand(id, setup.name);
        continue;
      }
      // A base newer than the server's document belongs to a document that is gone: start without one.
      // No scenes here at all while the server has some is never taken as "deleted everything here":
      // without a base the merge keeps the server's scenes. The one exception is the GM removing
      // the last scene by hand, which is marked; without it that scene came back a second later.
      const emptyHere = !mine.length && !!remote.scenes?.length && !setup.emptied_by_gm;
      const base = stored && stored.version <= remote.version && !emptyHere ? stored : null;
      // Scenes here name files nobody knows any more. Any file that was agreed on and is not named
      // here now may be one of them: as if it had never been agreed on, the merge keeps the server's.
      const doubt = setup.scenes.some((sc) => sceneAssets(sc).some((x) => names.lost.has(x)));
      const here = used(mine);
      const against = base && doubt ? mapSceneAssets(base.scenes, (sha) => (here.has(sha) ? sha : null)) : base?.scenes ?? null;

      const merged = remote.scenes === null || (base && base.version === remote.version && !doubt)
        ? mine // nobody else saved since we last agreed: this browser's scenes are the news
        : mergeScenes(against, mine, remote.scenes);
      const out = sendable(merged, remote.scenes);

      let version = remote.version;
      if (remote.scenes === null || canon(out) !== canon(remote.scenes)) {
        // Noted before it goes: if only the answer gets lost, both sides agree on this all the same.
        // Without it, what is removed here before the next sync would come back as another device's news.
        writeBase(id, { sent: out, mine: { version: remote.version, scenes: sendable(mine, remote.scenes), refs: this.refs(setup.scenes, names.name) }, before: stored });
        const r = await scenesDoc.put(id, remote.version, out);
        this.alive(era);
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
      this.alive(era);
      // Taken over here: what other devices changed, and files whose entry was missing and is known now.
      const known = new Set(remote.assets.map((a) => a.sha256));
      const found = [...used(setup.scenes)].some((x) => { const n = this.lib.get(x) ? null : names.name(x); return n && (known.has(n) || this.lib.all().some((a) => a.sha256 === n)); });
      const changed = canon(merged) !== canon(mine) || doubt || found;
      // The entries first: between looking at the stored scenes and writing them nothing may wait.
      const scenes = changed ? await this.local(merged, remote.assets, setup.scenes, era) : null;
      this.alive(era);
      let stale = false;
      await setupStore.update((now) => {
        // Changed again meanwhile (an edit, another adventure opened): the next round takes that along.
        stale = now.adventure_id !== id || canon(now.scenes) !== snapshot || now.name !== setup.name;
        if (stale || (!scenes && !unsent && name === now.name)) return false;
        if (scenes) now.scenes = scenes;
        now.name = name;
        if (unsent) delete now.name_unsent;
      }, "sync");
      this.alive(era);
      const refs = this.refs(scenes ?? setup.scenes, names.name);
      if (stale) {
        // The server has the scenes as they were here a moment ago, together with what others changed.
        // That moment is what both sides now have in common, so the next round merges against it.
        writeBase(id, { version: remote.version - 1, scenes: sendable(mine, remote.scenes), refs });
        continue;
      }
      writeBase(id, { version, scenes: out, refs });
      this.failed = false;
      await syncPlays(this.lib).catch(() => undefined); // they go with the next sync
      this.alive(era);
      void this.files();
      return;
    }
    this.set("error", "Sync did not settle; it tries again shortly");
    this.request(20_000);
  }

  private refs(scenes: Scene[], name: (x: string) => string | null | undefined) {
    const refs: Record<string, string> = {};
    for (const x of used(scenes)) { const sha = name(x); if (sha && isHash(sha) && !isHash(x)) refs[x] = sha; }
    return refs;
  }

  /** Synced scenes with this browser's ids. Files it does not hold are listed now and fetched later; one the server cannot name keeps its hash. */
  private async local(scenes: Scene[], known: Asset[], now: Scene[], era: number): Promise<Scene[]> {
    const ids = new Map(this.lib.all().filter((a) => a.sha256).map((a) => [a.sha256!, a.id]));
    // Where the same content is here twice, the entry the scenes use already.
    for (const id of used(now)) { const a = this.lib.get(id); if (a?.sha256) ids.set(a.sha256, id); }
    const server = new Map(known.filter((a) => a.sha256).map((a) => [a.sha256!, a]));
    for (const sha of used(scenes)) {
      const a = server.get(sha);
      if (ids.has(sha) || !a) continue;
      this.alive(era);
      ids.set(sha, (await this.lib.placeholder(a)).id);
    }
    return mapSceneAssets(scenes, (ref) => ids.get(ref) ?? ref);
  }

  /** The last sync did not get through: its message stays until one does, whatever a transfer that still runs reports. */
  private failed = false;

  /** What the scenes need moved: own files to the server, others from there. One slow or stalled transfer does not hold up the next sync. */
  private moving: Promise<void> | null = null;
  /** A sync asked while files moved: its list is newer, so another pass follows. */
  private moveAgain = false;
  files(): Promise<void> {
    if (this.moving) {
      this.moveAgain = true;
      // An own file does not wait for a long list of downloads.
      void this.upload().then((sent) => { if (sent) this.request(100); }, () => undefined);
      return this.moving;
    }
    const era = this.era;
    this.moving = (async () => {
      do {
        this.moveAgain = false;
        if (await this.upload()) { await this.now(); this.moveAgain = false; }
        if (era !== this.era) return;
        await this.fetch();
      } while (this.moveAgain && era === this.era);
    })().catch(() => undefined).finally(() => { this.moving = null; });
    return this.moving;
  }

  /** Own files of the scenes whose upload failed. Try again with `retryStuck`. */
  private failures = new Map<string, { code: ErrorCode; text: string; at: number; tries: number; /** Something in front of the server answered in its place. */ gateway?: boolean }>();

  /** The scenes' own files that could not be sent to the server, with the reason. */
  stuck(): Stuck[] {
    return [...this.failures].flatMap(([id, f]) => { const asset = this.lib.get(id); return asset && !asset.sha256 && f.code !== "offline" ? [{ asset, code: f.code, text: f.text }] : []; });
  }

  /** Sends the files that failed once more. True when the server has everything. */
  retryStuck(): Promise<boolean> { this.failures.clear(); return this.settle(); }

  /** Takes a file out of all scenes (one that cannot be sent). It stays in the library. */
  async takeOut(id: string) {
    await setupStore.update((s) => { s.scenes = withoutFile(s.scenes, id); });
    this.failures.delete(id);
  }

  /** Whether a file is left alone for now: what cannot work until something changes waits for the GM, the rest is tried ever more rarely. */
  private holdOff(id: string) {
    const f = this.failures.get(id);
    if (!f) return false;
    if (["too_large", "invalid_file", "not_found", "bad_request"].includes(f.code)) return true;
    return Date.now() - f.at < Math.min(60 * 60_000, 60_000 * 4 ** (f.tries - 1));
  }

  /** Uploads the scenes' own files the server lacks. True when at least one arrived. */
  private uploading: Promise<boolean> | null = null;
  private upload(): Promise<boolean> {
    if (this.uploading) return this.uploading;
    const era = this.era;
    this.uploading = oneTabAtATime("upload", async () => {
      const setup = await setupStore.get();
      if (!setup?.adventure_id || usesTestTones(this.lib, setup.scenes)) return false;
      const ids = [...used(setup.scenes)];
      for (const id of this.failures.keys()) if (!ids.includes(id)) this.failures.delete(id); // no longer used
      let sent = false;
      for (const id of ids) {
        const a = this.lib.get(id);
        if (era !== this.era) return false;
        if (!a || a.sha256 || this.holdOff(id)) continue;
        const say = (p?: number) => { if (!this.failed) this.set("syncing", `Uploading “${a.title}”${p ? ` ${Math.round(p * 100)} %` : ""}…`); };
        say();
        try { await shareWithServer(this.lib, a, say); sent = true; this.failures.delete(id); }
        catch (e) {
          if (era !== this.era) return false;
          const code = codeOf(e) ?? "internal";
          // Every other file would fail the same way: the next sync tries again.
          if (["offline", "signin", "auth"].includes(code)) {
            this.failures.set(id, { code: "offline", text: (e as Error).message, at: Date.now(), tries: Math.min(3, (this.failures.get(id)?.tries ?? 0) + 1), gateway: ((e as ApiError).status ?? 0) >= 500 });
            // A connection that breaks with this file may be about this file: the others get their turn.
            if (code === "offline" && (e as ApiError).status === 0 && navigatorOnline()) continue;
            break;
          }
          this.failures.set(id, { code, text: (e as Error).message, at: Date.now(), tries: (this.failures.get(id)?.tries ?? 0) + 1 });
        }
      }
      return sent;
    }).finally(() => { this.uploading = null; });
    return this.uploading;
  }

  private checked = false;
  /** Fetches the files the scenes use and this browser only lists, so play works without the network, and says how everything stands. */
  private async fetch() {
    const era = this.era;
    const setup = await setupStore.get();
    const ids = [...new Set((setup?.scenes ?? []).flatMap(sceneAssets))];
    // Once per start: files the browser has cleared are found and fetched again.
    if (!this.checked) { await this.lib.check(ids); this.checked = true; }
    const missing = await oneTabAtATime("download", () => this.lib.fetchAll(ids, (done, total) => {
      if (!this.failed && era === this.era) this.set("fetching", `Fetching sounds ${Math.min(done + 1, total)} of ${total}…`);
    }));
    // A sync that failed meanwhile keeps its message. And when another round follows, that one says how it ended.
    if (this.failed || this.moveAgain || era !== this.era) return;
    this.set(...this.outcome(missing, ids));
  }

  private outcome(missing: Asset[], ids: string[]): [SyncStatus["state"], string] {
    const n = (k: number) => `${k} sound${k === 1 ? "" : "s"}`;
    const stuck = this.stuck();
    if (stuck.length) return ["error", stuck.length === 1 ? `“${stuck[0].asset.title}” stays in this browser only: ${stuck[0].text}` : `${n(stuck.length)} stay in this browser only: ${stuck.map((x) => `“${x.asset.title}”`).join(", ")}`];
    const waiting = ids.filter((x) => { const a = this.lib.get(x); return a && !a.sha256; }).length;
    if (missing.length) {
      const why = missing.map((a) => this.lib.why(a.id));
      const has = (c: ErrorCode) => why.find((w) => w?.code === c);
      if (has("full")) return ["error", `${n(missing.length)} not fetched: ${NO_ROOM}`];
      const door = has("signin") ?? has("auth");
      if (door) return ["error", `${n(missing.length)} not fetched: ${door.text}`];
      const gone = missing.filter((_, i) => why[i]?.code === "not_found" || why[i]?.code === "damaged");
      if (gone.length === missing.length) return ["error", gone.length === 1 ? this.lib.why(gone[0].id)!.text : `${n(gone.length)} cannot be fetched, the server's copies are gone or damaged: ${gone.map((a) => `“${a.title}”`).join(", ")}`];
      return ["waiting", `${n(missing.length)} not fetched yet: they come when the server is reachable`];
    }
    if (waiting) return ["waiting", `${n(waiting)} not on the server yet: sent when the connection is better`];
    return ["idle", "Scenes are in step with your other devices"];
  }
}

const navigatorOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

/** The scenes without one file. Sounds after the keys close up. */
export function withoutFile(scenes: Scene[], id: string): Scene[] {
  return mapSceneAssets(scenes, (x) => (x === id ? null : x)).map((sc) => ({ ...sc, pads: sc.pads.filter((p, i) => i < 8 || p.asset_id).map((p, i) => ({ ...p, key: i + 1 })) }));
}
