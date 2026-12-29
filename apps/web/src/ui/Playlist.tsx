// The playlist behind the music title on the live screen: the tracks that can play now (this
// scene's music for the current state, or the normal music it falls back to), which one plays,
// and a tap to play another. Opens as a sheet like the place list, so the screen keeps its layout.
// The tracks that fit the mood come first; below a divider, the others, which play only when no
// fitting track is left (live/controller.ts, choose). Tracks can be dragged:
// - across the divider: into the mood's part tags the track with the mood, out of it takes the tag
//   off (the track's own label, as in Scenes and the Library, so it holds in every scene);
// - within a part: a new order. Order counts only in a playlist that plays in order, so a shuffled
//   one then plays in order. A drag across the divider leaves a shuffled playlist shuffled.

import { useEffect } from "preact/hooks";
import { DEFAULT_MOODS, moveItem, placeWithin, type Asset } from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { planMusic } from "../store/planMusic";
import { labelServerCopy } from "../store/server";
import { GRIP, useReorder } from "./reorder";

const mmss = (ms?: number) => { if (!ms) return ""; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const STATE = { normal: "Normal", fight: "Fight", success: "Success" } as const;

/** The divider's place in the dragged list. */
const DIV = "\u0000divider";

export function Playlist({ c, close, adventureId, online }: { c: LiveController; close: () => void; adventureId?: string; online?: boolean }) {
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
  const items = [...fit, DIV, ...pl.ids.filter((id) => !fits(id))];

  const order = (pins: string[]) => {
    if (!sc) return;
    void c.reorderPlaylist(pins).then((st) => {
      if (!st) return;
      const list = pins.map((id) => c.lib.get(id)).filter((a): a is Asset => !!a);
      void planMusic(c.lib, adventureId, sc.id, st, { order: list, mode: "sequence" }).catch(() => c.toast("Saved here, but the adventure plan could not be updated", "error"));
    });
  };
  const r = useReorder(items, (from, to) => {
    const id = items[from];
    const all = sc?.slots.find((x) => x.state === pl.state)?.pins;
    if (!all || id === DIV) return;
    const moved = moveItem(items, from, to);
    const d = moved.indexOf(DIV);
    const into = moved.indexOf(id) < d;
    const part = into ? moved.slice(0, d) : moved.slice(d + 1);
    if (into === fits(id)) { order(placeWithin(all, part, id)); return; }
    // Across the divider: the track's mood label changes, here and in the server library.
    void c.tagMood(id, mood, into).then((a) => {
      if (pl.mode === "sequence") order(placeWithin(all, part, id));
      if (a?.sha256 && online) void labelServerCopy(a.sha256, { moods: a.moods }).catch(() => c.toast("Changed in this browser, but the server library could not be updated", "error"));
    });
  });
  if (!sc) return null;
  const cut = r.shown.indexOf(DIV);
  const usable = r.shown.slice(0, cut).some((id) => !pl.skipped.has(id));

  const row = (id: string, k: number) => {
    if (id === DIV) {
      return (
        <h6 key={DIV} data-row class="pl-part pl-other">
          {cut === r.shown.length - 1 ? `Drag a track below this line to take it out of the ${mood} music`
            : `Not ${mood} · ${usable ? `plays when no ${mood} track is left` : "plays now"} · drag up to make it ${mood} music`}
        </h6>
      );
    }
    const a = c.lib.get(id);
    const on = id === c.t.nowPlaying;
    const name = a?.title ?? "track";
    return (
      <div key={id} data-row class={`pl-row ${on ? "on" : ""} ${r.dragging === k ? "drag" : ""} ${pl.skipped.has(id) ? "aside" : ""}`}>
        <button class="pl-play" aria-current={on ? "true" : undefined} disabled={!a}
          onClick={() => { close(); if (!on) void c.playTrack(id); }} title={on ? "Playing now" : "Play this now"}>
          <span class="n">{on ? "▶" : pl.mode === "sequence" ? (k < cut ? k + 1 : k - cut) : ""}</span>
          <b>{a?.title ?? "(file missing in this browser)"}</b>
          <small>{mmss(a?.duration_ms)}</small>
          <em>
            {(a?.moods ?? []).map((m, i) => <span key={m} class="pl-mood" style={{ "--mc": DEFAULT_MOODS[m] }}>{i ? " · " : ""}{m}</span>)}
            {[on ? "playing now" : "", a?.vocals && a.vocals !== "none" ? (a.vocals === "wordless" ? "wordless choir" : "lyrics") : "", pl.skipped.has(id) ? "set aside with 👎" : ""].filter(Boolean).map((t) => <span key={t}> · {t}</span>)}
          </em>
        </button>
        {pl.skipped.has(id) && <button class="pl-back" onClick={() => void c.bringBack(id)} title="Plays in this scene again">Bring back</button>}
        <button class="pl-grip" {...r.handle(k, name)}>{GRIP}</button>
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
        {pl.ids.length > 0 && (
          <>
            <h6 class="pl-part"><span class="mdot" style={{ background: DEFAULT_MOODS[mood] }} />{mood} · {cut} track{cut === 1 ? "" : "s"}</h6>
            <div data-rows class="pl-rows">
              {cut === 0 && <p class="pl-empty">No {mood} music here yet. Drag a track up here to make it {mood} music.</p>}
              {r.shown.map(row)}
            </div>
          </>
        )}
        {!pl.ids.length && <p class="muted">No music in this playlist. Add some on the Scenes tab, or with + on the music row.</p>}
      </div>
    </div>
  );
}
