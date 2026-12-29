// Own files into the library: chosen with the button or dropped anywhere on the page, each checked
// against the library first so the same piece is not stored twice (store/ownFiles.ts), then copied to
// the server library. `useUpload` does it, `UploadPanel` holds the choices.

import { useState } from "preact/hooks";
import { GAME_STATES, MUSIC_MOODS, type Asset, type AssetKind } from "@moodforge/domain";
import { ACCEPT, type Library } from "../../store/library";
import type { LibraryActions } from "../../store/libraryActions";
import { groupOf, type Group } from "../../store/libraryView";
import { bringInAsking, broughtNotes } from "../FileDrop";
import { KIND_LABEL } from "./words";

export function useUpload({ lib, srv, shareAdded, onError, onShow }: {
  lib: Library;
  /** Whether the server library can be reached. */
  srv: boolean;
  shareAdded: LibraryActions["shareAdded"];
  onError: (x: unknown) => void;
  /** Files came in: the page shows this group. */
  onShow: (group: Group) => void;
}) {
  const [upKind, setUpKind] = useState<AssetKind>("music");
  const [upMood, setUpMood] = useState("");
  const [upState, setUpState] = useState("");
  const [upBusy, setUpBusy] = useState<string | null>(null);
  const [upNote, setUpNote] = useState("");
  // Files into this browser, then a copy into the server library. What the library has already
  // (found by content, or by name and length after asking) is not added again.
  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUpNote(""); onError(null);
    try {
      setUpBusy(`Checking ${files.length} file${files.length === 1 ? "" : "s"}…`);
      const extra: Partial<Asset> = upKind === "music"
        ? { ...(upMood ? { moods: [upMood] } : {}), ...(upState ? { tags: [`state:${upState}`] } : {}) }
        : {};
      const r = await bringInAsking(lib, files, upKind, { extra, server: srv, progress: setUpBusy });
      const added = r.added;
      const said = broughtNotes(r);
      const shared = srv ? await shareAdded(added, setUpBusy) : 0;
      // Show what came in (new files and the copies that were there), not what the filters happened to be on.
      if (r.assets.length) onShow(r.assets.every((a) => groupOf(a.kind) === groupOf(upKind)) ? groupOf(upKind) : "all");
      setUpNote([
        added.length ? `Added ${added.length} file${added.length === 1 ? "" : "s"}${srv ? (shared === added.length ? " to this browser and the server library." : `; ${shared} reached the server library, the others stay in this browser for now.`) : " to this browser."}` : "",
        said.known, said.bad,
      ].filter(Boolean).join(" "));
    } catch (x) { onError(x); } finally { setUpBusy(null); }
  };
  /** What a dropped file becomes, as the drop bar says it. */
  const upAs = `${upKind === "music" ? "music" : `${/^[aeiou]/.test(KIND_LABEL[upKind]) ? "an" : "a"} ${KIND_LABEL[upKind]}`}${upKind === "music" && upMood ? `, mood ${upMood}` : ""}`;
  return { upKind, setUpKind, upMood, setUpMood, upState, setUpState, upBusy, upNote, upload, upAs };
}

export function UploadPanel({ up, srv }: { up: ReturnType<typeof useUpload>; srv: boolean }) {
  const { upKind, setUpKind, upMood, setUpMood, upState, setUpState, upBusy, upNote, upload } = up;
  return (
    <section class="lib-up">
      <label><span class="hd5">What is it?</span>
        <select value={upKind} onChange={(e) => setUpKind((e.target as HTMLSelectElement).value as AssetKind)}>
          <option value="music">Music</option>
          <option value="ambience_bed">Ambience background (loops)</option>
          <option value="ambience_spot">Ambience spot (single sounds now and then)</option>
          <option value="fx">Sound (for a key)</option>
        </select>
      </label>
      {upKind === "music" && (
        <>
          <label><span class="hd5">Mood</span>
            <select value={upMood} onChange={(e) => setUpMood((e.target as HTMLSelectElement).value)}>
              <option value="">set later</option>
              {MUSIC_MOODS.map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
          <label><span class="hd5">Made for</span>
            <select value={upState} onChange={(e) => setUpState((e.target as HTMLSelectElement).value)}>
              <option value="">any state</option>
              {GAME_STATES.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
        </>
      )}
      <span class={`filebtn btn pri ${upBusy ? "dis" : ""}`}>{upBusy ?? "Choose files…"}
        <input type="file" accept={ACCEPT} multiple disabled={!!upBusy} aria-label="Choose audio files to upload"
          onChange={(e) => { const i = e.target as HTMLInputElement; const f = Array.from(i.files ?? []); i.value = ""; void upload(f); }} />
      </span>
      <p class="muted small">MP3, WAV, OGG, FLAC or M4A. <span class="dropsay">Files and folders can also be dropped anywhere on this page. </span>What the library already has is not added again. {srv ? "Files go into this browser and the server library, which measures length and loudness." : "The server cannot be reached: files go into this browser only."}</p>
      {upNote && <p class="hint">{upNote}</p>}
    </section>
  );
}
