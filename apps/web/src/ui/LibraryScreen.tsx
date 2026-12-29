// The whole library on one page: what this browser holds and what the server library holds, merged
// by content (sha256). Filters by kind, mood, state, where and use; ▶ to listen; music labels (mood,
// voices) changed in place; any track added to a scene from here (server-only files are downloaded
// first). Edits to scenes go through the stored setup (store/setupStore.ts), like the Scenes page.
// Upload: files chosen with the button or dropped anywhere on the page, each checked against the
// library first so the same piece is not stored twice (store/ownFiles.ts).

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  DEFAULT_MOODS, GAME_STATES, guessCategory, MUSIC_MOODS, newId, soundCategory, SOUND_CATEGORIES,
  type Asset, type AssetKind, type GameState, type Scene, type Vocals,
} from "@moodforge/domain";
import type { Library } from "../store/library";
import { planId, type Setup } from "../store/db";
import { assetsOfKind, deletedAssets, download, fileUrl, labelServerCopy, serverState, shareWithServer, type Health } from "../store/server";
import { ask } from "./Confirm";
import { MonitorX, Trash2, Undo2, CloudUpload, Upload } from "lucide-preact";
import { ACCEPT } from "../store/library";
import { setupStore } from "../store/setupStore";
import { codeOf } from "../store/errors";
import { playBlob } from "./playBlob";
import { bringInAsking, broughtNotes, DropZone, useFileDrag } from "./FileDrop";
import { Problem } from "./Problem";
import { EditableTitle } from "./EditableTitle";
import { planMusic, PLAN_NOT_UPDATED } from "../store/planMusic";

type Group = "all" | "music" | "ambience" | "fx";
const GROUPS: Record<Exclude<Group, "all">, AssetKind[]> = {
  music: ["music", "stinger"], ambience: ["ambience_bed", "ambience_spot"], fx: ["fx"],
};
const GROUP_LABEL: Record<Group, string> = { all: "Everything", music: "Music", ambience: "Ambience", fx: "Sounds" };
const KIND_LABEL: Record<AssetKind, string> = { music: "music", stinger: "stinger", ambience_bed: "ambience background", ambience_spot: "ambience spot", fx: "sound" };
/** What a file can be filed as, in the words of the upload choice. */
const KIND_CHOICES: [AssetKind, string][] = [
  ["music", "Music"], ["stinger", "Stinger (short music cue)"], ["ambience_bed", "Ambience background (loops)"],
  ["ambience_spot", "Ambience spot (single sounds now and then)"], ["fx", "Sound (for a key)"],
];
/** The sound categories in groups, so the long list can be scanned (by id prefix). */
const CATEGORY_GROUPS: [string, (id: string) => boolean][] = [
  ["Places (ambience)", (id) => id.startsWith("amb-")],
  ["Weather, fire, water", (id) => /^(weather|fire|water|explosion)/.test(id)],
  ["Animals", (id) => id.startsWith("animal-")],
  ["Doors, mechanisms, objects", (id) => /^(door|mech|lock|chain|coins|glass|paper|wood|debris|bell|horn|drum|vehicle|footsteps)/.test(id)],
  ["Combat", (id) => /^(weapon|armor)/.test(id)],
  ["Magic and creatures", (id) => /^(magic|ghost|monster)/.test(id)],
  ["People", (id) => /^(crowd|voice)/.test(id)],
];
const CATEGORY_LIST = (() => {
  const left = new Set(SOUND_CATEGORIES.map((c) => c.id));
  const out = CATEGORY_GROUPS.map(([name, f]) => {
    const cats = SOUND_CATEGORIES.filter((c) => left.has(c.id) && f(c.id));
    cats.forEach((c) => left.delete(c.id));
    return [name, cats] as const;
  });
  return [...out, ["Other", SOUND_CATEGORIES.filter((c) => left.has(c.id))] as const].filter(([, l]) => l.length);
})();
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

