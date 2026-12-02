// The playlist behind the music title on the live screen: the tracks that can play now (this
// scene's music for the current state, or the normal music it falls back to), which one plays,
// and a tap to play another. Opens as a sheet like the place list, so the screen keeps its layout.

import { useEffect } from "preact/hooks";
import { DEFAULT_MOODS } from "@moodforge/domain";
import type { LiveController } from "../live/controller";

const mmss = (ms?: number) => { if (!ms) return ""; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const STATE = { normal: "Normal", fight: "Fight", success: "Success" } as const;

export function Playlist({ c, close }: { c: LiveController; close: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [close]);
  const sc = c.current;
  if (!sc) return null;
  const pl = c.playlist();
  const now = c.t.nowPlaying;
  const fallback = pl.state !== c.s.state;
  return (
    <div class="pb-sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="pb-sheet pl-sheet" role="dialog" aria-label="Playlist">
        <div class="pb-sheet-h">
          <b>{STATE[pl.state]} music · {sc.name}</b>
          <button aria-label="Close" onClick={close}>✕</button>
        </div>
        <h6>
          {pl.ids.length} track{pl.ids.length === 1 ? "" : "s"} · {pl.mode === "sequence" ? "plays in order" : `shuffle, ${c.s.mood} first`}
          {fallback ? ` · no ${c.s.state} music here, so the normal music plays` : ""}
        </h6>
        {pl.ids.map((id, k) => {
          const a = c.lib.get(id);
          const on = id === now;
          const mood = a?.moods?.[0];
          return (
            <button key={id} class={on ? "on" : ""} aria-current={on ? "true" : undefined} disabled={!a}
              onClick={() => { close(); if (!on) void c.playTrack(id); }} title={on ? "Playing now" : "Play this now"}>
              <span class="n">{on ? "▶" : pl.mode === "sequence" ? k + 1 : ""}</span>
              <b>{a?.title ?? "(file missing in this browser)"}</b>
              <small>{mmss(a?.duration_ms)}</small>
              <em>
                {mood && <span class="pl-mood" style={{ color: DEFAULT_MOODS[mood] }}>{mood}</span>}
                {[on ? "playing now" : "", a?.vocals && a.vocals !== "none" ? (a.vocals === "wordless" ? "wordless choir" : "lyrics") : "", pl.skipped.has(id) ? "set aside with 👎 for this session" : ""].filter(Boolean).map((t) => <span key={t}> · {t}</span>)}
              </em>
            </button>
          );
        })}
        {!pl.ids.length && <p class="muted">No music in this playlist. Add some on the Scenes page, or with + on the music row.</p>}
      </div>
    </div>
  );
}
