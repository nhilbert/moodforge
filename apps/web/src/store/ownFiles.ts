// Own files from the GM's computer (picked, or dropped onto the page) on their way into the library.
// Before anything is stored, each file is checked against what the library has, in this browser and
// on the server, so the same piece is not kept twice:
// - the same content (by hash): nothing is added, the copy that is there is used;
// - the same name and length as a library file but other content (another format, changed tags):
//   the GM is asked whether it is a further copy or the piece they already have;
// - anything else is checked (does it play?), measured and stored in this browser.
// Uploading new files to the server library is left to the caller (store/server.ts, shareWithServer).

import { layerOf, type Asset, type AssetKind } from "@moodforge/domain";
import { ACCEPT, InvalidFile, sha256, titleOf, type Library } from "./library";
import { download, keepServerCopy, serverCopy } from "./server";
import { serverLibrary } from "./variants";

const KINDS: AssetKind[] = ["music", "stinger", "ambience_bed", "ambience_spot", "fx"];
const EXTENSIONS = new Set(ACCEPT.split(",").filter((x) => x.startsWith(".")).map((x) => x.slice(1)));

/** Audio by its type or name; whether it really plays is found out when it is stored. */
export const isAudioFile = (f: File) => f.type.startsWith("audio/") || EXTENSIONS.has(f.name.split(".").pop()?.toLowerCase() ?? "");

/** A file with the name and length of a library file, but other content. */
export interface Lookalike { file: File; like: Asset }

export interface Brought {
  /** What the files are in the library now, each once, in the order given: new files and the copies that were there already. */
  assets: Asset[];
  /** Stored in this browser by this call; the server library has no copy of these yet. */
  added: Asset[];
  /** Files the library had already, with the copy that is used in their place. */
  known: { name: string; asset: Asset }[];
  /** Left out: not audio, or not playable in this browser. */
  bad: string[];
  /** Why the rest was left out, when storing had to stop (no room in this browser). */
  stopped?: string;
}

export interface BringOptions {
  /** Labels for new files (mood, state tag). Copies the library already has keep theirs. */
  extra?: Partial<Asset>;
  /** The server library can be asked. */
  server: boolean;
  progress?: (text: string) => void;
  /** More files than a slip of the hand should add: go on? Without it, every count goes through. */
  many?: (count: number) => Promise<boolean>;
  /** True stores the lookalikes as further copies, false uses the library's files. Without it they are stored. */
  lookalikes?: (pairs: Lookalike[]) => Promise<boolean>;
}

/** From this many files on, `many` is asked first. */
export const MANY_FILES = 40;

/** Content hashes of files stored here that the server has not seen (those carry no hash of their own). */
const hashes = new Map<string, string>();

/** One batch at a time: two drops of the same file must not both find the library without it. */
let queue: Promise<unknown> = Promise.resolve();

/** Brings files into the library, checked for duplicates. See the notes at the top of this file. */
export function bringIn(lib: Library, files: File[], kind: AssetKind, opts: BringOptions): Promise<Brought> {
  const run = queue.then(() => bringInNow(lib, files, kind, opts));
  queue = run.catch(() => undefined);
  return run;
}

type Check =
  | { is: "same"; local?: Asset; server?: Asset }
  /** The same content as an earlier file of this batch. */
  | { is: "repeat"; of: number }
  | { is: "like"; like: Asset }
  | { is: "new" };

