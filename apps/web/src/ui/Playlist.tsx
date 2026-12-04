// The playlist behind the music title on the live screen: the tracks that can play now (this
// scene's music for the current state, or the normal music it falls back to), which one plays,
// and a tap to play another. Opens as a sheet like the place list, so the screen keeps its layout.
// The tracks that fit the mood come first; below a divider, the others, which play only when no
// fitting track is left (live/controller.ts, choose). Both parts can be dragged into a new order:
// order counts only in a playlist that plays in order, so a shuffled one then plays in order.

import { useEffect } from "preact/hooks";
import { DEFAULT_MOODS, moveItem, placeWithin, type Asset } from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { planMusic } from "../store/planMusic";
import { GRIP, useReorder } from "./reorder";

const mmss = (ms?: number) => { if (!ms) return ""; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const STATE = { normal: "Normal", fight: "Fight", success: "Success" } as const;

export function Playlist({ c, close, adventureId }: { c: LiveController; close: () => void; adventureId?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [close]);
  const sc = c.current;
  const pl = c.playlist();
  const mood = c.s.mood;
  const fits = (id: string) => !!c.lib.get(id)?.moods?.includes(mood);
  const fit = pl.ids.filter(fits);
  const other = pl.ids.filter((id) => !fits(id));
  const usable = fit.some((id) => !pl.skipped.has(id));

  const save = (part: string[], from: number, to: number) => {
    const all = sc?.slots.find((x) => x.state === pl.state)?.pins;
    if (!sc || !all) return;
    const moved = moveItem(part, from, to);
    const pins = placeWithin(all, moved, part[from]);
    void c.reorderPlaylist(pins).then((st) => {
      if (!st) return;
      const order = pins.map((id) => c.lib.get(id)).filter((a): a is Asset => !!a);
      void planMusic(c.lib, adventureId, sc.id, st, { order, mode: "sequence" }).catch(() => c.toast("Saved here, but the adventure plan could not be updated"));
    });
  };
  const top = useReorder(fit, (f, t) => save(fit, f, t));
  const rest = useReorder(other, (f, t) => save(other, f, t));
  if (!sc) return null;

  const row = (r: ReturnType<typeof useReorder<string>>, id: string, k: number) => {
    const a = c.lib.get(id);
    const on = id === c.t.nowPlaying;
    const m = a?.moods?.[0];
    const name = a?.title ?? "track";
    return (
      <div key={id} data-row class={`pl-row ${on ? "on" : ""} ${r.dragging === k ? "drag" : ""}`}>
        <button class="pl-play" aria-current={on ? "true" : undefined} disabled={!a}
          onClick={() => { close(); if (!on) void c.playTrack(id); }} title={on ? "Playing now" : "Play this now"}>
          <span class="n">{on ? "▶" : pl.mode === "sequence" ? k + 1 : ""}</span>
          <b>{a?.title ?? "(file missing in this browser)"}</b>
          <small>{mmss(a?.duration_ms)}</small>
          <em>
            {m && <span class="pl-mood" style={{ color: DEFAULT_MOODS[m] }}>{a!.moods!.join(" · ")}</span>}
            {[on ? "playing now" : "", a?.vocals && a.vocals !== "none" ? (a.vocals === "wordless" ? "wordless choir" : "lyrics") : "", pl.skipped.has(id) ? "set aside with 👎 for this session" : ""].filter(Boolean).map((t) => <span key={t}> · {t}</span>)}
          </em>
        </button>
        {pl.ids.length > 1 && <button class="pl-grip" {...r.handle(k, name)}>{GRIP}</button>}
      </div>
    );
  };

  return (
    <div class="pb-sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="pb-sheet pl-sheet" role="dialog" aria-label="Playlist" style={{ "--mood": DEFAULT_MOODS[mood] }}>
        <div class="pb-sheet-h">
          <b>{STATE[pl.state]} music · {sc.name}</b>
          <button aria-label="Close" onClick={close}>✕</button>
        </div>
        <h6>
          {pl.mode === "sequence" ? "plays in order" : "shuffle"}
          {pl.state !== c.s.state ? ` · no ${c.s.state} music here, so the normal music plays` : ""}
        </h6>
        {fit.length > 0 && (
          <>
            <h6 class="pl-part"><span class="mdot" style={{ background: DEFAULT_MOODS[mood] }} />{mood} · {fit.length} track{fit.length === 1 ? "" : "s"}</h6>
            <div data-rows class="pl-rows">{top.shown.map((id, k) => row(top, id, k))}</div>
          </>
        )}
        {other.length > 0 && (
          <>
            <h6 class="pl-part pl-other">
              {fit.length ? `Not ${mood}` : `No ${mood} music here`} · {usable ? "plays when no " + mood + " track is left" : "plays now"}
            </h6>
            <div data-rows class="pl-rows">{rest.shown.map((id, k) => row(rest, id, k))}</div>
          </>
        )}
        {!pl.ids.length && <p class="muted">No music in this playlist. Add some on the Scenes page, or with + on the music row.</p>}
      </div>
    </div>
  );
}
