// One file in the library's list: ▶, its name and labels, where it is and which scenes use it, and
// what can be done with it. "Labels" and "Add to scene" open a panel below it.

import { CloudUpload, MonitorX, Trash2, Undo2 } from "lucide-preact";
import { DEFAULT_MOODS, soundCategory, type AssetKind } from "@moodforge/domain";
import type { Setup } from "../../store/db";
import type { LibraryActions } from "../../store/libraryActions";
import { canShare, groupOf, stateOf, type Entry } from "../../store/libraryView";
import { EditableTitle } from "../EditableTitle";
import { length } from "../format";
import { VOCALS_LABEL } from "../labels";
import { AddToScene } from "./AddToScene";
import { LabelsPanel } from "./LabelsPanel";
import { KIND_LABEL } from "./words";

/** The panel that is open below a row. */
export type Panel = "add" | "labels";

export function Row({ e, scenes, setup, act, playing, deleted, srv, serverRead, sharing, moved, isOpen, onOpen, onListen, onKind, onShare, onGoThere, onError }: {
  e: Entry;
  /** Names of the scenes that use it. */
  scenes: string[];
  setup: Setup;
  act: LibraryActions;
  playing: boolean;
  /** Shown among the deleted files: it can only be restored. */
  deleted: boolean;
  /** Whether the server library can be reached, and whether its files are on the page yet. */
  srv: boolean; serverRead: boolean;
  /** An upload is running; one at a time. */
  sharing: boolean;
  /** Filed under another kind just now (see LabelsPanel). */
  moved: boolean;
  isOpen: Panel | null;
  onOpen: (panel: Panel | null) => void;
  onListen: () => void; onKind: (kind: AssetKind) => void; onShare: () => void; onGoThere: () => void;
  onError: (x: unknown) => void;
}) {
  const a = e.a;
  const st = stateOf(a);
  return (
    <div class={`lib-row ${isOpen ? "open" : ""}`}>
      <div class="lib-main">
        <button class="play" aria-label={`${playing ? "Stop" : "Listen to"} ${a.title}`} onClick={onListen}>{playing ? "■" : "▶"}</button>
        <div class="nm" title={a.description || a.title}>
          <EditableTitle value={a.title} onSave={(title) => act.label(e, { title })} label="Rename" />
          <small>
            {[KIND_LABEL[a.kind], a.role === "opener" ? "fight opener" : st ? `for ${st}` : "", length(a.duration_ms),
              groupOf(a.kind) === "music" ? VOCALS_LABEL[a.vocals ?? "none"] : soundCategory(a.category)?.label ?? a.category ?? "",
              a.source === "generated" ? "generated" : a.source === "test_tone" ? "test tone" : "own file"].filter(Boolean).join(" · ")}
          </small>
          <span class="tagrow">
            {(a.moods ?? []).map((m) => <span key={m} class="tagc" style={{ "--mc": DEFAULT_MOODS[m] ?? "var(--b-dim)" }}>{m}</span>)}
            {groupOf(a.kind) === "music" && !a.moods?.length && <span class="tagc v">no mood</span>}
            <span class={`where ${e.local && !e.local.remote ? "" : "srv"}`}>{e.local?.remote ? "server library, fetched when needed" : e.local && e.server ? "browser + server" : e.local ? "this browser" : "server library"}</span>
            {scenes.length > 0 && <span class="muted">in {scenes.slice(0, 3).join(", ")}{scenes.length > 3 ? ` +${scenes.length - 3}` : ""}</span>}
          </span>
        </div>
        <div class="acts">
          {deleted ? (
            <button class="btn" onClick={() => void act.restore(e)}><Undo2 size={15} aria-hidden /> Restore</button>
          ) : (<>
            <button class={`lnk ${isOpen === "labels" ? "on" : ""}`} onClick={() => onOpen(isOpen === "labels" ? null : "labels")}>Labels</button>
            <button class={`btn ${isOpen === "add" ? "on" : ""}`} onClick={() => onOpen(isOpen === "add" ? null : "add")}>Add to scene</button>
            {srv && serverRead && canShare(e) && (
              <button class="ib del up" aria-label={`Upload ${a.title} to the server library`} title="Upload to the server library" disabled={sharing} onClick={onShare}><CloudUpload size={17} aria-hidden /></button>
            )}
            {srv && e.server && e.local?.sha256 && !e.local.remote && !scenes.length && (
              <button class="ib del here" aria-label={`Remove ${a.title} from this browser only`} title="Remove from this browser only: the server library keeps it" onClick={() => void act.removeHere(e)}><MonitorX size={17} aria-hidden /></button>
            )}
            <button class="ib del" aria-label={`Delete ${a.title}`} title="Delete everywhere" onClick={() => void act.remove(e)}><Trash2 size={17} aria-hidden /></button>
          </>)}
        </div>
      </div>
      {isOpen === "labels" && (
        <LabelsPanel e={e} moved={moved} onLabel={(patch) => void act.label(e, patch)} onKind={onKind} onGoThere={onGoThere} />
      )}
      {isOpen === "add" && (
        <AddToScene e={e} setup={setup} defaultState={st} onAdd={async (sceneId, target) => { await act.add(e, sceneId, target); onOpen(null); }} onError={onError} />
      )}
    </div>
  );
}