async function bringInNow(lib: Library, files: File[], kind: AssetKind, opts: BringOptions): Promise<Brought> {
  const out: Brought = { assets: [], added: [], known: [], bad: [] };
  const audio = files.filter(isAudioFile);
  if (audio.length >= MANY_FILES && opts.many && !(await opts.many(audio.length))) return out;
  out.bad = files.filter((f) => !isAudioFile(f)).map((f) => f.name);

  // First the checks, which are quick, so the question about lookalikes comes before the slow part.
  let server = opts.server;
  const sameLayer = KINDS.filter((k) => layerOf(k) === layerOf(kind));
  const serverFiles = server ? await serverLibrary(sameLayer).catch(() => [] as Asset[]) : [];
  const checks: Check[] = [];
  const hashOf: (string | undefined)[] = [];
  const lengthOf: (number | undefined)[] = [];
  const first = new Map<string, number>();
  for (const [i, f] of audio.entries()) {
    opts.progress?.(`Checking ${i + 1} of ${audio.length}…`);
    const hash = hashOf[i] = await sha256(f).catch(() => undefined); // no hash (page not served securely): the server still keeps one copy per content
    if (hash !== undefined && first.has(hash)) { checks.push({ is: "repeat", of: first.get(hash)! }); continue; }
    if (hash !== undefined) first.set(hash, i);
    const local = hash ? await localCopy(lib, f.size, hash) : undefined;
    if (local) { checks.push({ is: "same", local }); continue; }
    if (hash && server) {
      try {
        // A file marked deleted in the library does not count: adding it again brings it back.
        const s = await serverCopy(hash);
        if (s?.status === "active") { checks.push({ is: "same", server: s }); continue; }
      } catch { server = false; /* not reachable: do not wait for it again with every file */ }
    }
    lengthOf[i] = await audioDuration(f);
    const like = lookalike(titleOf(f.name), lengthOf[i], [...lib.all().filter((a) => sameLayer.includes(a.kind)), ...serverFiles]);
    checks.push(like ? { is: "like", like } : { is: "new" });
  }
  const alike = checks.flatMap((c, i) => (c.is === "like" ? [{ file: audio[i], like: c.like }] : []));
  const asNew = alike.length && opts.lookalikes ? await opts.lookalikes(alike) : true;

  const result: (Asset | undefined)[] = [];
  const use = (i: number, name: string, a: Asset, wasThere: boolean) => {
    result[i] = a;
    if (!out.assets.some((x) => x.id === a.id)) out.assets.push(a);
    if (wasThere) out.known.push({ name, asset: a });
  };
  for (const [i, f] of audio.entries()) {
    const c = checks[i];
    opts.progress?.(`Adding ${i + 1} of ${audio.length}: “${titleOf(f.name)}”…`);
    try {
      if (c.is === "repeat") {
        const a = result[c.of];
        if (a) use(i, f.name, a, true); else if (out.bad.includes(audio[c.of].name)) out.bad.push(f.name);
      } else if (c.is === "same") {
        // The server library's file, now in this browser too: stored from the file at hand, nothing
        // is downloaded. That also holds for a file this browser only lists so far (from a sync):
        // the file at hand becomes its file, or the drop would be thrown away and the download still owed.
        const local = c.local?.remote ? ((await lib.fill(c.local.id, f)) ?? c.local) : c.local;
        use(i, f.name, local ?? (await keepServerCopy(lib, c.server!, f)), true);
      } else if (c.is === "like" && !asNew) {
        use(i, f.name, lib.get(c.like.id) ?? (await download(lib, c.like)), true);
      } else {
        const a = await lib.importFile(f, kind);
        const next: Asset = { ...a, ...opts.extra, ...(lengthOf[i] ? { duration_ms: Math.round(lengthOf[i]!) } : {}) };
        await lib.update(next);
        if (hashOf[i]) hashes.set(next.id, hashOf[i]!);
        out.added.push(next);
        use(i, f.name, next, false);
      }
    } catch (e) {
      if (e instanceof InvalidFile) { out.bad.push(f.name); continue; }
      // No room, or the library's file could not be fetched: what follows would fail the same way.
      out.stopped = (e as Error).message;
      break;
    }
  }
  return out;
}

/** This browser's file with the given content, if it has one. */
async function localCopy(lib: Library, bytes: number, hash: string): Promise<Asset | undefined> {
  for (const a of lib.all()) {
    if (a.sha256) { if (a.sha256 === hash) return a; continue; }
    // An own file the server has not seen carries no hash: one of the same size is read and compared.
    if (a.bytes !== bytes) continue;
    let h = hashes.get(a.id);
    if (!h) {
      const blob = await lib.blob(a.id);
      if (!blob) continue;
      hashes.set(a.id, h = await sha256(blob));
    }
    if (h === hash) return a;
  }
  return undefined;
}

const plain = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * A library file with this name and, within a second, this length: most likely the same recording
 * in another format or with other tags. Without a length on both sides nothing is claimed.
 */
export function lookalike(title: string, duration_ms: number | undefined, library: Asset[]): Asset | undefined {
  const name = plain(title);
  if (!name || !duration_ms) return undefined;
  return library.find((a) => a.status === "active" && !!a.duration_ms && Math.abs(a.duration_ms - duration_ms) <= 1000 && plain(a.title) === name);
}

/** Length of an audio file in ms, read from its header (no decoding). */
export function audioDuration(f: Blob): Promise<number | undefined> {
  return new Promise((res) => {
    const url = URL.createObjectURL(f);
    const a = new Audio();
    a.preload = "metadata";
    a.onloadedmetadata = () => { URL.revokeObjectURL(url); res(Number.isFinite(a.duration) ? a.duration * 1000 : undefined); };
    a.onerror = () => { URL.revokeObjectURL(url); res(undefined); };
    a.src = url;
  });
}
