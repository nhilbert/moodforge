// Audio files dragged from the computer onto the page. `useFileDrag` tells a screen that files are
// in the air, so its drop places can show themselves; `DropZone` is such a place. Whole folders can
// be dropped. What is dropped goes the same way as files chosen with the file button: through the
// duplicate check of store/ownFiles.ts, with its two questions asked here.

import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Asset, AssetKind } from "@moodforge/domain";
import type { Library } from "../store/library";
import { titleOf } from "../store/library";
import { bringIn, isAudioFile, type BringOptions, type Brought } from "../store/ownFiles";
import { ask } from "./Confirm";

const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");

/**
 * True while files are dragged over the window. Also makes a drop that misses every drop place do
 * nothing: the browser would otherwise open the file and leave the app.
 */
export function useFileDrag(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let depth = 0; // dragenter and dragleave come once per element crossed
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setOn(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setOn(false); } };
    const over = (e: DragEvent) => { if (hasFiles(e) && !e.defaultPrevented) { e.preventDefault(); e.dataTransfer!.dropEffect = "none"; } };
    const drop = (e: DragEvent) => { depth = 0; setOn(false); if (hasFiles(e)) e.preventDefault(); };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return on;
}

/** A place to drop files. `armed` (files are in the air) outlines it; it lights up while they are over it. */
export function DropZone({ armed, class: cls, onFiles, children }: {
  armed: boolean; class?: string; onFiles: (files: File[]) => void; children: ComponentChildren;
}) {
  const [over, setOver] = useState(false);
  useEffect(() => { if (!armed) setOver(false); }, [armed]);
  return (
    <div class={`dropz ${cls ?? ""} ${armed ? "armed" : ""} ${over ? "over" : ""}`}
      // A drop place inside this one answers first; then this one stays out of it.
      onDragOver={(e) => { if (!hasFiles(e) || e.defaultPrevented) return; e.preventDefault(); e.dataTransfer!.dropEffect = "copy"; setOver(true); }}
      onDragLeave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => {
        if (!hasFiles(e) || e.defaultPrevented) return;
        e.preventDefault();
        setOver(false);
        void droppedFiles(e.dataTransfer!).then(onFiles);
      }}>
      {children}
    </div>
  );
}

/**
 * The files of a drop. Folders are opened (an album dropped whole): their audio files, in name
 * order. What else lies in a folder (covers, notes) was not chosen file by file and is passed over.
 */
export async function droppedFiles(dt: DataTransfer): Promise<File[]> {
  // All of this is read before the first await: the drop's data is gone once its handler has returned.
  const files = Array.from(dt.files);
  const items = Array.from(dt.items).filter((i) => i.kind === "file").map((i) => ({ entry: i.webkitGetAsEntry?.() ?? null, file: i.getAsFile() }));
  if (!items.some((i) => i.entry?.isDirectory)) return files;
  const out: File[] = [];
  const walk = async (dir: FileSystemDirectoryEntry): Promise<void> => {
    const reader = dir.createReader();
    const inside: FileSystemEntry[] = [];
    // A folder is read in portions; an empty one ends it.
    for (;;) {
      const part = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!part.length) break;
      inside.push(...part);
    }
    inside.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
    for (const e of inside) {
      if (e.isDirectory) { await walk(e as FileSystemDirectoryEntry); continue; }
      const f = await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej));
      if (isAudioFile(f)) out.push(f);
    }
  };
  try {
    for (const i of items) {
      if (i.entry?.isDirectory) await walk(i.entry as FileSystemDirectoryEntry);
      else if (i.file) out.push(i.file);
    }
  } catch { return files; /* a folder that cannot be read: what the drop itself lists */ }
  return out;
}

const some = (items: string[], max = 4) => items.slice(0, max).join(", ") + (items.length > max ? ` and ${items.length - max} more` : "");
const quoted = (names: string[], max?: number) => some(names.map((n) => `“${n}”`), max);

/** Own files into the library, with the questions the duplicate check may have. */
export function bringInAsking(lib: Library, files: File[], kind: AssetKind, opts: Pick<BringOptions, "extra" | "server" | "progress">): Promise<Brought> {
  return bringIn(lib, files, kind, {
    ...opts,
    many: (n) => ask({
      title: `Add ${n} files?`,
      body: [`That is a lot at once. Each one is checked and stored in this browser${opts.server ? ", then uploaded to the server library" : ""}.`],
      ok: `Add ${n} files`,
    }),
    // Esc and a click outside answer like the second button: nothing is stored twice.
    lookalikes: (pairs) => ask({
      title: pairs.length === 1 ? `“${titleOf(pairs[0].file.name)}” looks like a track you already have` : `${pairs.length} files look like tracks you already have`,
      body: [
        `${pairs.length === 1 ? "It has" : "They have"} the name and length of ${pairs.length === 1 ? "a file" : "files"} in your library, but ${pairs.length === 1 ? "is" : "are"} not the same file${pairs.length === 1 ? "" : `: ${quoted(pairs.map((p) => titleOf(p.file.name)))}`}. That happens with another format or changed tags.`,
        `“Add as new” keeps ${pairs.length === 1 ? "both" : "them next to the ones you have"}.`,
      ],
      ok: "Add as new",
      cancel: "Use what I have",
    }),
  });
}

/** What the duplicate check did, said for the GM: one sentence per thing that needs saying. */
export function broughtNotes(r: Brought, o: { placed?: Asset[]; there?: Asset[]; into?: string } = {}) {
  const shown = o.placed ?? r.assets;
  const known = r.known.filter((k) => shown.includes(k.asset));
  // A copy the library holds under another name is named with both.
  const name = (k: Brought["known"][number]) => `“${k.asset.title}”${k.asset.title === titleOf(k.name) ? "" : ` (here as “${k.name}”)`}`;
  return {
    known: known.length ? `Already in your library, not stored again: ${some([...new Set(known.map(name))])}.` : "",
    there: o.there?.length ? `Already in ${o.into}: ${quoted(o.there.map((a) => a.title))}.` : "",
    bad: [
      r.bad.length ? `Left out, not audio this browser can play: ${quoted(r.bad)}. Use MP3, WAV, OGG, FLAC or M4A.` : "",
      r.stopped ?? "",
    ].filter(Boolean).join(" "),
  };
}
