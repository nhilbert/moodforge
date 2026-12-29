// The notice on the live screen when the game master picks a mood that none of this scene's music
// for the current state is tagged with: one line, so the screen keeps its layout (as a panel with
// its suggestions it pushed Normal / Fight / Success and the balance off a laptop screen). "Add …
// music" opens a sheet that offers music already made in that mood first (this browser's library,
// then the server's), at no cost; "Generate new" makes a fresh piece (NewTake).
// There is no ▶ preview here: in play it would sound at the table. "Use" crossfades a track in, and
// 👎 on the music row sets it aside again.

import { useEffect, useState } from "preact/hooks";
import { DEFAULT_MOODS, type Asset, type GameState } from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { assetsOfKind, download } from "../store/server";
import { newTake } from "./NewTake";
import { planMusic } from "../store/planMusic";

const MAX = 5;
const mmss = (ms?: number) => { if (!ms) return ""; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** Music that can stand in a slot of this state: success takes stingers, the others music (never a fight opener). */
function fits(a: Asset, state: GameState, mood: string): boolean {
  if (a.status !== "active" || !a.moods?.includes(mood) || a.role === "opener") return false;
  return state === "success" ? a.kind === "stinger" || a.kind === "music" : a.kind === "music";
}

/** Made for this state first (its state tag), then the rest; newest first within each. */
const rank = (state: GameState) => (a: Asset, b: Asset) =>
  Number(!!b.tags?.includes(`state:${state}`)) - Number(!!a.tags?.includes(`state:${state}`)) || b.created_at.localeCompare(a.created_at);

type Choice = { asset: Asset; where: "browser" | "library" };

export function MoodGap({ c, adventureId }: { c: LiveController; adventureId?: string }) {
  const gap = c.t.moodGap;
  const s = c.s;
  const sc = c.current;
  const show = !!gap && !!sc && gap.sceneId === s.sceneId && gap.mood === s.mood;
  const [server, setServer] = useState<Asset[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  // A new notice starts closed; Esc closes the sheet (and, with it open, does not silence the table).
  useEffect(() => setOpen(false), [gap?.mood, gap?.state, gap?.sceneId]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [open]);

  // The server's library, once per notice: tracks this browser does not have yet.
  useEffect(() => {
    if (!show) return;
    let live = true;
    setServer(null); setErr("");
    Promise.all([assetsOfKind("music"), assetsOfKind("stinger")])
      .then(([m, st]) => { if (live) setServer([...m, ...st]); }, () => { if (live) setServer([]); });
    return () => { live = false; };
  }, [show, gap?.mood, gap?.state, gap?.sceneId]);

  if (!show || !gap || !sc) return null;
  const mood = gap.mood;
  const inScene = new Set(sc.slots.flatMap((x) => [...x.pins, ...(x.opener ? [x.opener] : [])]));
  const local = c.lib.all().filter((a) => fits(a, gap.state, mood) && !inScene.has(a.id)).sort(rank(gap.state));
  const localSha = new Set(c.lib.all().map((a) => a.sha256).filter(Boolean));
  const remote = (server ?? []).filter((a) => fits(a, gap.state, mood) && !(a.sha256 && localSha.has(a.sha256))).sort(rank(gap.state));
  const choices: Choice[] = [...local.map((asset) => ({ asset, where: "browser" as const })), ...remote.map((asset) => ({ asset, where: "library" as const }))].slice(0, MAX);

  const use = async (ch: Choice) => {
    setErr(""); setBusy(ch.asset.id);
    const at = c.target();
    try {
      const a = ch.where === "library" ? await download(c.lib, ch.asset) : ch.asset;
      await c.addTake(a.id, at);
      void planMusic(c.lib, adventureId, at.sceneId, at.state, { add: [a] }).catch(() => c.toast("It plays here, but the adventure plan could not be updated", "error"));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const n = choices.length;
  return (
    <div class="moodgap" role="status" style={{ "--mc": DEFAULT_MOODS[mood] ?? "var(--c-music)" }}>
      {c.t.takeStatus ? (
        <span class="working"><span class="spin" aria-hidden="true" /><span><b>Making a {mood} piece</b> · {c.t.takeStatus}. It crossfades in when it is ready.</span></span>
      ) : (
        <>
          <span class="mg-say"><b>No {mood} music here.</b> The other music plays.</span>
          <button class="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>Add {mood} music{n ? <small> · {n} free</small> : null}</button>
          <button class="lnk" onClick={() => c.dismissMoodGap()}>Not now</button>
        </>
      )}
      {open && !c.t.takeStatus && (
        <div class="pb-sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div class="pb-sheet mg-sheet" role="dialog" aria-label={`Add ${mood} music`}>
            <div class="pb-sheet-h">
              <b>{mood} music for {sc.name} · {gap.state}</b>
              <button aria-label="Close" onClick={() => setOpen(false)}>✕</button>
            </div>
            {n > 0 && <h6>{mood} music you already have · free</h6>}
            {choices.map((ch) => (
              <div key={ch.asset.id} class="mg-row">
                <span class="nm" title={ch.asset.description || ch.asset.title}>
                  <b>{ch.asset.title}</b>
                  <small>{[mmss(ch.asset.duration_ms), ch.asset.tags?.includes(`state:${gap.state}`) ? `made for ${gap.state}` : "", ch.where === "browser" ? "in this browser" : "server library"].filter(Boolean).join(" · ")}</small>
                </span>
                <button class="btn" disabled={!!busy} onClick={() => void use(ch)}>{busy === ch.asset.id ? (ch.where === "library" ? "Downloading…" : "Adding…") : "Use"}</button>
              </div>
            ))}
            {server === null && !local.length && <p class="muted">Looking in the library…</p>}
            {server !== null && !n && <p class="muted">Nothing in your library is {mood} music yet.</p>}
            <div class="mg-gen">
              {n > 0 && <span class="muted">or</span>}
              <button class={`btn ${n ? "" : "pri"}`} disabled={!!busy} onClick={() => { setOpen(false); void newTake(c, adventureId); }}>Generate a new {mood} piece</button>
            </div>
            {err && <span class="err">{err}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
