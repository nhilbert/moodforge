// The whole library on one page: what this browser holds and what the server library holds, merged
// by content (sha256). Filters by kind, mood, state, where and use; ▶ to listen; music labels (mood,
// voices) changed in place; any track added to a scene from here (server-only files are downloaded
// first). Edits to scenes go through the stored setup (mutateStored), like the Scenes page.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  DEFAULT_MOODS, GAME_STATES, MUSIC_MOODS, newId,
  type Asset, type AssetKind, type GameState, type Scene, type Vocals,
} from "@moodforge/domain";
import type { Library } from "../store/library";
import type { Setup } from "../store/db";
import { assetsOfKind, download, fileUrl, labelServerCopy, type Health } from "../store/server";
import { mutateStored } from "./ScenesScreen";
import { Problem } from "./Problem";
import { EditableTitle } from "./EditableTitle";

type Group = "all" | "music" | "ambience" | "fx";
const GROUPS: Record<Exclude<Group, "all">, AssetKind[]> = {
  music: ["music", "stinger"], ambience: ["ambience_bed", "ambience_spot"], fx: ["fx"],
};
const GROUP_LABEL: Record<Group, string> = { all: "Everything", music: "Music", ambience: "Ambience", fx: "Sounds" };
const KIND_LABEL: Record<AssetKind, string> = { music: "music", stinger: "stinger", ambience_bed: "ambience background", ambience_spot: "ambience spot", fx: "sound" };
const VOCALS: [Vocals, string][] = [["none", "Instrumental"], ["wordless", "Wordless choir"], ["lyrics", "Lyrics"]];
const PAGE = 60;

type Sort = "new" | "old" | "az" | "za" | "long" | "short" | "used";
const SORTS: [Sort, string][] = [
  ["new", "newest first"], ["old", "oldest first"], ["az", "name A–Z"], ["za", "name Z–A"],
  ["long", "longest first"], ["short", "shortest first"], ["used", "most used in scenes"],
];

interface Entry {
  key: string;
  /** This browser's copy, if any. */
  local?: Asset;
  /** The server library's copy, if any. */
  server?: Asset;
  /** The copy to show (local first: it carries this browser's edits). */
  a: Asset;
}