export function LibraryScreen({ lib, setup, srv }: {
  lib: Library; setup: Setup; srv: Health | null;
}) {
  const [, force] = useState(0);
  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);
  const [server, setServer] = useState<Asset[] | null>(null);
  /** Why the server library does not show. */
  const [offline, setOffline] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<Group>("music");
  const [mood, setMood] = useState("");
  const [state, setState] = useState("");
  const [where, setWhere] = useState<"" | "browser" | "server" | "deleted">("");
  const [deleted, setDeleted] = useState<Asset[] | null>(null);
  const [use, setUse] = useState<"" | "used" | "unused">("");
  const [limit, setLimit] = useState(PAGE);
  const [sort, setSort] = useState<Sort>("new");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [open, setOpen] = useState<{ key: string; what: "add" | "labels" } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  /** Rows filed under another kind in this view: they stay in place (with a note) until the filters change. */
  const [kept, setKept] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);

  // The server library, once per visit (all kinds; the filters work on the merged list).
  useEffect(() => {
    if (!srv) { setServer([]); setOffline(serverState() === "auth" ? "The server refuses this browser's token (Settings)" : serverState() === "signin" ? "Your sign-in to the server has expired: reload the page" : "The library server cannot be reached"); return; }
    let live = true;
    Promise.all((["music", "stinger", "ambience_bed", "ambience_spot", "fx"] as AssetKind[]).map(assetsOfKind))
      .then((l) => { if (live) { setServer(l.flat()); setOffline(null); } }, (e: Error) => { if (live) { setServer([]); setOffline(codeOf(e) === "offline" ? "The library server cannot be reached" : `The server library could not be read (${e.message.replace(/\.$/, "")})`); } });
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

  // Deleted files of the server library, loaded when that view is chosen.
  useEffect(() => {
    if (where !== "deleted" || !srv) return;
    let live = true;
    setDeleted(null);
    deletedAssets().then((l) => { if (live) setDeleted(l); }, (x) => { if (live) { setDeleted([]); setErr(x); } });
    return () => { live = false; };
  }, [where, !!srv]);
  const source: Entry[] = where === "deleted" ? (deleted ?? []).map((a) => ({ key: `d:${a.id}`, server: a, a })) : entries;

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = source.filter((e) => {
    const { a, local, server: s } = e;
    if (group !== "all" && !GROUPS[group].includes(a.kind) && !kept.has(e.key)) return false;
    if (mood === "none" ? a.moods?.length : mood && !a.moods?.includes(mood)) return false;
    if (state && stateOf(a) !== state) return false;
    if (where === "browser" && !local) return false;
    if (where === "server" && local) return false;
    const u = local ? used.has(local.id) : false;
    if (where === "deleted") return [a.title, a.description ?? ""].join(" ").toLowerCase().includes(words.join(" "));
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
  // Own and generated files the server has no copy of; the demo's test tones stay out of the library.
  const browserOnly = entries.filter((e) => e.local && !e.server && e.local.source !== "test_tone");
  const counts = { all: entries.length, browser: entries.filter((e) => e.local).length, serverOnly: entries.filter((e) => !e.local).length };
  const isMusic = group === "music" || group === "all";

  const listen = async (e: Entry) => {
    audio.current?.pause();
    if (playing === e.key) { setPlaying(null); return; }
    try {
      const b = e.local && (await lib.blob(e.local.id));
      if (e.local && !b) throw new Error(lib.why(e.local.id)?.text ?? `“${e.a.title}” is missing from this browser's storage.`);
      const el = b ? playBlob(b) : new Audio(await fileUrl(e.server!.id));
      el.addEventListener("ended", () => setPlaying(null));
      audio.current = el;
      setPlaying(e.key);
      await el.play();
    } catch (x) { setPlaying(null); setErr(x); }
  };

  /** This browser's copy, downloaded from the server when there is none yet. */
  const localCopy = async (e: Entry) => e.local ?? download(lib, e.server!);

  /**
   * Deletes a file: out of every scene that uses it, out of this browser, and marked deleted in the
   * server library (hidden from the library and from matches; the audio stays in storage).
   */
  const remove = async (e: Entry) => {
    const scenes = e.local ? used.get(e.local.id) ?? [] : [];
    const onKey = !!e.local && setup.scenes.some((sc) => sc.pads.some((p) => p.asset_id === e.local!.id));
    if (!(await ask({
      title: `Delete “${e.a.title}”?`,
      body: [
        scenes.length ? `It is taken out of ${scenes.length === 1 ? "the scene" : `${scenes.length} scenes`}: ${scenes.join(", ")}.${onKey ? " Sound keys it was on stay empty." : ""}` : "No scene uses it.",
        e.local && e.server ? "It is removed from this browser and hidden in the server library and its matches. You can restore it under Where → deleted."
          : e.server ? "It is hidden in the server library and its matches. You can restore it under Where → deleted."
          : "It is removed from this browser. There is no copy in the server library, so this cannot be undone.",
      ],
      ok: "Delete", danger: true,
    }))) return;
    try {
      if (e.local) {
        await takeOut(e.local, scenes.length > 0);
        await lib.remove(e.local.id);
      }
      const sha = e.server?.sha256 ?? e.local?.sha256;
      if (sha && srv) {
        const got = await labelServerCopy(sha, { status: "archived" });
        if (got) setServer((l) => l?.filter((x) => x.id !== got.id) ?? l);
      }
    } catch (x) { setErr(x); }
  };
  /** Takes a file out of every scene; in an adventure the plan forgets the track too, or the next build of the scenes brings it back. */
  const takeOut = async (local: Asset, inScenes: boolean) => {
    const id = local.id;
    for (const sc of setup.scenes) for (const sl of sc.slots) {
      if (sl.pins.includes(id) || sl.opener === id) void planMusic(lib, planId(setup), sc.id, sl.state, { remove: [local] }).catch((x: Error) => setErr(new Error(`${PLAN_NOT_UPDATED} (${x.message})`)));
    }
    if (inScenes) await setupStore.update((s) => { for (const sc of s.scenes) unuse(sc, id); });
  };
  /** Frees the room a file takes here; the server library keeps it. */
  const removeHere = async (e: Entry) => { try { await lib.removeHere(e.local!.id); } catch (x) { setErr(x); } };
  const restore = async (e: Entry) => {
    try {
      const got = e.a.sha256 ? await labelServerCopy(e.a.sha256, { status: "active" }) : null;
      if (got) { setDeleted((l) => l?.filter((x) => x.id !== got.id) ?? l); setServer((l) => (l ? [...l, got] : l)); }
    } catch (x) { setErr(x); }
  };

  // Upload: files into this browser, then a copy into the server library. What the library has
  // already (found by content, or by name and length after asking) is not added again.
  const dragging = useFileDrag();
  const [upOpen, setUpOpen] = useState(false);
  const [upKind, setUpKind] = useState<AssetKind>("music");
  const [upMood, setUpMood] = useState("");
  const [upState, setUpState] = useState("");
  const [upBusy, setUpBusy] = useState<string | null>(null);
  const [upNote, setUpNote] = useState("");
  const [sharing, setSharing] = useState<string | null>(null);
  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUpNote(""); setErr(null);
    try {
      setUpBusy(`Checking ${files.length} file${files.length === 1 ? "" : "s"}…`);
      const extra: Partial<Asset> = upKind === "music"
        ? { ...(upMood ? { moods: [upMood] } : {}), ...(upState ? { tags: [`state:${upState}`] } : {}) }
        : {};
      const r = await bringInAsking(lib, files, upKind, { extra, server: !!srv, progress: setUpBusy });
      const added = r.added;
      const said = broughtNotes(r);
      let shared = 0;
      if (srv) {
        for (const [i, a] of added.entries()) {
          setUpBusy(`Uploading ${i + 1} of ${added.length}…`);
          try {
            const got = await shareWithServer(lib, a);
            setServer((l) => (l ? [...l.filter((x) => x.id !== got.id), got] : l));
            shared++;
          } catch { /* stays in this browser; it can be uploaded later */ }
        }
      }
      // Show what came in (new files and the copies that were there), not what the filters happened to be on.
      if (r.assets.length) { setGroup(r.assets.every((a) => groupOf(a.kind) === groupOf(upKind)) ? groupOf(upKind) : "all"); setWhere(""); reset(); }
      setUpNote([
        added.length ? `Added ${added.length} file${added.length === 1 ? "" : "s"}${srv ? (shared === added.length ? " to this browser and the server library." : `; ${shared} reached the server library, the others stay in this browser for now.`) : " to this browser."}` : "",
        said.known, said.bad,
      ].filter(Boolean).join(" "));
    } catch (x) { setErr(x); } finally { setUpBusy(null); }
  };
  /** Uploads files that only this browser has (own files from before) to the server library. */
  const share = async (list: Entry[]) => {
    let done = 0;
    try {
      for (const e of list) {
        if (!e.local) continue;
        setSharing(`uploading ${done + 1} of ${list.length}…`);
        const got = await shareWithServer(lib, e.local);
        setServer((l) => (l ? [...l.filter((x) => x.id !== got.id), got] : l));
        done++;
      }
    } catch (x) { setErr(x); } finally { setSharing(null); }
  };

  const label = async (e: Entry, patch: Partial<Pick<Asset, "vocals" | "moods" | "title" | "kind" | "category" | "loop">>) => {
    try {
      if (e.local) await lib.update({ ...e.local, ...patch });
      if (e.server?.sha256 || e.local?.sha256) {
        const sha = (e.server?.sha256 ?? e.local?.sha256)!;
        const got = await labelServerCopy(sha, patch);
        if (got) setServer((l) => l?.map((x) => (x.id === got.id ? got : x)) ?? l);
      }
    } catch (x) { setErr(x); }
  };

  /**
   * Files a track under another kind (music as a sound, a sound as ambience ...). Scenes use a file
   * by its kind (music slots, backgrounds, keys), so where it is used it is taken out first, after asking.
   * A sound or ambience needs a category for matching: the one it had, else a guess from its name.
   */
  const refile = async (e: Entry, kind: AssetKind) => {
    const a = e.a;
    if (kind === a.kind) return;
    const scenes = e.local ? used.get(e.local.id) ?? [] : [];
    const moves = groupOf(kind) !== groupOf(a.kind);
    if (moves && scenes.length && !(await ask({
      title: `File “${a.title}” as ${KIND_LABEL[kind]}?`,
      body: [`It is taken out of ${scenes.length === 1 ? "the scene" : `${scenes.length} scenes`} that use${scenes.length === 1 ? "s" : ""} it as ${GROUP_LABEL[groupOf(a.kind)].toLowerCase()}: ${scenes.join(", ")}. Add it again where it fits now.`],
      ok: "File it",
    }))) return;
    const music = kind === "music" || kind === "stinger";
    const patch: Partial<Asset> = { kind };
    if (!music && !a.category) patch.category = guessCategory(a.description ?? a.title, kind);
    if (music && !a.vocals) patch.vocals = "none";
    if (kind === "ambience_bed" && a.loop === undefined) patch.loop = true; // as an upload as background is taken
    try { if (moves && e.local && scenes.length) await takeOut(e.local, true); } catch (x) { setErr(x); return; }
    await label(e, patch);
    // The row stays where it is (a row must not vanish while it is being edited); its panel says where it went.
    if (group !== "all" && !GROUPS[group].includes(kind)) setKept((k) => new Set(k).add(e.key));
  };

  const reset = () => { setLimit(PAGE); setKept(new Set()); };
  const upAs = `${upKind === "music" ? "music" : `${/^[aeiou]/.test(KIND_LABEL[upKind]) ? "an" : "a"} ${KIND_LABEL[upKind]}`}${upKind === "music" && upMood ? `, mood ${upMood}` : ""}`;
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
      {upOpen && (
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
      )}
      {offline && <p class="hint">{offline}: only this browser's files show.</p>}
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
                {srv && <option value="deleted">deleted (can be restored)</option>}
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
            <p class="muted small">{where === "deleted" ? (deleted === null ? "Loading deleted files…" : `${list.length} deleted file${list.length === 1 ? "" : "s"}`) : list.length === entries.length ? `${list.length} files` : `${list.length} of ${entries.length} files`}</p>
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
                      groupOf(a.kind) === "music" ? VOCALS.find(([v]) => v === (a.vocals ?? "none"))![1] : soundCategory(a.category)?.label ?? a.category ?? "",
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
                  {where === "deleted" ? (
                    <button class="btn" onClick={() => void restore(e)}><Undo2 size={15} aria-hidden /> Restore</button>
                  ) : (<>
                  <button class={`lnk ${isOpen === "labels" ? "on" : ""}`} onClick={() => setOpen(isOpen === "labels" ? null : { key: e.key, what: "labels" })}>Labels</button>
                  <button class={`btn ${isOpen === "add" ? "on" : ""}`} onClick={() => setOpen(isOpen === "add" ? null : { key: e.key, what: "add" })}>Add to scene</button>
                  {srv && server && e.local && !e.server && e.local.source !== "test_tone" && (
                    <button class="ib del up" aria-label={`Upload ${a.title} to the server library`} title="Upload to the server library" disabled={!!sharing} onClick={() => void share([e])}><CloudUpload size={17} aria-hidden /></button>
                  )}
                  {srv && e.server && e.local?.sha256 && !e.local.remote && !scenes.length && (
                    <button class="ib del here" aria-label={`Remove ${a.title} from this browser only`} title="Remove from this browser only: the server library keeps it" onClick={() => void removeHere(e)}><MonitorX size={17} aria-hidden /></button>
                  )}
                  <button class="ib del" aria-label={`Delete ${a.title}`} title="Delete everywhere" onClick={() => void remove(e)}><Trash2 size={17} aria-hidden /></button>
                  </>)}
                </div>
              </div>
              {isOpen === "labels" && (
                <div class="lib-edit">
                  <label class="lib-kind"><span class="hd5">What is it?</span>
                    <select value={a.kind} onChange={(x) => void refile(e, (x.target as HTMLSelectElement).value as AssetKind)}>
                      {KIND_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                  {groupOf(a.kind) !== "music" && (
                    <label class="lib-kind"><span class="hd5">Category</span>
                      <select value={a.category ?? ""} onChange={(x) => { const c = (x.target as HTMLSelectElement).value; if (c) void label(e, { category: c }); }}>
                        {!a.category && <option value="">none yet</option>}
                        {CATEGORY_LIST.map(([name, cats]) => (
                          <optgroup key={name} label={name}>{cats.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>
                        ))}
                      </select>
                    </label>
                  )}
                  {a.kind === "ambience_bed" && (
                    <label class="chk"><input type="checkbox" checked={!!a.loop} onChange={(x) => void label(e, { loop: (x.target as HTMLInputElement).checked })} />
                      {" "}Loops seamlessly <span class="muted small">(only looping files are offered as a background)</span></label>
                  )}
                  {kept.has(e.key) && <p class="hint" role="status">Now filed as {KIND_LABEL[a.kind]}: from now on it shows under {GROUP_LABEL[groupOf(a.kind)]}. <button class="lnk" onClick={() => { setGroup(groupOf(a.kind)); reset(); }}>Go there</button></p>}
                  {groupOf(a.kind) === "music" && (<>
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
                  </>)}
                  <p class="muted small">Labels tell the library what is in the file and where it is offered. They don't change the sound.</p>
                </div>
              )}
              {isOpen === "add" && (
                <AddToScene e={e} setup={setup} defaultState={st} onAdd={async (sceneId, target) => {
                  const local = await localCopy(e);
                  await setupStore.update((s) => addTo(s.scenes.find((x) => x.id === sceneId), local, target));
                  if ("state" in target) void planMusic(lib, planId(setup), sceneId, target.state, { add: [local] }).catch((x) => setErr(new Error(`${PLAN_NOT_UPDATED} (${(x as Error).message})`)));
                  setOpen(null);
                }} onError={setErr} />
              )}
            </div>
          );
        })}
        {!list.length && <p class="muted">{entries.length ? "Nothing matches these filters." : "The library is empty. Add your own files here, build the test-tone demo in Settings, or plan an adventure on the Adventure tab."}</p>}
      </div>
          {list.length > limit && <button class="btn" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, list.length - limit)} more</button>}
        </section>
      </div>
    </div>
    </DropZone>
  );
}

/** Takes a file out of a scene: music slots, ambience parts (a part left without files goes) and sound keys. */
function unuse(sc: Scene, id: string) {
  for (const sl of sc.slots) { sl.pins = sl.pins.filter((x) => x !== id); if (sl.opener === id) sl.opener = null; }
  for (const b of sc.soundscapes) {
    for (const e of b.elements) e.assets = e.assets.filter((x) => x !== id);
    b.elements = b.elements.filter((e) => e.assets.length);
  }
  sc.pads = sc.pads.map((p) => (p.asset_id === id ? { ...p, asset_id: null, label: "" } : p));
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
  if (!setup.scenes.length) return <div class="lib-edit"><p class="muted">No scenes yet. Make one on the Scenes tab first.</p></div>;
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
