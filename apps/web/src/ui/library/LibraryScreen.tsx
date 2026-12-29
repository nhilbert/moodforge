// The whole library on one page: what this browser holds and what the server library holds, merged
// by content (sha256). Filters by kind, mood, state, where and use; ▶ to listen; music labels (mood,
// voices) changed in place; any track added to a scene from here (server-only files are downloaded
// first); own files brought in. This file holds the page's state and puts the parts together: what
// the list shows is decided in store/libraryView.ts, what happens to files in store/libraryActions.ts.

import { useEffect, useMemo, useState } from "preact/hooks";
import { Upload } from "lucide-preact";
import type { AssetKind } from "@moodforge/domain";
import type { Library } from "../../store/library";
import type { Setup } from "../../store/db";
import { libraryActions } from "../../store/libraryActions";
import { canShare, deletedEntries, filterEntries, GROUPS, groupOf, libraryEntries, NO_FILTERS, sortEntries, usage, type Entry, type Filters, type Sort } from "../../store/libraryView";
import { fileUrl, type Health } from "../../store/server";
import { DropZone, useFileDrag } from "../FileDrop";
import { Problem } from "../Problem";
import { usePreview } from "../usePreview";
import { FilterPanel } from "./Filters";
import { Row, type Panel } from "./Row";
import { UploadPanel, useUpload } from "./Upload";
import { useServerLibrary } from "./useServerLibrary";
import { askDelete, askRefile } from "./words";

const PAGE = 60;
const SORTS: [Sort, string][] = [
  ["new", "newest first"], ["old", "oldest first"], ["az", "name A–Z"], ["za", "name Z–A"],
  ["long", "longest first"], ["short", "shortest first"], ["used", "most used in scenes"],
];

export function LibraryScreen({ lib, setup, srv }: {
  lib: Library; setup: Setup; srv: Health | null;
}) {
  const [, force] = useState(0);
  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);
  const [filters, setFilters] = useState<Filters>({ ...NO_FILTERS, group: "music" });
  const { group, where } = filters;
  const [limit, setLimit] = useState(PAGE);
  const [sort, setSort] = useState<Sort>("new");
  const [open, setOpen] = useState<{ key: string; what: Panel } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  /** Rows filed under another kind in this view: they stay in place (with a note) until the filters change. */
  const [kept, setKept] = useState<Set<string>>(new Set());
  const reset = () => { setLimit(PAGE); setKept(new Set()); };
  const show = (patch: Partial<Filters>) => { setFilters((f) => ({ ...f, ...patch })); reset(); };
  const { playing, play } = usePreview();
  const { server, setServer, offline, deleted, setDeleted } = useServerLibrary(!!srv, where === "deleted", setErr);

  const entries = useMemo(() => libraryEntries(lib, server ?? []), [lib.size, lib.all(), server]);
  const used = useMemo(() => usage(setup.scenes), [setup]);
  const list = sortEntries(filterEntries(where === "deleted" ? deletedEntries(deleted ?? []) : entries, filters, used, kept), sort, used);
  const browserOnly = entries.filter(canShare);
  const counts = { all: entries.length, browser: entries.filter((e) => e.local).length, serverOnly: entries.filter((e) => !e.local).length };

  const act = libraryActions({
    lib, setup, used, online: !!srv, onError: setErr, mayDelete: (e, scenes, onKey) => askDelete(e, scenes, onKey, !!srv), mayRefile: askRefile,
    onServer: (change) => setServer((l) => l && change(l)),
    onDeleted: (change) => setDeleted((l) => l && change(l)),
  });

  const listen = (e: Entry) => play(e.key, async () => {
    if (!e.local) return fileUrl(e.server!.id);
    const b = await lib.blob(e.local.id);
    if (!b) throw new Error(lib.why(e.local.id)?.text ?? `“${e.a.title}” is missing from this browser's storage.`);
    return b;
  }).catch(setErr);

  const refile = async (e: Entry, kind: AssetKind) => {
    if (!(await act.refile(e, kind))) return;
    // The row stays where it is (a row must not vanish while it is being edited); its panel says where it went.
    if (group !== "all" && !GROUPS[group].includes(kind)) setKept((k) => new Set(k).add(e.key));
  };

  const [sharing, setSharing] = useState<string | null>(null);
  const share = async (list: Entry[]) => { await act.share(list, setSharing); setSharing(null); };

  const dragging = useFileDrag();
  const [upOpen, setUpOpen] = useState(false);
  const up = useUpload({ lib, srv: !!srv, shareAdded: act.shareAdded, onError: setErr, onShow: (group) => show({ group, where: "" }) });
  const { upBusy, upAs, upload } = up;
  return (
    <DropZone armed={dragging} class="lib-drop" onFiles={(f) => { if (upBusy) return; setUpOpen(true); void upload(f); }}>
    {dragging && <div class="dropbar" role="status">{upBusy ? "Still adding the last files. Drop these when that is done." : `Drop to add to your library as ${upAs}`}</div>}
    <div class="page library">
      <div class="phead2" data-tour="library">
        <h1>Library</h1>
        <span class="muted">
          {counts.all} files · {counts.browser} in this browser{server ? ` · ${counts.serverOnly} only in the server library` : ""}
          {server && browserOnly.length > 0 && <> · {browserOnly.length} only in this browser <button class="lnk" disabled={!!sharing} onClick={() => void share(browserOnly)}>{sharing ?? "upload them to the server library"}</button></>}
        </span>
        <button class={`btn pri upbtn ${upOpen ? "on" : ""}`} aria-expanded={upOpen} onClick={() => setUpOpen(!upOpen)}><Upload size={16} aria-hidden /> Own files</button>
      </div>
      {upOpen && <UploadPanel up={up} srv={!!srv} />}
      {offline && <p class="hint">{offline}: only this browser's files show.</p>}
      {!offline && server === null && <p class="hint">Loading the server library…</p>}
      <Problem err={err} onDismiss={() => setErr(null)} />

      <div class="lib-layout">
        <FilterPanel filters={filters} entries={entries} srv={!!srv} onChange={show} />

        <section class="lib-col">
          <div class="lib-top">
            <p class="muted small">{where === "deleted" ? (deleted === null ? "Loading deleted files…" : `${list.length} deleted file${list.length === 1 ? "" : "s"}`) : list.length === entries.length ? `${list.length} files` : `${list.length} of ${entries.length} files`}</p>
            <label class="sortby"><span>Sort</span>
              <select value={sort} onChange={(e) => { setSort((e.target as HTMLSelectElement).value as Sort); reset(); }}>
                {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </div>
          <div class="lib-list">
            {list.slice(0, limit).map((e) => (
              <Row key={e.key} e={e} setup={setup} act={act} scenes={e.local ? used.get(e.local.id) ?? [] : []}
                playing={playing === e.key} onListen={() => void listen(e)}
                deleted={where === "deleted"} srv={!!srv} serverRead={!!server} sharing={!!sharing} onShare={() => void share([e])}
                isOpen={open?.key === e.key ? open.what : null} onOpen={(what) => setOpen(what && { key: e.key, what })}
                moved={kept.has(e.key)} onKind={(kind) => void refile(e, kind)} onGoThere={() => show({ group: groupOf(e.a.kind) })}
                onError={setErr} />
            ))}
            {!list.length && <p class="muted">{entries.length ? "Nothing matches these filters." : "The library is empty. Add your own files here, build the test-tone demo in Settings, or plan an adventure on the Adventure tab."}</p>}
          </div>
          {list.length > limit && <button class="btn" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, list.length - limit)} more</button>}
        </section>
      </div>
    </div>
    </DropZone>
  );
}