const mmss = (ms?: number) => { if (!ms) return ""; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const isMusicGroup = (g: Group) => g === "music" || g === "all";
const groupOf = (k: AssetKind): Exclude<Group, "all"> => (k === "music" || k === "stinger" ? "music" : k === "fx" ? "fx" : "ambience");

/** Which game state a music track was made for: its role, kind or state tag. */
function stateOf(a: Asset): GameState | undefined {
  if (a.role === "opener" || a.role === "bed") return "fight";
  if (a.kind === "stinger") return "success";
  const t = a.tags?.find((x) => x.startsWith("state:"))?.slice(6);
  return GAME_STATES.includes(t as GameState) ? (t as GameState) : undefined;
}

/** Scene names per local asset id: music slots, ambience parts and sounds. */
function usage(scenes: Scene[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  const add = (id: string | null | undefined, name: string) => { if (!id) return; const l = m.get(id) ?? []; if (!l.includes(name)) l.push(name); m.set(id, l); };
  for (const sc of scenes) {
    for (const sl of sc.slots) { sl.pins.forEach((id) => add(id, sc.name)); add(sl.opener, sc.name); }
    for (const b of sc.soundscapes) for (const e of b.elements) e.assets.forEach((id) => add(id, sc.name));
    for (const p of sc.pads) add(p.asset_id, sc.name);
  }
  return m;
}

export function LibraryScreen({ lib, setup, save, srv }: {
  lib: Library; setup: Setup; save: (s: Setup) => Promise<void>; srv: Health | null;
}) {
  const [, force] = useState(0);
  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);
  const [server, setServer] = useState<Asset[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<Group>("music");
  const [mood, setMood] = useState("");
  const [state, setState] = useState("");
  const [where, setWhere] = useState<"" | "browser" | "server">("");
  const [use, setUse] = useState<"" | "used" | "unused">("");
  const [limit, setLimit] = useState(PAGE);
  const [sort, setSort] = useState<Sort>("new");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [open, setOpen] = useState<{ key: string; what: "add" | "labels" } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);

  // The server library, once per visit (all kinds; the filters work on the merged list).
  useEffect(() => {
    if (!srv) { setServer([]); setOffline(true); return; }
    let live = true;
    Promise.all((["music", "stinger", "ambience_bed", "ambience_spot", "fx"] as AssetKind[]).map(assetsOfKind))
      .then((l) => { if (live) { setServer(l.flat()); setOffline(false); } }, () => { if (live) { setServer([]); setOffline(true); } });
    return () => { live = false; };
  }, [!!srv]);

  const entries = useMemo(() => {
    const out = new Map<string, Entry>();
    for (const a of lib.all()) if (a.status === "active") out.set(a.sha256 ?? `l:${a.id}`, { key: a.sha256 ?? `l:${a.id}`, local: a, a });
    for (const a of server ?? []) {
      const k = a.sha256 ?? `s:${a.id}`;
      const e = out.get(k);
      if (e) e.server = a; else out.set(k, { key: k, server: a, a });
    }
    return [...out.values()];
  }, [lib.size, lib.all(), server]);
  const used = useMemo(() => usage(setup.scenes), [setup]);

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = entries.filter(({ a, local, server: s }) => {
    if (group !== "all" && !GROUPS[group].includes(a.kind)) return false;
    if (mood === "none" ? a.moods?.length : mood && !a.moods?.includes(mood)) return false;
    if (state && stateOf(a) !== state) return false;
    if (where === "browser" && !local) return false;
    if (where === "server" && local) return false;
    const u = local ? used.has(local.id) : false;
    if (use === "used" && !u) return false;
    if (use === "unused" && u) return false;
    const text = [a.title, a.description ?? "", ...(a.moods ?? []), ...(a.tags ?? []), a.category ?? ""].join(" ").toLowerCase();
    return words.every((w) => text.includes(w)) && (!!local || !!s);
  });
  const nUsed = (e: Entry) => (e.local ? used.get(e.local.id)?.length ?? 0 : 0);
  const byName = (x: Entry, y: Entry) => x.a.title.localeCompare(y.a.title, undefined, { numeric: true, sensitivity: "base" });
  const byNew = (x: Entry, y: Entry) => y.a.created_at.localeCompare(x.a.created_at);
  list.sort(
    sort === "old" ? (x, y) => -byNew(x, y)
    : sort === "az" ? byName
    : sort === "za" ? (x, y) => -byName(x, y)
    : sort === "long" ? (x, y) => (y.a.duration_ms ?? 0) - (x.a.duration_ms ?? 0) || byName(x, y)
    : sort === "short" ? (x, y) => (x.a.duration_ms ?? Infinity) - (y.a.duration_ms ?? Infinity) || byName(x, y)
    : sort === "used" ? (x, y) => nUsed(y) - nUsed(x) || byName(x, y)
    : byNew,
  );

  const active = [q.trim(), mood, isMusicGroup(group) ? state : "", where, use].filter(Boolean).length;
  const counts = { all: entries.length, browser: entries.filter((e) => e.local).length, serverOnly: entries.filter((e) => !e.local).length };
  const isMusic = group === "music" || group === "all";

  const listen = async (e: Entry) => {
    audio.current?.pause();
    if (playing === e.key) { setPlaying(null); return; }
    try {
      const src = e.local ? URL.createObjectURL((await lib.blob(e.local.id))!) : await fileUrl(e.server!.id);
      const el = new Audio(src);
      el.onended = () => setPlaying(null);
      audio.current = el;
      setPlaying(e.key);
      await el.play();
    } catch (x) { setPlaying(null); setErr(x); }
  };

  /** This browser's copy, downloaded from the server when there is none yet. */
  const localCopy = async (e: Entry) => e.local ?? download(lib, e.server!);

  const label = async (e: Entry, patch: Partial<Pick<Asset, "vocals" | "moods" | "title">>) => {
    try {
      if (e.local) await lib.update({ ...e.local, ...patch });
      if (e.server?.sha256 || e.local?.sha256) {
        const sha = (e.server?.sha256 ?? e.local?.sha256)!;
        const got = await labelServerCopy(sha, patch);
        if (got) setServer((l) => l?.map((x) => (x.id === got.id ? got : x)) ?? l);
      }
    } catch (x) { setErr(x); }
  };

  const reset = () => setLimit(PAGE);
  return (
    <div class="page library">
      <div class="phead2">
        <h1>Library</h1>
        <span class="muted">
          {counts.all} files · {counts.browser} in this browser{server ? ` · ${counts.serverOnly} only in the server library` : ""}
        </span>
      </div>
      {offline && <p class="hint">The library server cannot be reached: only this browser's files show.</p>}
      {!offline && server === null && <p class="hint">Loading the server library…</p>}
      <Problem err={err} onDismiss={() => setErr(null)} />

      <div class="lib-layout">
        <aside class={`lib-side ${filtersOpen ? "open" : ""}`} aria-label="Filters">
          <button class="ftoggle btn" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
            Filters{active ? ` · ${active} on` : ""} {filtersOpen ? "▴" : "▾"}
          </button>
          <div class="fbody">
            <input type="search" placeholder="Search names, prompts, tags" aria-label="Search the library" value={q} onInput={(e) => { setQ((e.target as HTMLInputElement).value); reset(); }} />
            <div class="fgroup" role="group" aria-label="Kind">
              <span class="hd5">Kind</span>
              {(["music", "ambience", "fx", "all"] as Group[]).map((g) => (
                <button key={g} class={`kind ${group === g ? "on" : ""}`} aria-pressed={group === g} onClick={() => { setGroup(g); reset(); }}>
                  <span>{GROUP_LABEL[g]}</span><small>{g === "all" ? entries.length : entries.filter((e) => GROUPS[g].includes(e.a.kind)).length}</small>
                </button>
              ))}
            </div>
            {isMusic && (
              <>
                <label><span class="hd5">Mood</span>
                  <select value={mood} onChange={(e) => { setMood((e.target as HTMLSelectElement).value); reset(); }}>
                    <option value="">any</option>
                    <option value="none">no mood yet</option>
                    {MUSIC_MOODS.map((m) => <option key={m}>{m}</option>)}
                  </select>
                </label>
                <label><span class="hd5">Made for</span>
                  <select value={state} onChange={(e) => { setState((e.target as HTMLSelectElement).value); reset(); }}>
                    <option value="">any state</option>
                    {GAME_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
              </>
            )}
            <label><span class="hd5">Where</span>
              <select value={where} onChange={(e) => { setWhere((e.target as HTMLSelectElement).value as typeof where); reset(); }}>
                <option value="">anywhere</option>
                <option value="browser">in this browser</option>
                <option value="server">only in the server library</option>
              </select>
            </label>
            <label><span class="hd5">In scenes</span>
              <select value={use} onChange={(e) => { setUse((e.target as HTMLSelectElement).value as typeof use); reset(); }}>
                <option value="">used or not</option>
                <option value="used">used in a scene</option>
                <option value="unused">in no scene</option>
              </select>
            </label>
            {active > 0 && <button class="lnk start" onClick={() => { setQ(""); setMood(""); setState(""); setWhere(""); setUse(""); reset(); }}>Clear filters</button>}
          </div>
        </aside>

        <section class="lib-col">
          <div class="lib-top">
            <p class="muted small">{list.length === entries.length ? `${list.length} files` : `${list.length} of ${entries.length} files`}</p>
            <label class="sortby"><span>Sort</span>
              <select value={sort} onChange={(e) => { setSort((e.target as HTMLSelectElement).value as Sort); reset(); }}>
                {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </div>
      <div class="lib-list">
        {list.slice(0, limit).map((e) => {
          const a = e.a;
          const scenes = e.local ? used.get(e.local.id) ?? [] : [];
          const st = stateOf(a);
          const isOpen = open?.key === e.key ? open.what : null;
          return (
            <div key={e.key} class={`lib-row ${isOpen ? "open" : ""}`}>
              <div class="lib-main">
                <button class="play" aria-label={`${playing === e.key ? "Stop" : "Listen to"} ${a.title}`} onClick={() => void listen(e)}>{playing === e.key ? "■" : "▶"}</button>
                <div class="nm" title={a.description || a.title}>
                  <EditableTitle value={a.title} onSave={(title) => label(e, { title })} label="Rename" />
                  <small>
                    {[KIND_LABEL[a.kind], a.role === "opener" ? "fight opener" : st ? `for ${st}` : "", mmss(a.duration_ms),
                      groupOf(a.kind) === "music" ? VOCALS.find(([v]) => v === (a.vocals ?? "none"))![1] : a.category ?? "",
                      a.source === "generated" ? "generated" : a.source === "test_tone" ? "test tone" : "own file"].filter(Boolean).join(" · ")}
                  </small>
                  <span class="tagrow">
                    {(a.moods ?? []).map((m) => <span key={m} class="tagc" style={{ "--mc": DEFAULT_MOODS[m] ?? "var(--b-dim)" }}>{m}</span>)}
                    {groupOf(a.kind) === "music" && !a.moods?.length && <span class="tagc v">no mood</span>}
                    <span class={`where ${e.local ? "" : "srv"}`}>{e.local && e.server ? "browser + server" : e.local ? "this browser" : "server library"}</span>
                    {scenes.length > 0 && <span class="muted">in {scenes.slice(0, 3).join(", ")}{scenes.length > 3 ? ` +${scenes.length - 3}` : ""}</span>}
                  </span>
                </div>
                <div class="acts">
                  {groupOf(a.kind) === "music" && (
                    <button class={`lnk ${isOpen === "labels" ? "on" : ""}`} onClick={() => setOpen(isOpen === "labels" ? null : { key: e.key, what: "labels" })}>Labels</button>
                  )}
                  <button class={`btn ${isOpen === "add" ? "on" : ""}`} onClick={() => setOpen(isOpen === "add" ? null : { key: e.key, what: "add" })}>Add to scene</button>
                </div>
              </div>
              {isOpen === "labels" && (
                <div class="lib-edit">
                  <span class="hd5">Mood</span>
                  <div class="moods">
                    {MUSIC_MOODS.map((m) => {
                      const on = a.moods?.includes(m) ?? false;
                      return <button key={m} class={on ? "on" : ""} style={{ "--mc": DEFAULT_MOODS[m] }} aria-pressed={on}
                        onClick={() => void label(e, { moods: on ? (a.moods ?? []).filter((x) => x !== m) : [...(a.moods ?? []), m] })}>{m}</button>;
                    })}
                  </div>
                  <span class="hd5">Voices in this track</span>
                  <div class="mode seg3">
                    {VOCALS.map(([v, l]) => <button key={v} class={(a.vocals ?? "none") === v ? "on" : ""} aria-pressed={(a.vocals ?? "none") === v} onClick={() => void label(e, { vocals: v })}>{l}</button>)}
                  </div>
                  <p class="muted small">Labels tell the library what is in the file. They don't change the sound.</p>
                </div>
              )}
              {isOpen === "add" && (
                <AddToScene e={e} setup={setup} defaultState={st} onAdd={async (sceneId, target) => {
                  const local = await localCopy(e);
                  await mutateStored(setup, save, (s) => addTo(s.scenes.find((x) => x.id === sceneId), local, target));
                  setOpen(null);
                }} onError={setErr} />
              )}
            </div>
          );
        })}
        {!list.length && <p class="muted">{entries.length ? "Nothing matches these filters." : "The library is empty. Generate or import sounds on the Scenes page."}</p>}
      </div>
          {list.length > limit && <button class="btn" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, list.length - limit)} more</button>}
        </section>
      </div>
    </div>
  );
}

/** Where in a scene a file goes: a music state, an ambience background, or the sound list. */
type Target = { state: GameState } | { bed: string } | { pads: true };

function addTo(sc: Scene | undefined, a: Asset, t: Target) {
  if (!sc) return;
  if ("state" in t) {
    let slot = sc.slots.find((x) => x.state === t.state);
    if (!slot) { slot = { state: t.state, pins: [], mode: "shuffle" }; sc.slots.push(slot); }
    if (!slot.pins.includes(a.id)) slot.pins.push(a.id);
  } else if ("bed" in t) {
    const bed = sc.soundscapes.find((b) => b.id === t.bed) ?? sc.soundscapes[0];
    if (!bed || bed.elements.some((e) => e.assets.includes(a.id))) return;
    const occasional = a.kind === "ambience_spot";
    bed.elements.push({
      id: newId(), label: a.title, type: occasional ? "occasional" : "continuous", assets: [a.id], default_on: true,
      level: occasional ? 0.7 : 0.6, pan_range: 0.7, interval_s: occasional ? [8, 25] : undefined,
    });
  } else {
    if (sc.pads.some((p) => p.asset_id === a.id)) return;
    const pads = [...sc.pads].sort((x, y) => x.key - y.key);
    const free = pads.findIndex((p, i) => i < 8 && !p.asset_id);
    const pad = { key: 0, label: a.title, asset_id: a.id };
    if (free >= 0) pads[free] = pad; else pads.push(pad);
    while (pads.length < 8) pads.push({ key: 0, label: "", asset_id: null });
    sc.pads = pads.map((p, i) => ({ ...p, key: i + 1 }));
  }
}

function AddToScene({ e, setup, defaultState, onAdd, onError }: {
  e: Entry; setup: Setup; defaultState?: GameState;
  onAdd: (sceneId: string, t: Target) => Promise<void>; onError: (x: unknown) => void;
}) {
  const g = groupOf(e.a.kind);
  const [sceneId, setSceneId] = useState(setup.scenes[0]?.id ?? "");
  const [state, setState] = useState<GameState>(defaultState ?? "normal");
  const sc = setup.scenes.find((s) => s.id === sceneId);
  const [bed, setBed] = useState("");
  const [busy, setBusy] = useState(false);
  if (!setup.scenes.length) return <div class="lib-edit"><p class="muted">No scenes yet. Make one on the Scenes page first.</p></div>;
  const target: Target = g === "music" ? { state } : g === "ambience" ? { bed: bed || sc?.soundscapes[0]?.id || "" } : { pads: true };
  return (
    <div class="lib-edit lib-add">
      <label><span>Scene</span>
        <select value={sceneId} onChange={(x) => { setSceneId((x.target as HTMLSelectElement).value); setBed(""); }}>
          {setup.scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      {g === "music" && (
        <label><span>As music for</span>
          <select value={state} onChange={(x) => setState((x.target as HTMLSelectElement).value as GameState)}>
            {GAME_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      )}
      {g === "ambience" && (sc?.soundscapes.length ?? 0) > 1 && (
        <label><span>Background</span>
          <select value={bed || sc?.soundscapes[0]?.id} onChange={(x) => setBed((x.target as HTMLSelectElement).value)}>
            {sc!.soundscapes.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {g === "fx" && <span class="muted small">Goes onto the first free key, else to the end of the sound list.</span>}
      <button class="btn pri" disabled={busy || !sc} onClick={async () => {
        setBusy(true);
        try { await onAdd(sceneId, target); } catch (x) { onError(x); } finally { setBusy(false); }
      }}>{busy ? (e.local ? "Adding…" : "Downloading…") : e.local ? "Add" : "Download and add"}</button>
    </div>
  );
}
