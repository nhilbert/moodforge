// Right column, adding to a place in the scene: the library first (closest to the scene on top), then
// own files, then ✦ find or generate on the server. AddPanel serves music, takes of a part and
// sounds; AddPart puts it to use for a new ambience part, which is continuous or plays now and then.

import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { newPart, type AmbienceElement, type Asset, type AssetKind, type GameState } from "@moodforge/domain";
import { ACCEPT } from "../../store/library";
import type { Fetched } from "../../store/server";
import { ensureLocal, matchesQuery, serverLibrary, titleStem, variantSets, wholeLibrary, type Found } from "../../store/variants";
import { DropZone } from "../FileDrop";
import { length } from "../format";
import { GenerateButton } from "../Generate";
import { Problem } from "../Problem";
import type { Ctx } from "./ctx";
import { MUSIC_KINDS } from "./music";

function FilePick({ label, multiple = true, onFiles }: { label: string; multiple?: boolean; onFiles: (f: File[]) => void }) {
  return (
    <span class="filebtn btn">{label}
      <input type="file" aria-label={label} accept={ACCEPT} multiple={multiple} onChange={(e) => { const i = e.target as HTMLInputElement; const f = Array.from(i.files ?? []); i.value = ""; onFiles(f); }} />
    </span>
  );
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

export function AddPart({ c, bedId }: { c: Ctx; bedId: string }) {
  const [type, setType] = useState<AmbienceElement["type"]>("continuous");
  const bed = c.sc.soundscapes.find((b) => b.id === bedId);
  if (!bed) return null;
  const addPart = (assets: Asset[], label?: string) => {
    if (!assets.length) return;
    // Several files are variants of one sound: the part takes their common name ("Fox bark", not "Fox bark 1").
    const el = newPart(label ?? (assets.length > 1 ? titleStem(assets[0].title) : assets[0].title), type, assets.map((a) => a.id));
    return c.edit((s) => { s.soundscapes.find((b) => b.id === bedId)!.elements.push(el); }).then(() => c.setSel({ k: "part", bed: bedId, el: el.id }));
  };
  return (
    <AddPanel c={c} eyebrow="Add to ambience" title={bed.name} kinds={type === "continuous" ? ["ambience_bed"] : ["ambience_spot", "fx"]}
      inScene={bed.elements.flatMap((e) => e.assets)} fileKind={type === "continuous" ? "ambience_bed" : "ambience_spot"}
      genKind={type === "continuous" ? "ambience_bed" : "ambience_spot"} multiNote="Several files at once become alternating takes of one part."
      onAdd={(a) => addPart(a)} onGenerated={(res, desc) => addPart(res.flatMap((r) => r.assets), desc.length > 32 ? `${desc.slice(0, 31)}…` : desc)}
      before={
        <div class="mode seg2" role="group" aria-label="Kind of part">
          <button aria-pressed={type === "continuous"} class={type === "continuous" ? "on" : ""} onClick={() => setType("continuous")}>Continuous</button>
          <button aria-pressed={type === "occasional"} class={type === "occasional" ? "on" : ""} onClick={() => setType("occasional")}>Now and then</button>
        </div>
      } />
  );
}

/** Library first, then own files, then the server (find or generate). */
export function AddPanel({ c, eyebrow, title, kinds, inScene, fileKind, genKind, state, multiNote, before, onAdd, onGenerated, nested, single }: {
  c: Ctx; eyebrow: string; title: string; nested?: boolean; kinds: AssetKind[]; inScene: string[]; fileKind: AssetKind; genKind: AssetKind; state?: GameState;
  multiNote?: string; before?: ComponentChildren;
  /** The place holds one file (a sound key): of several picked or dropped, the first is taken. */
  single?: boolean;
  onAdd: (a: Asset[]) => Promise<void> | void;
  onGenerated: (r: Fetched[], desc: string) => Promise<void> | void;
}) {
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  // The whole library answers: this browser's files and the server library's (fetched when chosen).
  const [serverLib, setServerLib] = useState<Asset[]>([]);
  useEffect(() => {
    if (!c.srv) return;
    let live = true;
    serverLibrary(kinds).then((l) => { if (live) setServerLib(l); }, () => undefined);
    return () => { live = false; };
  }, [!!c.srv, kinds.join()]);
  // The scene's mood counts as context, so tracks tagged with it rank first.
  const context = `${c.sc.name} ${c.sc.summary} ${title} ${c.sc.default_mood}`;
  const { sets, there } = useMemo(() => {
    const ctx = words(context);
    const text = (a: Asset) => [a.title, a.description ?? "", ...(a.tags ?? []), ...(a.moods ?? []), a.category ?? ""].join(" ").toLowerCase();
    const found = wholeLibrary(c.lib, serverLib, kinds).filter((f) => matchesQuery(f.asset, q));
    // What is in the scene already is no choice here: counted, not listed.
    const free = found.filter((f) => !(f.local && inScene.includes(f.local.id)));
    const score = (f: Found) => [...words(text(f.asset))].filter((w) => ctx.has(w)).length;
    free.sort((x, y) => score(y) - score(x) || x.asset.title.localeCompare(y.asset.title, undefined, { numeric: true }));
    return { sets: variantSets(free), there: found.length - free.length };
  }, [c.lib.size, serverLib, q, kinds.join(), context, inScene.join()]);
  const SHOWN = 6;
  const shown = all ? sets.slice(0, 60) : sets.slice(0, SHOWN);
  const meta = (a: Asset, f: Found) => [
    kinds.length > 1 ? a.kind.replace("_", " ") : "", length(a.duration_ms), a.moods?.[0] ?? "",
    a.source === "generated" ? "generated" : a.source === "test_tone" ? "test tone" : "own file", f.local ? "" : "in the server library",
  ].filter(Boolean).join(" · ");
  /** Adds files (fetched from the server library first when this browser has no copy); several become one set. */
  const add = async (key: string, items: Found[]) => {
    setBusy(key);
    setErr(null);
    try {
      const local: Asset[] = [];
      for (const f of items) local.push(await ensureLocal(c.lib, f));
      await onAdd(local);
    } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  const listen = async (f: Found) => {
    setErr(null);
    try { await c.listen((await ensureLocal(c.lib, f)).id); } catch (e) { setErr(e); }
  };
  /** Own files, picked with the button or dropped anywhere on this panel. */
  const own = async (list: File[]) => {
    const a = await c.files(single ? list.slice(0, 1) : list, fileKind, { name: `“${title}”`, has: inScene, only: state ? MUSIC_KINDS : undefined });
    if (a.length) await onAdd(a);
  };
  const row = (f: Found, nested = false) => {
    const a = f.asset;
    return (
      <div key={a.id} class={`hit ${nested ? "sub" : ""}`}>
        <button class="play" aria-label={`${f.local && c.playing === f.local.id ? "Stop" : "Listen to"} ${a.title}`} onClick={() => void listen(f)}>{f.local && c.playing === f.local.id ? "■" : "▶"}</button>
        <span class="nm" title={a.description || a.title}><b>{a.title}</b><small>{meta(a, f)}</small></span>
        <button class="btn" disabled={!!busy} aria-label={`Add ${a.title}`} onClick={() => void add(a.id, [f])}>{busy === a.id ? "Adding…" : "Add"}</button>
      </div>
    );
  };
  return (
    <DropZone armed={c.dragging} class={`dt ${nested ? "nested" : ""}`} onFiles={(f) => void own(f)}>
      <span class="hd5" style={{ color: "var(--lc)" }}>{eyebrow}</span>
      {!nested && <h4>{title}</h4>}
      {before}
      <Problem err={err} onDismiss={() => setErr(null)} />
      <span class="hd5">Your library</span>
      <input type="search" placeholder={`Search ${kinds.includes("music") ? "your music" : "your sounds"}`} aria-label="Search your library" value={q} onInput={(e) => { setQ((e.target as HTMLInputElement).value); setAll(false); }} />
      {(sets.length > 0 || there > 0) && (
        <span class="muted small">
          {[sets.length ? (q ? `${sets.length} found` : "Closest to the scene first") : "", there ? `${there} already in this scene` : ""].filter(Boolean).join(" · ")}
        </span>
      )}
      <div class={`hits2 ${all ? "all" : ""}`}>
        {shown.map((set) => {
          const n = set.items.length;
          if (n === 1) return row(set.items[0]);
          // Variants of one sound: added together they alternate; one can be picked after opening the set.
          const first = set.items[0], isOpen = open === set.key;
          return (
            <div key={set.key} class="vset">
              <div class="hit">
                <button class="play" aria-label={`Listen to ${first.asset.title}`} onClick={() => void listen(first)}>{first.local && c.playing === first.local.id ? "■" : "▶"}</button>
                <span class="nm" title={first.asset.description || set.title}>
                  <b>{set.title}</b>
                  <small><button class="lnk" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : set.key)}>{n} takes {isOpen ? "▴" : "▾"}</button> · {meta(first.asset, first).replace(/^[^·]*\d:\d\d · /, "")}</small>
                </span>
                <button class="btn" disabled={!!busy} aria-label={`Add all ${n} takes of ${set.title}`} onClick={() => void add(set.key, set.items)}>{busy === set.key ? "Adding…" : `Add all ${n}`}</button>
              </div>
              {isOpen && set.items.map((f) => row(f, true))}
            </div>
          );
        })}
        {!sets.length && <p class="muted">{q ? "Nothing matches. Try fewer words, or make something new below."
          : there ? "Everything of this kind in your library is in the scene already. Make something new below."
          : "Nothing of this kind in your library yet. Add your own files or make something new below."}</p>}
      </div>
      {sets.length > SHOWN && (
        <button class="lnk start" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${sets.length}${sets.length > 60 ? " (first 60; search to narrow)" : ""}`}</button>
      )}
      <div class="newsrc">
        <span class="hd5">Or bring in something new</span>
        <div class="inl">
          <FilePick label={single ? "+ Own file" : "+ Own files"} multiple={!single} onFiles={(f) => void own(f)} />
          <span class="muted dropsay">{single ? "or drop one here." : "or drop them here."}</span>
          {multiNote && <span class="muted">{multiNote}</span>}
        </div>
        {c.srv
          ? <GenerateButton lib={c.lib} srv={c.srv} kind={genKind} state={state} hint={state ? [c.sc.name, c.sc.summary].filter(Boolean).join(": ") : title}
              scene={state ? { name: c.sc.name, summary: c.sc.summary } : undefined}
              mood={c.sc.default_mood} label={state && c.srv.planner ? "✦ Find or generate with AI" : "✦ Describe what you need"} onDone={onGenerated} />
          : <p class="muted">With the library server running, ✦ finds sounds in the shared library or generates new ones.</p>}
      </div>
    </DropZone>
  );
}
