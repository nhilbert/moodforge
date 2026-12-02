// The notice on the live screen when the game master picks a mood that none of this scene's music
// for the current state is tagged with. It offers music already made in that mood first (this
// browser's library, then the server's), at no cost; "Generate new" makes a fresh piece (NewTake).
// There is no ▶ preview here: in play it would sound at the table. "Use" crossfades a track in, and
// 👎 on the music row takes it out of the scene again.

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
      void planMusic(c.lib, adventureId, at.sceneId, at.state, { add: [a] }).catch(() => c.toast("It plays here, but the adventure plan could not be updated"));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <div class="moodgap" role="status" style={{ "--mc": DEFAULT_MOODS[mood] ?? "var(--c-music)" }}>
      {c.t.takeStatus ? (
        <span class="working"><span class="spin" aria-hidden="true" /><b>Making a {mood} piece</b> · {c.t.takeStatus}. The closest fit plays meanwhile; the new piece crossfades in when it is ready.</span>
      ) : (
        <>
          <div class="mg-h">
            <span><b>No {mood} music</b> in {sc.name} ({gap.state}). The closest fit plays meanwhile.</span>
            <button class="lnk" onClick={() => c.dismissMoodGap()}>Not now</button>
          </div>
          {choices.length > 0 && (
            <div class="mg-list">
              <span class="mg-l">{mood} music you already have · free</span>
              {choices.map((ch) => (
                <div key={ch.asset.id} class="mg-row">
                  <span class="nm" title={ch.asset.description || ch.asset.title}>
                    <b>{ch.asset.title}</b>
                    <small>{[mmss(ch.asset.duration_ms), ch.asset.tags?.includes(`state:${gap.state}`) ? `made for ${gap.state}` : "", ch.where === "browser" ? "in this browser" : "server library"].filter(Boolean).join(" · ")}</small>
                  </span>
                  <button class="btn" disabled={!!busy} onClick={() => void use(ch)}>{busy === ch.asset.id ? (ch.where === "library" ? "Downloading…" : "Adding…") : "Use"}</button>
                </div>
              ))}
            </div>
          )}
          {server === null && !local.length && <span class="muted">Looking in the library…</span>}
          <div class="mg-gen">
            {choices.length > 0 && <span class="muted">or</span>}
            <button class={`btn ${choices.length ? "" : "pri"}`} disabled={!!busy} onClick={() => void newTake(c, adventureId)}>Generate a new {mood} piece</button>
          </div>
          {err && <span class="err">{err}</span>}
        </>
      )}
    </div>
  );
}
