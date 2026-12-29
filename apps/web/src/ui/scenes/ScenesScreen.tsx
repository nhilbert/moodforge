// Scenes tab: building and editing the scenes the live screen plays, following the accepted
// scene setup design (mockups/scene-setup-v1): scenes on the left with the selected scene's
// name and mood, the scene in the middle (SceneView.tsx), and on the right whatever is selected
// (Detail.tsx): a line to change, or "add" with the library first, then own files, then ✦ find or
// generate on the server.
// This file holds the state, the left list, and the ways to change a scene the parts share (ctx.ts).
// Own files can also be dropped from the computer: onto a music list (Normal, Fight, Success) or
// onto an open "add" panel. Picked or dropped, they are checked against the library first, so the
// same piece is not stored twice (store/ownFiles.ts).

import { useContext, useEffect, useState } from "preact/hooks";
import { DEFAULT_MOODS, moveItem, type Asset, type AssetKind, type GameState, type Scene } from "@moodforge/domain";
import type { Library } from "../../store/library";
import { planId, type Setup } from "../../store/db";
import { setupStore } from "../../store/setupStore";
import { renameSetup } from "../../store/kept";
import { adventures, shareWithServer, type AdventureSummary, type Health } from "../../store/server";
import { usesTestTones } from "../../store/sceneSync";
import { planMusic, PLAN_NOT_UPDATED, type PlaylistEdit } from "../../store/planMusic";
import type { Leave, NavSlot } from "../types";
import { DraftInput } from "../Draft";
import { Session } from "../session";
import { usePreview } from "../usePreview";
import { bringInAsking, broughtNotes, useFileDrag } from "../FileDrop";
import { GRIP, useReorder } from "../reorder";
import { inScene, putScene, removed } from "../undo";
import type { Ctx, Sel } from "./ctx";
import { Detail } from "./Detail";
import { NewScene } from "./NewScene";
import { SceneProps, SceneView } from "./SceneView";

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

const KIND_WORD: Record<AssetKind, string> = { music: "music", stinger: "music", ambience_bed: "an ambience background", ambience_spot: "an ambience sound", fx: "a sound" };

export function ScenesScreen({ lib, setup, nav, srv, leave, syncNow }: Props) {
  const live = useContext(Session);
  const [, force] = useState(0);
  const [sceneId, setSceneId] = useState(setup.scenes[0]?.id ?? "");
  const [sel, setSel] = useState<Sel>(null);
  const [creating, setCreating] = useState(!setup.scenes.length);
  const [problem, setProblem] = useState<string | null>(null);
  /** What happened to own files that were picked or dropped, and how far that is while it runs. */
  const [note, setNote] = useState<{ text: string; busy?: boolean } | null>(null);
  const dragging = useFileDrag();
  const { playing, play } = usePreview();
  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);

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

  const listen = (id: string) => play(id, async () => {
    const b = await lib.blob(id);
    if (!b) throw new Error(lib.why(id)?.text ?? "This file is missing from this browser's storage.");
    return b;
  }).catch((e: Error) => setProblem(e.name === "NotSupportedError" ? "This file cannot be played in this browser." : e.message));
  const plan = (state: GameState, change: PlaylistEdit) => {
    const id = planId(setup);
    if (!id || !sc) return;
    void planMusic(lib, id, sc.id, state, change).catch((e) => setProblem(`${PLAN_NOT_UPDATED} (${(e as Error).message})`));
  };
  const takeOut: Ctx["takeOut"] = async (what, take, put, after) => {
    const id = sc!.id;
    if (!(await mutate((all) => { const s = all.scenes.find((x) => x.id === id); if (s) take(s); }))) return;
    removed(`Removed ${what}`, async () => { await inScene(id, put); await after?.(); });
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
                  const gone = structuredClone(sc), at = idx, id = setup.adventure_id, played = live?.s.sceneId === sc.id;
                  // The last scene of an adventure: the empty list is meant (see Setup.emptied_by_gm).
                  if (!(await mutate((all) => { all.scenes = all.scenes.filter((x) => x.id !== sc.id); if (!all.scenes.length && all.adventure_id) all.emptied_by_gm = true; }))) return;
                  // Put back, a planned place also returns to the plan, with the next sync (noteRemovedPlaces).
                  const instead = live?.s.sceneId;
                  removed(`Removed “${gone.name || "Untitled scene"}”`, async () => {
                    let other = false;
                    // A set built by hand can have got its id from a sync since.
                    await setupStore.update((all) => { other = all.adventure_id !== id && (!!id || all.name !== setup.name); if (other) return false; putScene(all, gone, at); });
                    if (other) throw new Error("other scenes are open now.");
                    // It was on the table: there again, unless the GM went on to another scene.
                    if (played && live?.s.sceneId === instead) await live?.setScene(gone.id);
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
