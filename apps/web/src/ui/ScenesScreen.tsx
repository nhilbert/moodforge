// Scenes tab: building and editing the scenes the live screen plays, following the accepted
// scene setup design (mockups/scene-setup-v1): scenes on the left with the selected scene's
// name and mood, the scene in the middle laid out like a planned place (music for three
// states, ambience backgrounds made of parts, sounds 1–8, empty slots saying what plays
// instead), and on the right whatever is selected: a line to change, or "add" with the
// library first, then own files, then ✦ find or generate on the server.
// Own files can also be dropped from the computer: onto a music list (Normal, Fight, Success) or
// onto an open "add" panel. Picked or dropped, they are checked against the library first, so the
// same piece is not stored twice (store/ownFiles.ts).
// A new scene starts from a type (small skeleton), a copy, or empty.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  DEFAULT_MOODS, GAME_STATES, MUSIC_MOODS, moveItem, newId,
  type AmbienceElement, type Asset, type AssetKind, type FxPad, type GameState, type Scene,
} from "@moodforge/domain";
import { ACCEPT, type Library } from "../store/library";
import { planId, type Setup } from "../store/db";
import { setupStore } from "../store/setupStore";
import { adventures, labelServerCopy, shareWithServer, type AdventureSummary, type Health } from "../store/server";
import { usesTestTones } from "../store/sceneSync";
import type { Leave, NavSlot } from "./types";
import { GenerateButton } from "./Generate";
import { EditableTitle } from "./EditableTitle";
import { planMusic, PLAN_NOT_UPDATED, type PlaylistEdit } from "../store/planMusic";
import { ensureLocal, matchesQuery, serverLibrary, titleStem, variantSets, wholeLibrary, type Found } from "../store/variants";
import { ICONS, padIcon } from "./icons";
import { DraftInput } from "./Draft";
import { playBlob } from "./playBlob";
import { Problem } from "./Problem";
import { bringInAsking, broughtNotes, DropZone, useFileDrag } from "./FileDrop";
import { GRIP, useReorder } from "./reorder";
import { inScene, putBackground, putPad, putPart, putScene, putTake, putTrack, removed } from "./undo";

interface Props {
  lib: Library;
  setup: Setup;
  nav: NavSlot;
  srv: Health | null;
  /** Sends the scenes on the live screen to the server before others replace them; false when the GM keeps them. */
  leave: Leave;
  /** Brings this browser's scenes in step with the server now. */
  syncNow: () => Promise<void>;
}

const LC = { music: "var(--c-music)", ambience: "var(--c-atmo)", fx: "var(--c-fx)" } as const;
const STATE_LABEL: Record<GameState, string> = { normal: "Normal", fight: "Fight", success: "Success" };
const VOCALS: [NonNullable<Asset["vocals"]>, string][] = [["none", "Instrumental"], ["wordless", "Wordless choir"], ["lyrics", "Lyrics"]];

type Sel =
  | { k: "track"; state: GameState; id: string }
  | { k: "opener" }
  | { k: "part"; bed: string; el: string }
  | { k: "pad"; key: number }
  | { k: "add-music"; state: GameState }
  | { k: "add-part"; bed: string }
  | null;

// ---------- files ----------

function FilePick({ label, multiple = true, onFiles }: { label: string; multiple?: boolean; onFiles: (f: File[]) => void }) {
  return (
    <span class="filebtn btn">{label}
      <input type="file" aria-label={label} accept={ACCEPT} multiple={multiple} onChange={(e) => { const i = e.target as HTMLInputElement; const f = Array.from(i.files ?? []); i.value = ""; onFiles(f); }} />
    </span>
  );
}

// ---------- new scenes ----------

const pads = (labels: string[] = []): FxPad[] => Array.from({ length: 8 }, (_, i) => ({ key: i + 1, label: labels[i] ?? "", asset_id: null }));
const part = (label: string, type: AmbienceElement["type"], interval?: [number, number], on = true): AmbienceElement => ({
  id: newId(), label, type, assets: [], default_on: on, level: 0.7, interval_s: type === "occasional" ? interval ?? [8, 25] : undefined, pan_range: 0.7,
});
const emptyScene = (name: string): Scene => ({
  id: newId(), name, summary: "", default_mood: "Mystery",
  slots: GAME_STATES.map((state) => ({ state, pins: [], mode: "shuffle" as const })),
  soundscapes: [{ id: newId(), name: "Ambience", elements: [] }],
  pads: pads(),
});

/** Small skeletons: named ambience parts and sound slots to fill, no files. Everything can be changed. */
const TYPES: { name: string; summary: string; mood: string; bed: string; parts: AmbienceElement[]; pads: string[] }[] = [
  { name: "Tavern", summary: "Warm, busy inn", mood: "Light-hearted", bed: "Tavern", pads: ["Door", "Coins", "Mug on table"],
    parts: [part("Crowd murmur", "continuous"), part("Fire crackle", "continuous"), part("Mugs and cutlery", "occasional", [6, 20])] },
  { name: "Cave", summary: "Dark tunnels, water", mood: "Mystery", bed: "Cave", pads: ["Rockfall", "Bat wings"],
    parts: [part("Low wind in tunnels", "continuous"), part("Dripping water", "occasional", [3, 10]), part("Distant rumble", "occasional", [30, 90], false)] },
  { name: "Harbour", summary: "Pier, ships, gulls", mood: "Calm", bed: "Harbour", pads: ["Ship bell", "Splash"],
    parts: [part("Waves on the pier", "continuous"), part("Gulls", "occasional", [10, 40]), part("Ropes and wood creaking", "occasional", [8, 25])] },
  { name: "Camp at night", summary: "Fire under open sky", mood: "Calm", bed: "Camp", pads: ["Twig snaps", "Wolf howl"],
    parts: [part("Campfire", "continuous"), part("Night insects", "continuous"), part("Owl", "occasional", [30, 90])] },
  { name: "Forest", summary: "Deep woods by day", mood: "Mystery", bed: "Forest", pads: ["Branch breaks", "Bird flies off"],
    parts: [part("Wind in the trees", "continuous"), part("Birdsong", "occasional", [5, 20]), part("Woodpecker", "occasional", [30, 90], false)] },
  { name: "Dungeon", summary: "Stone, chains, dread", mood: "Tense", bed: "Dungeon", pads: ["Iron door", "Chains", "Scream"],
    parts: [part("Low hum of stone halls", "continuous"), part("Water dripping", "occasional", [4, 12]), part("Chains rattling", "occasional", [20, 60])] },
];

