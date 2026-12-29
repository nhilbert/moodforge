// "Removed · Undo": what the GM takes out of a scene or the plan goes at once, without a question, and
// for a few seconds the way back is on screen (also Ctrl+Z). What cannot be put back (a file deleted
// for good, a plan made again) is still asked for before (ui/Confirm.tsx).
// Putting back changes the scenes as they are stored by then: a sync or another tab may have been at
// them meanwhile, so the thing itself goes back to its place, never the whole scene as it was.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AmbienceElement, FxPad, GameState, Scene } from "@moodforge/domain";
import type { Setup } from "../store/db";
import { setupStore } from "../store/setupStore";
import { overlayOpen, typingIn } from "./keys";

interface Removal { text: string; undo: () => Promise<void> }
let show: (r: Removal) => void = () => undefined;

/** Says that something was removed and offers it back. `undo` throws what the GM should read when that fails. */
export const removed = (text: string, undo: () => Promise<void>) => show({ text, undo });

const STAYS_MS = 10_000;

export function UndoHost() {
  /** The newest last: it is offered first, and after it the one before. */
  const [list, setList] = useState<Removal[]>([]);
  const cur = list.at(-1) ?? null;
  const [err, setErr] = useState("");
  /** Pointer or focus on the message: it waits. */
  const [held, setHeld] = useState(false);
  const busy = useRef(false);
  show = (r) => { setErr(""); setHeld(false); setList((l) => [...l, r]); };
  useEffect(() => {
    if (!cur || held || err) return;
    let left = STAYS_MS;
    // Behind a sheet or a question the message cannot be reached: its time stands still.
    const t = setInterval(() => { if (!document.querySelector("dialog[open]") && (left -= 500) <= 0) setList([]); }, 500);
    return () => clearInterval(t);
  }, [cur, held, err]);
  const undo = async () => {
    if (!cur || busy.current) return;
    busy.current = true;
    try { await cur.undo(); setErr(""); setList((l) => l.filter((x) => x !== cur)); }
    catch (e) { setErr(`Not put back: ${(e as Error).message}`); }
    finally { busy.current = false; }
  };
  useLayoutEffect(() => {
    if (!cur) return;
    const k = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey) || typingIn(e.target) || overlayOpen()) return;
      e.preventDefault();
      void undo();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [cur]);
  return (
    <div class="undo-host" role="status">
      {cur && (
        <div class="undo" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocusIn={() => setHeld(true)} onFocusOut={() => setHeld(false)}>
          <span>{err || cur.text}</span>
          <button class="btn" onClick={() => void undo()}>{err ? "Try again" : "Undo"}</button>
          <button class="x" aria-label="Close this message" onClick={() => { setErr(""); setList([]); }}>✕</button>
        </div>
      )}
    </div>
  );
}

// ---------- putting back ----------

/** Back at its old place, or at the end of a list that is shorter now; not twice. */
function putAt<T>(list: T[], item: T, at: number, same: (x: T) => boolean) {
  if (!list.some(same)) list.splice(Math.min(at, list.length), 0, item);
}

export function putScene(all: Setup, sc: Scene, at: number) {
  putAt(all.scenes, sc, at, (x) => x.id === sc.id);
}
export function putBackground(s: Scene, bed: Scene["soundscapes"][number], at: number) {
  putAt(s.soundscapes, bed, at, (x) => x.id === bed.id);
}
/** False when the background it was in is gone. */
export function putPart(s: Scene, bed: string, el: AmbienceElement, at: number): boolean {
  const b = s.soundscapes.find((x) => x.id === bed);
  if (b) putAt(b.elements, el, at, (x) => x.id === el.id);
  return !!b;
}
export function putTake(s: Scene, bed: string, el: string, asset: string, at: number): boolean {
  const e = s.soundscapes.find((x) => x.id === bed)?.elements.find((x) => x.id === el);
  if (e) putAt(e.assets, asset, at, (x) => x === asset);
  return !!e;
}
export function putTrack(s: Scene, state: GameState, asset: string, at: number | "opener") {
  const p = s.slots.find((x) => x.state === state);
  if (!p) return;
  if (at !== "opener") putAt(p.pins, asset, at, (x) => x === asset);
  else if (!p.opener) p.opener = asset;
  else throw new Error("the fight has another opener by now");
}
/** A sound back on its key; when another sits there by now, on the first free one, else at the end. */
export function putPad(s: Scene, pad: FxPad) {
  const pads = [...s.pads].sort((a, b) => a.key - b.key);
  const empty = (p: FxPad | undefined) => !!p && !p.asset_id && !p.label;
  const i = empty(pads[pad.key - 1]) ? pad.key - 1 : pad.key > 8 ? -1 : pads.findIndex(empty);
  if (i >= 0) pads[i] = pad; else pads.splice(pad.key > 8 ? pad.key - 1 : pads.length, 0, pad);
  s.pads = pads.map((p, k) => ({ ...p, key: k + 1 }));
}

/** Changes the stored scene `id`; says so when it is not there any more (other scenes were opened). */
export async function inScene(id: string, put: (s: Scene) => void | boolean) {
  let there = false;
  await setupStore.update((all) => {
    const s = all.scenes.find((x) => x.id === id);
    if (!s || put(s) === false) return false;
    there = true;
  });
  if (!there) throw new Error("the place it was in is not open any more.");
}