function fromType(t: (typeof TYPES)[number]): Scene {
  const s = emptyScene(t.name);
  s.summary = t.summary;
  s.default_mood = t.mood;
  s.soundscapes = [{ id: newId(), name: t.bed, elements: t.parts.map((p) => ({ ...p, id: newId() })) }];
  s.pads = pads(t.pads);
  return s;
}

/** A copy with new ids, so the two scenes can be changed independently. Files are shared. */
function copyScene(src: Scene): Scene {
  const c = structuredClone(src);
  c.id = newId();
  c.name = `${src.name} (copy)`;
  c.routes = undefined;
  for (const b of c.soundscapes) { b.id = newId(); for (const e of b.elements) e.id = newId(); }
  return c;
}

// ---------- library search ----------

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

/**
 * Renames what the live screen holds. A planned adventure has its one name on the server, for
 * every device: the name goes there now, or with the next sync when the server cannot be reached
 * (store/sceneSync.ts). An empty name is not taken.
 */
export async function renameSetup(setup: Setup, name: string): Promise<void> {
  if (!name.trim()) return;
  const id = setup.adventure_id;
  let sent = false;
  if (id) try { name = (await adventures.update(id, { name })).name; sent = true; } catch { /* the next sync sends it */ }
  await setupStore.update((s) => {
    if (s.adventure_id !== id) return false; // other scenes were opened meanwhile
    s.name = name.trim();
    if (id && !sent) s.name_unsent = true; else delete s.name_unsent;
  });
}

// ---------- screen ----------

export function ScenesScreen({ lib, setup, nav, srv, leave, syncNow }: Props) {
  const [, force] = useState(0);
  const [sceneId, setSceneId] = useState(setup.scenes[0]?.id ?? "");
  const [sel, setSel] = useState<Sel>(null);
  const [creating, setCreating] = useState(!setup.scenes.length);
  const [problem, setProblem] = useState<string | null>(null);
  /** What happened to own files that were picked or dropped, and how far that is while it runs. */
  const [note, setNote] = useState<{ text: string; busy?: boolean } | null>(null);
  const dragging = useFileDrag();
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);
  useEffect(() => () => audio.current?.pause(), []);

  const sc = setup.scenes.find((s) => s.id === sceneId) ?? setup.scenes[0] ?? null;
  const idx = sc ? setup.scenes.indexOf(sc) : -1;

  /** Changes the scenes as they are stored now. True when it is saved; else the reason shows above. */
  const mutate = (f: (s: Setup) => void) => setupStore.update(f).then(() => true, (e: Error) => { setProblem(e.message); return false; });
  const edit = (f: (s: Scene, all: Setup) => void) => mutate((all) => { const s = all.scenes.find((x) => x.id === sc?.id); if (s) f(s, all); }).then(() => undefined);
  const add = async (s: Scene) => {
    if (!(await mutate((all) => { all.scenes.push(s); }))) return;
    setSceneId(s.id);
    setSel(null);
    setCreating(false);
  };
  // Own files, picked or dropped: checked against the library so nothing is stored twice, then into
  // this browser at once and into the server library in the background (one upload at a time).
  // Gives back what goes into the place they were meant for: new files and the library's copies of
  // files it had, without what that place holds already.
  const files: Ctx["files"] = async (list, kind, into) => {
    if (!list.length) return [];
    setProblem(null);
    try {
      const r = await bringInAsking(lib, list, kind, { server: !!srv, progress: (text) => setNote({ text, busy: true }) });
      // A file the library holds as a sound or as ambience stays that: a playlist takes music only.
      const fits = (a: Asset) => !into.only || into.only.includes(a.kind);
      const placed = r.assets.filter((a) => fits(a) && !into.has.includes(a.id));
      if (srv && r.added.length) void (async () => {
        // One that goes into the scene is the sync's to report as well, with ways out (ui/SyncNotice.tsx).
        for (const a of r.added) if (!lib.get(a.id)?.sha256) await shareWithServer(lib, a).catch((e: Error) => { if (!placed.includes(a)) setProblem(`“${a.title}” is in this browser only: ${e.message}`); });
      })();
      const there = r.assets.filter((a) => fits(a) && into.has.includes(a.id));
      const other = r.assets.filter((a) => !fits(a));
      const said = broughtNotes(r, { placed, there, into: into.name });
      const text = [placed.length ? `Added ${placed.length} file${placed.length === 1 ? "" : "s"} to ${into.name}.` : "", said.known, said.there].filter(Boolean).join(" ");
      setNote(text ? { text } : null);
      const wrong = other.length ? `Not added to ${into.name}: your library has ${other.map((a) => `“${a.title}”`).join(", ")} as ${other.length === 1 ? KIND_WORD[other[0].kind] : "other kinds of sound"}, not as music.` : "";
      if (said.bad || wrong) setProblem([wrong, said.bad].filter(Boolean).join(" "));
      return placed;
    } catch (e) {
      setNote(null);
      setProblem((e as Error).message);
      return [];
    }
  };

  const listen = async (id: string) => {
    audio.current?.pause();
    if (playing === id) { setPlaying(null); return; }
    const b = await lib.blob(id);
    if (!b) { setProblem(lib.why(id)?.text ?? "This file is missing from this browser's storage."); return; }
    const el = playBlob(b);
    el.addEventListener("ended", () => setPlaying(null));
    audio.current = el;
    setPlaying(id);
    void el.play().catch(() => { setPlaying(null); setProblem("This file cannot be played in this browser."); });
  };
  const plan = (state: GameState, change: PlaylistEdit) => {
    const id = planId(setup);
    if (!id || !sc) return;
    void planMusic(lib, id, sc.id, state, change).catch((e) => setProblem(`${PLAN_NOT_UPDATED} (${(e as Error).message})`));
  };
  const takeOut: Ctx["takeOut"] = async (what, take, put, after) => {
    const id = sc!.id;
    if (!(await mutate((all) => { const s = all.scenes.find((x) => x.id === id); if (s) take(s); }))) return;
    removed(`Removed ${what}`, async () => { await inScene(id, put); after?.(); });
  };
  const ctx: Ctx = { lib, srv, sc: sc!, edit, takeOut, plan, files, dragging, listen, playing, sel, setSel };
  // The scenes in the left list are dragged into order by their grip. The new order shows at once
  // (`sorted`) and is written to the scenes as they are stored, by id.
  const [sorted, setSorted] = useState<string[] | null>(null);
  const list = sorted ? sorted.map((id) => setup.scenes.find((s) => s.id === id)).filter((s): s is Scene => !!s) : setup.scenes;
  const r = useReorder(list, (from, to) => {
    const ids = moveItem(list.map((s) => s.id), from, to);
    const at = (s: Scene) => { const i = ids.indexOf(s.id); return i < 0 ? ids.length : i; };
    setSorted(ids);
    void mutate((all) => { all.scenes.sort((x, y) => at(x) - at(y)); }).finally(() => setSorted(null));
  });

  // ---- sets of scenes built by hand: kept on the server, opened again from here ----
  const [sets, setSets] = useState<AdventureSummary[]>([]);
  const [opening, setOpening] = useState<string | null>(null);
  useEffect(() => {
    if (!srv) return;
    void adventures.list().then((l) => setSets(l.filter((a) => a.kind === "hand")), () => undefined);
  }, [!!srv, setup.adventure_id]);
  const openSet = async (to: AdventureSummary | null) => {
    const name = to?.name ?? "Scenes built by hand";
    if (!(await leave(to ? `“${name}”` : "new scenes", setOpening))) return;
    setOpening(to ? `Opening “${name}”…` : null);
    try {
      // An empty list here is not "everything deleted": the sync brings the set's scenes from the server.
      // A new set gets its id with its first scene (store/sceneSync.ts).
      await setupStore.replace(to ? { id: "current", name, scenes: [], adventure_id: to.id, by_hand: true } : { id: "current", name, scenes: [], by_hand: true });
      setSceneId("");
      setSel(null);
      setSorted(null);
      if (to) await syncNow();
      const now = await setupStore.get();
      setCreating(!now?.scenes.length);
    } catch (e) { setProblem((e as Error).message); }
    finally { setOpening(null); }
  };
  const kept = setup.by_hand && setup.adventure_id ? "Built by hand. Kept on the server and in step with your other devices."
    : setup.adventure_id ? "Built from a planned adventure. Changes here are kept in step with your other devices."
    : usesTestTones(lib, setup.scenes) ? "Plays test tones: kept only in this browser."
    : setup.scenes.length ? "Built by hand. Kept on the server with the next sync." : "";

  return (
    <div class="pv sv" style={{ "--mood": DEFAULT_MOODS[sc?.default_mood ?? "Mystery"] ?? "#5168cf" }}>
      {nav()}
      {opening && <div class="banner" role="status"><span class="spin" aria-hidden />{opening}</div>}
      {problem && <div class="banner err" role="alert">{problem}<span class="sp" /><button class="lnk" onClick={() => setProblem(null)}>Dismiss</button></div>}
      {note && (
        <div class="banner" role="status">
          {note.busy && <span class="spin" aria-hidden />}{note.text}<span class="sp" />
          {!note.busy && <button class="lnk" onClick={() => setNote(null)}>Dismiss</button>}
        </div>
      )}
      <div class="cols">
        <div class="col sleft">
          <div class="adv">
            <label class="hd5" for="advname">Adventure</label>
            <DraftInput id="advname" type="text" value={setup.name} onCommit={(v) => void renameSetup(setup, v).catch((e: Error) => setProblem(e.message))} />
            {kept && <span class="muted">{kept}</span>}
            <select aria-label="Open other scenes" value="" disabled={!!opening}
              title="Scenes built by hand. A planned adventure opens from the Adventure tab."
              onChange={(e) => {
                const el = e.target as HTMLSelectElement;
                const v = el.value;
                el.value = "";
                if (v === "+") void openSet(null);
                else { const to = sets.find((a) => a.id === v); if (to) void openSet(to); }
              }}>
              <option value="">Open other scenes…</option>
              {sets.filter((a) => a.id !== setup.adventure_id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              <option value="+">+ New scenes, built by hand</option>
            </select>
          </div>
          <div class="places" data-rows>
            {r.shown.map((s, k) => (
              <div key={s.id} data-row class={`scrow ${r.dragging === k ? "drag" : ""}`}>
                <button class={`place ${s.id === sc?.id && !creating ? "on" : ""}`} style={{ "--mood": DEFAULT_MOODS[s.default_mood] }}
                  onClick={() => { setSceneId(s.id); setSel(null); setCreating(false); }}>
                  <b>{s.name || "Untitled scene"}</b>
                  <span>{[s.summary, s.default_mood].filter(Boolean).join(" · ")}</span>
                </button>
                {list.length > 1 && <button class="grip" {...r.handle(k, s.name || "Untitled scene")}>{GRIP}</button>}
              </div>
            ))}
            <button class={`place add ${creating ? "on" : ""}`} onClick={() => { setCreating(true); setSel(null); }}>+ New scene</button>
          </div>
          {creating
            ? <NewScene scenes={setup.scenes} onCreate={(s) => void add(s)} />
            : sc && <SceneProps sc={sc} edit={edit}
                onRemove={async () => {
                  const gone = structuredClone(sc), at = idx, id = setup.adventure_id;
                  // The last scene of an adventure: the empty list is meant (see Setup.emptied_by_gm).
                  if (!(await mutate((all) => { all.scenes = all.scenes.filter((x) => x.id !== sc.id); if (!all.scenes.length && all.adventure_id) all.emptied_by_gm = true; }))) return;
                  // Put back, a planned place also returns to the plan, with the next sync (noteRemovedPlaces).
                  removed(`Removed “${gone.name || "Untitled scene"}”`, async () => {
                    let other = false;
                    // A set built by hand can have got its id from a sync since.
                    await setupStore.update((all) => { other = all.adventure_id !== id && (!!id || all.name !== setup.name); if (other) return false; putScene(all, gone, at); });
                    if (other) throw new Error("other scenes are open now.");
                    setSceneId(gone.id); setCreating(false);
                  });
                  setSceneId(setup.scenes[idx + 1]?.id ?? setup.scenes[idx - 1]?.id ?? "");
                  setSel(null);
                }} />}
        </div>

        {sc && !creating ? <SceneView c={ctx} index={idx} count={setup.scenes.length} /> : (
          <div class="col plan sempty" data-tour="scenes">
            <div class="phead"><span class="hd5">New scene</span><h2>Start from a type, a copy, or empty</h2>
              <p class="psum">A type gives named background parts and sound slots to fill. Nothing is generated until you ask.
                To plan scenes from an adventure text, use the Adventure tab.</p></div>
          </div>
        )}

        <div class="col sdetail">{sc && !creating ? <Detail c={ctx} /> : <p class="muted">Pick how the new scene starts: a type, a copy, or empty.</p>}</div>
      </div>
    </div>
  );
}

interface Ctx {
  lib: Library;
  srv: Health | null;
  sc: Scene;
  edit: (f: (s: Scene, all: Setup) => void) => Promise<void>;
  /** Takes something out of the scene and offers it back ("Undo" calls `put`, then `after`). */
  takeOut: (what: string, take: (s: Scene) => void, put: (s: Scene) => void | boolean, after?: () => void) => Promise<void>;
  /** Writes a change to this scene's music into the adventure plan too (nothing happens for scenes built by hand). */
  plan: (state: GameState, edit: PlaylistEdit) => void;
  /**
   * Brings own files in and says what happened; `into` names the place they are for and lists what
   * it holds. `only`: the kinds that place takes, when a copy the library has as another kind cannot go there.
   */
  files: (f: File[], kind: AssetKind, into: { name: string; has: string[]; only?: AssetKind[] }) => Promise<Asset[]>;
  /** Files from the computer are being dragged over the window. */
  dragging: boolean;
  listen: (id: string) => Promise<void>;
  playing: string | null;
  sel: Sel;
  setSel: (s: Sel) => void;
}

// ---------- left column ----------

function NewScene({ scenes, onCreate }: { scenes: Scene[]; onCreate: (s: Scene) => void }) {
  const [from, setFrom] = useState<"type" | "copy" | "empty">("type");
  const [name, setName] = useState("");
  return (
    <div class="sprops">
      <span class="hd5">Start from</span>
      <div class="mode seg3">
        {(["type", "copy", "empty"] as const).map((k) => (
          <button key={k} aria-pressed={from === k} class={from === k ? "on" : ""} onClick={() => setFrom(k)}>{{ type: "Type", copy: "Copy", empty: "Empty" }[k]}</button>
        ))}
      </div>
      {from === "type" && (
        <>
          <div class="types">
            {TYPES.map((t) => (
              <button key={t.name} class="tcard" onClick={() => onCreate(fromType(t))}>
                <b>{t.name}</b><span>{t.parts.length} parts · {t.pads.length} sounds</span>
              </button>
            ))}
          </div>
          <p class="muted">A type is a small skeleton. Everything in it can be changed; the parts are empty until you add sounds.</p>
        </>
      )}
      {from === "copy" && (
        scenes.length
          ? <div class="types">{scenes.map((s) => <button key={s.id} class="tcard" onClick={() => onCreate(copyScene(s))}><b>{s.name}</b><span>same files, own changes</span></button>)}</div>
          : <p class="muted">No scene to copy yet.</p>
      )}
      {from === "empty" && (
        <>
          <input type="text" placeholder="Name of the scene" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <button class="btn pri" onClick={() => onCreate(emptyScene(name.trim() || `Scene ${scenes.length + 1}`))}>Create scene</button>
        </>
      )}
    </div>
  );
}

function SceneProps({ sc, edit, onRemove }: { sc: Scene; edit: Ctx["edit"]; onRemove: () => void }) {
  return (
    <div class="sprops">
      <label class="hd5" for="scname">Name</label>
      <DraftInput id="scname" class="big" type="text" value={sc.name} onCommit={(v) => edit((s) => { s.name = v; })} />
      <label class="hd5" for="scsum">Short line</label>
      <DraftInput id="scsum" type="text" value={sc.summary} placeholder="e.g. Harbour tavern, evening" onCommit={(v) => edit((s) => { s.summary = v; })} />
      <span class="hd5">Mood when the scene opens</span>
      <div class="moods">
        {Object.entries(DEFAULT_MOODS).map(([m, col]) => (
          <button key={m} aria-pressed={sc.default_mood === m} class={sc.default_mood === m ? "on" : ""} style={{ "--mc": col }} onClick={() => edit((s) => { s.default_mood = m; })}>{m}</button>
        ))}
      </div>
      <div class="inl">
        <span class="sp" />
        <button class="btn del" onClick={onRemove}>Remove scene</button>
      </div>
    </div>
  );
}

// ---------- middle column: the scene ----------

function SceneView({ c, index, count }: { c: Ctx; index: number; count: number }) {
  const { sc, lib, sel, setSel } = c;
  const is = (s: Sel) => JSON.stringify(s) === JSON.stringify(sel);
  const title = (id: string) => lib.get(id)?.title ?? "(file missing in this browser)";
  const assetsOf = (ids: string[]) => ids.map((id) => lib.get(id)).filter((a): a is Asset => !!a);
  const normalEmpty = !sc.slots.find((s) => s.state === "normal")?.pins.length;

  return (
    <div class="col plan" data-tour="scenes">
      <div class="phead">
        <span class="hd5">Scene {index + 1} of {count}</span>
        <h2>{sc.name || "Untitled scene"}</h2>
        {sc.summary && <p class="psum">{sc.summary}</p>}
      </div>

      <div class="sect" style={{ "--lc": LC.music }}>
        <h3>Music</h3>
        {GAME_STATES.map((st) => {
          const slot = sc.slots.find((x) => x.state === st)!;
          return (
            <DropZone key={st} armed={c.dragging} onFiles={(f) => void c.files(f, musicKind(st), { name: `“${STATE_LABEL[st]} music”`, has: musicIn(sc, st), only: MUSIC_KINDS }).then((a) => addMusic(c, st, a))}>
              <div class="grp">{STATE_LABEL[st]}
                {slot.pins.length > 1 && (
                  <span class="mode" role="group" aria-label={`${STATE_LABEL[st]} order`}>
                    {(["shuffle", "sequence"] as const).map((m) => (
                      <button key={m} aria-pressed={slot.mode === m} class={slot.mode === m ? "on" : ""} onClick={() => { void c.edit((s) => { s.slots.find((x) => x.state === st)!.mode = m; }); c.plan(st, { mode: m, ...(m === "sequence" ? { order: assetsOf(slot.pins) } : {}) }); }}>{m === "shuffle" ? "shuffle" : "in order"}</button>
                    ))}
                  </span>
                )}
              </div>
              {st === "fight" && slot.opener && (
                <Line sel={is({ k: "opener" })} onSel={() => setSel({ k: "opener" })} name={title(slot.opener)} tags={["opener, once at fight start"]} chip="Ready" />
              )}
              <SlotTracks c={c} st={st} pins={slot.pins} ordered={slot.mode === "sequence"} />
              {!slot.pins.length && (
                <div class="none">{st === "normal" ? "No music of its own: only the ambience plays." : normalEmpty ? `Nothing of its own, and no normal music: ${STATE_LABEL[st]} stays quiet.` : `Nothing of its own: the normal music keeps playing.`}</div>
              )}
              <button class={`addl ${is({ k: "add-music", state: st }) ? "on" : ""}`} onClick={() => setSel({ k: "add-music", state: st })}>
                + {slot.pins.length ? "Add music" : st === "normal" ? "Add music" : `Add own ${st} music`}
              </button>
              {c.dragging && <span class="drophint">Drop here for the {st} music</span>}
            </DropZone>
          );
        })}
      </div>

      <div class="sect" style={{ "--lc": LC.ambience }}>
        <h3>Ambience</h3>
        {sc.soundscapes.map((b, j) => (
          <div key={b.id}>
            <div class="grp">
              <DraftInput class="bedname" type="text" value={b.name} aria-label="Background name" onCommit={(v) => c.edit((s) => { const x = s.soundscapes.find((y) => y.id === b.id); if (x) x.name = v; })} />
              <small>{j === 0 ? "plays when the scene opens" : "another background, one click away in play"}</small>
              {j > 0 && <button class="lnk" aria-label={`Remove the background ${b.name}`} onClick={() => void c.takeOut(`the background “${b.name}”`,
                (s) => { s.soundscapes = s.soundscapes.filter((x) => x.id !== b.id); }, (s) => putBackground(s, structuredClone(b), j))}>remove</button>}
            </div>
            {b.elements.map((el) => (
              <Line key={el.id} sel={is({ k: "part", bed: b.id, el: el.id })} onSel={() => setSel({ k: "part", bed: b.id, el: el.id })} name={el.label}
                tags={[el.type === "continuous" ? "continuous" : `every ${el.interval_s?.[0] ?? 8}–${el.interval_s?.[1] ?? 25} s`, el.default_on ? "" : "starts off", el.assets.length > 1 ? `${el.assets.length} takes` : ""]}
                chip={el.assets.length ? "Ready" : "Empty"} />
            ))}
            {!b.elements.length && <div class="none">No parts yet. A background is made of parts you can switch on and off in play.</div>}
            <button class={`addl ${is({ k: "add-part", bed: b.id }) ? "on" : ""}`} onClick={() => setSel({ k: "add-part", bed: b.id })}>+ Add a part</button>
          </div>
        ))}
        <button class="addl wide" onClick={() => {
          const id = newId();
          void c.edit((s) => { s.soundscapes.push({ id, name: `Background ${s.soundscapes.length + 1}`, elements: [] }); }).then(() => setSel({ k: "add-part", bed: id }));
        }}>+ Add another background (a second room, night, rain)</button>
      </div>

      <div class="sect" style={{ "--lc": LC.fx, paddingBottom: "16px" }}>
        <h3>Sounds · keys 1–8</h3>
        <div class="tiles">
          {sc.pads.map((p) => {
            const I = padIcon(p.label, p.icon);
            const ready = !!p.asset_id && !!lib.get(p.asset_id);
            return (
              <button key={p.key} class={`tile ${ready ? "" : "empty"} ${is({ k: "pad", key: p.key }) ? "on" : ""}`} onClick={() => setSel({ k: "pad", key: p.key })}>
                <span class="tk"><kbd>{p.key}</kbd>{ready && <I size={16} aria-hidden />}</span>
                <b>{p.label || (ready ? lib.get(p.asset_id)!.title : "+ Add a sound")}</b>
                <small>{ready ? "Ready" : p.label ? "Empty" : "empty"}</small>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const MUSIC_KINDS: AssetKind[] = ["music", "stinger"];
const KIND_WORD: Record<AssetKind, string> = { music: "music", stinger: "music", ambience_bed: "an ambience background", ambience_spot: "an ambience sound", fx: "a sound" };
/** Own files for a state's music: success takes short stingers. */
const musicKind = (st: GameState): AssetKind => (st === "success" ? "stinger" : "music");
/** What a state's music holds: its tracks and, for a fight, the opener. */
const musicIn = (sc: Scene, st: GameState) => { const p = sc.slots.find((x) => x.state === st)!; return [...p.pins, ...(p.opener ? [p.opener] : [])]; };

/** Puts tracks into a state's music, in this scene and in the adventure plan. */
async function addMusic(c: Ctx, st: GameState, assets: Asset[]) {
  if (!assets.length) return;
  await c.edit((s) => { const p = s.slots.find((x) => x.state === st)!; for (const a of assets) if (!p.pins.includes(a.id)) p.pins.push(a.id); });
  c.plan(st, { add: assets });
}

// Round to whole seconds first, so 3:59.6 reads 4:00 and never 3:60.
const dur = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };


/**
 * The tracks of one state's music. Each can be dragged into a new order (or moved with ↑ ↓ on its
 * grip); order counts only when the music plays in order, so a dragged shuffle list plays in order.
 */
function SlotTracks({ c, st, pins, ordered }: { c: Ctx; st: GameState; pins: string[]; ordered: boolean }) {
  const { lib, sel, setSel } = c;
  const r = useReorder(pins, (from, to) => {
    const next = moveItem(pins, from, to);
    void c.edit((s) => { const x = s.slots.find((y) => y.state === st)!; x.pins = next; x.mode = "sequence"; });
    c.plan(st, { order: next.map((id) => lib.get(id)).filter((a): a is Asset => !!a), mode: "sequence" });
  });
  const is = (s: Sel) => JSON.stringify(s) === JSON.stringify(sel);
  return (
    <div data-rows style={{ display: "contents" }}>
      {r.shown.map((id, k) => {
        const a = lib.get(id);
        const name = a?.title ?? "(file missing in this browser)";
        return (
          <Line key={id} sel={is({ k: "track", state: st, id })} onSel={() => setSel({ k: "track", state: st, id })} name={name}
            tags={[a?.moods?.[0] ?? "", a?.vocals && a.vocals !== "none" ? (a.vocals === "wordless" ? "wordless choir" : "lyrics") : "", a?.duration_ms ? dur(a.duration_ms) : ""]}
            chip={a ? "Ready" : "Missing"}
            order={pins.length > 1 ? { n: ordered ? k + 1 : undefined, grip: r.handle(k, name), drag: r.dragging === k } : undefined} />
        );
      })}
    </div>
  );
}

function Line({ name, tags, chip, sel, onSel, order }: {
  name: string; tags: string[]; chip: "Ready" | "Empty" | "Missing"; sel: boolean; onSel: () => void;
  /** Position in a playlist that plays in order (n), and the grip that drags the track. */
  order?: { n?: number; grip: Record<string, unknown>; drag: boolean };
}) {
  return (
    <div data-row class={`it ${sel ? "sel" : ""} ${order ? "ord" : ""} ${order?.drag ? "drag" : ""}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) onSel(); }}>
      <button class="n" aria-pressed={sel} onClick={onSel}>{order?.n && <b class="ordn">{order.n}.</b>} {name} {tags.filter(Boolean).map((t) => <em key={t}>{t}</em>)}</button>
      {order && (
        <span class="mv"><button class="grip" {...order.grip}>{GRIP}</button></span>
      )}
      <span class={`st ${chip === "Ready" ? "lib" : chip === "Missing" ? "fail" : "dem"}`}>{chip}</span>
    </div>
  );
}

// ---------- right column: what is selected ----------

function Detail({ c }: { c: Ctx }) {
  const { sel, sc } = c;
  if (!sel)
    return (
      <div class="dt">
        <h4>Nothing selected</h4>
        <p class="muted">Click a line to change it. Click “+ Add” or an empty sound slot to look in your library, pick your own files, or describe something new.</p>
        <p class="muted dropsay">Music files from your computer can also be dropped straight onto Normal, Fight or Success.</p>
      </div>
    );
  if (sel.k === "track" || sel.k === "opener") return <TrackDetail c={c} />;
  // Each panel is keyed by what it edits: a panel opened for another target starts fresh
  // (no cost check, search or busy state carried over from the previous one).
  if (sel.k === "part") return <PartDetail c={c} key={`${c.sc.id}:${sel.bed}:${sel.el}`} />;
  if (sel.k === "pad") return <PadDetail c={c} key={`${sc.id}:pad:${sel.key}`} />;
  if (sel.k === "add-music") {
    const st = sel.state;
    return (
      <AddPanel key={`${c.sc.id}:music:${st}`} c={c} eyebrow="Add to music" title={`${STATE_LABEL[st]} music`} kinds={st === "success" ? ["stinger", "music"] : ["music"]}
        inScene={musicIn(sc, st)} fileKind={musicKind(st)} genKind="music" state={st}
        onAdd={(assets) => addMusic(c, st, assets)}
        onGenerated={async (res) => {
          await c.edit((s) => {
            const p = s.slots.find((x) => x.state === st)!;
            for (const r of res) {
              if (r.spec.role === "opener") { if (r.assets[0]) p.opener = r.assets[0].id; continue; }
              for (const a of r.assets) if (!p.pins.includes(a.id)) p.pins.push(a.id);
            }
          });
          c.plan(st, { add: res.flatMap((r) => r.assets) });
        }} />
    );
  }
  return <AddPart key={`${c.sc.id}:part:${sel.bed}`} c={c} bedId={sel.bed} />;
}

function AddPart({ c, bedId }: { c: Ctx; bedId: string }) {
  const [type, setType] = useState<AmbienceElement["type"]>("continuous");
  const bed = c.sc.soundscapes.find((b) => b.id === bedId);
  if (!bed) return null;
  const addPart = (assets: Asset[], label?: string) => {
    if (!assets.length) return;
    // Several files are variants of one sound: the part takes their common name ("Fox bark", not "Fox bark 1").
    const el = { ...part(label ?? (assets.length > 1 ? titleStem(assets[0].title) : assets[0].title), type), assets: assets.map((a) => a.id) };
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
function AddPanel({ c, eyebrow, title, kinds, inScene, fileKind, genKind, state, multiNote, before, onAdd, onGenerated, nested, single }: {
  c: Ctx; eyebrow: string; title: string; nested?: boolean; kinds: AssetKind[]; inScene: string[]; fileKind: AssetKind; genKind: AssetKind; state?: GameState;
  multiNote?: string; before?: preact.ComponentChildren;
  /** The place holds one file (a sound key): of several picked or dropped, the first is taken. */
  single?: boolean;
  onAdd: (a: Asset[]) => Promise<void> | void;
  onGenerated: (r: import("../store/server").Fetched[], desc: string) => Promise<void> | void;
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
    kinds.length > 1 ? a.kind.replace("_", " ") : "", a.duration_ms ? dur(a.duration_ms) : "", a.moods?.[0] ?? "",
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
                  <small><button class="lnk" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : set.key)}>{n} variants {isOpen ? "▴" : "▾"}</button> · {meta(first.asset, first).replace(/^[^·]*\d:\d\d · /, "")}</small>
                </span>
                <button class="btn" disabled={!!busy} aria-label={`Add all ${n} variants of ${set.title}`} onClick={() => void add(set.key, set.items)}>{busy === set.key ? "Adding…" : `Add all ${n}`}</button>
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

const moodTag = (m: string) => <span key={m} class="tagc" style={{ "--mc": DEFAULT_MOODS[m] ?? "var(--b-dim)" }}>{m}</span>;

function TrackDetail({ c }: { c: Ctx }) {
  const sel = c.sel as { k: "track"; state: GameState; id: string } | { k: "opener" };
  const slot = c.sc.slots.find((x) => x.state === (sel.k === "opener" ? "fight" : sel.state))!;
  const id = sel.k === "opener" ? slot.opener! : sel.id;
  const a = c.lib.get(id);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => { setEditing(false); setNote(""); }, [id]);
  /** Labels change in this browser and, when the server has the file, in the shared library too. */
  const label = async (patch: Partial<Pick<Asset, "vocals" | "moods" | "title">>) => {
    if (!a) return;
    await c.lib.update({ ...a, ...patch });
    if (!c.srv || !a.sha256) return;
    try {
      const r = await labelServerCopy(a.sha256, patch);
      setNote(r ? "" : "Changed in this browser. The server library has no copy of this file.");
    } catch {
      setNote("Changed in this browser. The server library could not be updated; it still has the old name and labels.");
    }
  };
  return (
    <div class="dt">
      <span class="hd5" style={{ color: "var(--c-music)" }}>Music · {sel.k === "opener" ? "fight opener" : STATE_LABEL[sel.state]}</span>
      {a ? <EditableTitle as="h4" value={a.title} onSave={(title) => label({ title })} label="Rename this piece" /> : <h4>File missing</h4>}
      {a ? (
        <>
          <dl class="kv">
            <dt>Length</dt><dd>{a.duration_ms ? dur(a.duration_ms) : "unknown"}</dd>
            <dt>Loudness</dt><dd>{a.loudness_lufs !== undefined && Number.isFinite(a.loudness_lufs) ? `${a.loudness_lufs} LUFS, evened out in play` : "not measured"}</dd>
            <dt>Source</dt><dd>{a.source === "generated" ? "generated" : a.source === "test_tone" ? "test tone" : "own file"}</dd>
            <dt>Mood</dt><dd class="tagrow">{a.moods?.length ? a.moods.map(moodTag) : <span class="muted">not set</span>}</dd>
            <dt>Voices</dt><dd class="tagrow"><span class={`tagc v ${(a.vocals ?? "none") !== "none" ? "voice" : ""}`}>{VOCALS.find(([v]) => v === (a.vocals ?? "none"))![1]}</span></dd>
          </dl>
          {!editing ? (
            <button class="lnk start" onClick={() => setEditing(true)}>Change labels</button>
          ) : (
            <div class="lbled">
              <p class="muted small">Labels tell the library what is in this file, so it offers the file for the right scenes. They don't change the sound.</p>
              <span class="hd5">Mood</span>
              <div class="moods">
                {MUSIC_MOODS.map((m) => {
                  const on = a.moods?.includes(m) ?? false;
                  return <button key={m} class={on ? "on" : ""} style={{ "--mc": DEFAULT_MOODS[m] }} aria-pressed={on}
                    onClick={() => void label({ moods: on ? (a.moods ?? []).filter((x) => x !== m) : [...(a.moods ?? []), m] })}>{m}</button>;
                })}
              </div>
              <span class="hd5">Voices in this track</span>
              <div class="mode seg3">
                {VOCALS.map(([v, l]) => <button key={v} class={(a.vocals ?? "none") === v ? "on" : ""} aria-pressed={(a.vocals ?? "none") === v} onClick={() => void label({ vocals: v })}>{l}</button>)}
              </div>
              <button class="btn start" onClick={() => setEditing(false)}>Done</button>
            </div>
          )}
          {note && <p class="muted small">{note}</p>}
          <div class="inl"><button class="btn" onClick={() => void c.listen(id)}>{c.playing === id ? "■ Stop" : "▶ Listen"}</button></div>
        </>
      ) : <p class="muted">The file is not stored in this browser any more. Remove it here, or prepare the adventure again.</p>}
      <div class="danger">
        <button class="btn del" onClick={() => {
          const opener = sel.k === "opener", at = slot.pins.indexOf(id), order = slot.mode === "sequence" ? slot.pins : null;
          if (a) c.plan(slot.state, { remove: [a] });
          c.setSel(null);
          void c.takeOut(`“${a?.title ?? "the missing file"}”`, (s) => {
            const p = s.slots.find((x) => x.state === slot.state)!;
            if (opener) p.opener = null; else p.pins = p.pins.filter((x) => x !== id);
          }, (s) => putTrack(s, slot.state, id, opener ? "opener" : at), () => {
            if (a) c.plan(slot.state, { add: [a], ...(order ? { order: order.map((x) => c.lib.get(x)).filter((x): x is Asset => !!x) } : {}) });
          });
        }}>Remove from this scene</button>
        <span class="muted">The file stays stored.</span>
      </div>
    </div>
  );
}

function PartDetail({ c }: { c: Ctx }) {
  const sel = c.sel as { k: "part"; bed: string; el: string };
  const bi = c.sc.soundscapes.findIndex((b) => b.id === sel.bed);
  const bed = c.sc.soundscapes[bi];
  const ei = bed?.elements.findIndex((e) => e.id === sel.el) ?? -1;
  const el = bed?.elements[ei];
  if (!el) return null;
  const set = (f: (e: AmbienceElement) => void) => c.edit((s) => f(s.soundscapes[bi].elements[ei]));
  const kind: AssetKind = el.type === "continuous" ? "ambience_bed" : "ambience_spot";
  return (
    <div class="dt">
      <span class="hd5" style={{ color: "var(--c-atmo)" }}>Ambience · {bed.name}</span>
      <h4>{el.label}</h4>
      <dl class="kv">
        <dt><label for="pname">Name</label></dt>
        <dd><DraftInput id="pname" type="text" value={el.label} onCommit={(v) => set((x) => { x.label = v; })} /></dd>
        <dt>Kind</dt>
        <dd>
          <div class="mode seg2">
            <button aria-pressed={el.type === "continuous"} class={el.type === "continuous" ? "on" : ""} onClick={() => set((x) => { x.type = "continuous"; x.interval_s = undefined; })}>Continuous</button>
            <button aria-pressed={el.type === "occasional"} class={el.type === "occasional" ? "on" : ""} onClick={() => set((x) => { x.type = "occasional"; x.interval_s ??= [8, 25]; })}>Now and then</button>
          </div>
        </dd>
        {el.type === "occasional" && (
          <>
            <dt>Every</dt>
            <dd class="inl">
              <DraftInput type="number" min="0" value={el.interval_s?.[0] ?? 8} aria-label="Minimum seconds" onCommit={(t) => set((x) => { const v = +t; x.interval_s = [v, Math.max(v, x.interval_s?.[1] ?? v)]; })} />
              to
              <DraftInput type="number" min="0" value={el.interval_s?.[1] ?? 25} aria-label="Maximum seconds" onCommit={(t) => set((x) => { const v = +t; x.interval_s = [Math.min(v, x.interval_s?.[0] ?? v), v]; })} />
              seconds
            </dd>
          </>
        )}
        <dt>At scene start</dt>
        <dd><label class="chk"><input type="checkbox" checked={el.default_on} onChange={(e) => set((x) => { x.default_on = (e.target as HTMLInputElement).checked; })} /> on</label></dd>
        {el.condition && <><dt>When</dt><dd>{el.condition}</dd></>}
      </dl>
      <span class="hd5">Takes{el.assets.length > 1 ? " · they alternate" : ""}</span>
      <div class="hits2">
        {el.assets.map((id) => (
          <div key={id} class="hit">
            <button class="play" aria-label="Listen" onClick={() => void c.listen(id)}>{c.playing === id ? "■" : "▶"}</button>
            <span class="nm"><b>{c.lib.get(id)?.title ?? "(file missing)"}</b></span>
            <button class="btn del" aria-label="Remove take" onClick={() => {
              const at = el.assets.indexOf(id);
              void c.takeOut(`a take of “${el.label}”`, (s) => { const x = s.soundscapes.find((b) => b.id === bed.id)?.elements.find((e) => e.id === el.id); if (x) x.assets = x.assets.filter((a) => a !== id); },
                (s) => putTake(s, bed.id, el.id, id, at));
            }}>×</button>
          </div>
        ))}
        {!el.assets.length && <p class="muted">No sound yet: the part stays silent in play until it has one.</p>}
      </div>
      <AddPanel nested c={c} eyebrow="Add takes" title={el.label} kinds={[kind, ...(el.type === "occasional" ? ["fx" as const] : [])]} inScene={el.assets}
        fileKind={kind} genKind={kind} onAdd={(a) => set((x) => { for (const t of a) if (!x.assets.includes(t.id)) x.assets.push(t.id); })}
        onGenerated={(res) => set((x) => { for (const t of res.flatMap((r) => r.assets)) if (!x.assets.includes(t.id)) x.assets.push(t.id); })} />
      <div class="danger">
        <button class="btn del" onClick={() => {
          c.setSel(null);
          void c.takeOut(`“${el.label}”`, (s) => { const b = s.soundscapes.find((x) => x.id === bed.id); if (b) b.elements = b.elements.filter((x) => x.id !== el.id); },
            (s) => putPart(s, bed.id, structuredClone(el), ei));
        }}>Remove part</button>
      </div>
    </div>
  );
}

function PadDetail({ c }: { c: Ctx }) {
  const key = (c.sel as { k: "pad"; key: number }).key;
  const pi = c.sc.pads.findIndex((p) => p.key === key);
  const p = c.sc.pads[pi];
  const a = c.lib.get(p?.asset_id);
  const set = (f: (x: FxPad) => void) => c.edit((s) => f(s.pads[pi]));
  const use = (x: Asset, label?: string) => set((pad) => { pad.asset_id = x.id; if (!pad.label) pad.label = label ?? x.title; });
  const I = padIcon(p.label, p.icon);
  return (
    <div class="dt">
      <span class="hd5" style={{ color: "var(--c-fx)" }}>Sound · key {key}</span>
      <h4 class="inl"><span class="padico"><I size={20} aria-hidden /></span>{p.label || a?.title || "Empty slot"}</h4>
      <dl class="kv">
        <dt><label for="plabel">Label</label></dt>
        <dd><DraftInput id="plabel" type="text" value={p.label} placeholder={a?.title ?? "e.g. Door slam"} onCommit={(v) => set((x) => { x.label = v; })} /></dd>
        <dt><label for="picon">Icon</label></dt>
        <dd>
          <select id="picon" value={p.icon ?? ""} onChange={(e) => { const v = (e.target as HTMLSelectElement).value; void set((x) => { x.icon = v || undefined; }); }}>
            <option value="">from the label</option>
            {Object.keys(ICONS).map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </dd>
        {a && <><dt>Sound</dt><dd class="inl">{a.title}<button class="btn" onClick={() => void c.listen(a.id)}>{c.playing === a.id ? "■" : "▶"}</button></dd></>}
      </dl>
      <AddPanel nested single c={c} eyebrow={a ? "Replace the sound" : "Add a sound"} title={p.label || `Key ${key}`} kinds={["fx", "ambience_spot"]} inScene={a ? [a.id] : []}
        fileKind="fx" genKind="fx" onAdd={(x) => x[0] && use(x[0])}
        onGenerated={(res, desc) => { const x = res[0]?.assets[0]; if (x) return use(x, desc.length > 24 ? `${desc.slice(0, 23)}…` : desc); }} />
      {(a || p.label) && (
        <div class="danger">
          <button class="btn del" onClick={() => {
            const pad = { ...p };
            void c.takeOut(`“${pad.label || a?.title || "the sound"}” from key ${key}`, (s) => { Object.assign(s.pads[pi], { asset_id: null, label: "", icon: undefined }); }, (s) => putPad(s, pad));
          }}>Empty this slot</button>
        </div>
      )}
    </div>
  );
}
