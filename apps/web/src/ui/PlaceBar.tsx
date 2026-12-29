// Places (scenes) at the bottom of the live screen: a strip in the adventure's order, the current
// one highlighted and kept in view, ways from here marked →. ◀ ▶ step through the order; "All
// places" opens a sheet with the ways from here first, then every place numbered.

import { useEffect, useRef, useState } from "preact/hooks";
import type { LiveController } from "../live/controller";

export function PlaceBar({ c }: { c: LiveController }) {
  const [sheet, setSheet] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const idx = c.scenes.findIndex((x) => x.id === c.s.sceneId);
  const routes = new Set(c.scenes[idx]?.routes ?? []);
  const go = (i: number) => { const x = c.scenes[i]; if (x) void c.setScene(x.id); };

  // Keep the current place in view when it changes.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>(".pb-place.on")?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [idx]);

  const label = (i: number) => (i === idx ? "Now" : routes.has(c.scenes[i].id) ? "Way from here" : !routes.size && i === idx + 1 ? "Next · Space" : `${i + 1}`);

  return (
    <div class="placebar">
      <button class="pb-step" aria-label="Previous place" disabled={idx <= 0} onClick={() => go(idx - 1)}>◀</button>
      <div class="pb-strip" ref={strip} role="tablist" aria-label="Places">
        {c.scenes.map((x, i) => (
          <button key={x.id} role="tab" aria-selected={i === idx} class={`pb-place ${i === idx ? "on" : ""} ${routes.has(x.id) ? "way" : ""}`} onClick={() => go(i)}>
            <span>{label(i)}</span><b>{x.name}{routes.has(x.id) ? " →" : ""}</b>
          </button>
        ))}
      </div>
      <button class="pb-step" aria-label="Next place" disabled={idx >= c.scenes.length - 1} onClick={() => go(idx + 1)}>▶</button>
      <button class="pb-all" aria-label="All places" aria-haspopup="dialog" aria-expanded={sheet} onClick={() => setSheet(true)} title="All places">☰<span> All places</span></button>
      {sheet && <PlaceSheet c={c} idx={idx} routes={routes} close={() => setSheet(false)} go={(i) => { setSheet(false); go(i); }} />}
    </div>
  );
}

function PlaceSheet({ c, idx, routes, close, go }: { c: LiveController; idx: number; routes: Set<string>; close: () => void; go: (i: number) => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, []);
  const ways = c.scenes.map((x, i) => ({ x, i })).filter(({ x }) => routes.has(x.id));
  const item = ({ x, i }: { x: (typeof c.scenes)[number]; i: number }) => (
    <button key={x.id} class={i === idx ? "on" : ""} onClick={() => go(i)}>
      <span class="n">{i + 1}</span><b>{x.name}</b>{i === idx && <small>now</small>}{x.summary && <em>{x.summary}</em>}
    </button>
  );
  return (
    <div class="pb-sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="pb-sheet" role="dialog" aria-label="All places">
        <div class="pb-sheet-h"><b>Places</b><button aria-label="Close" onClick={close}>✕</button></div>
        {ways.length > 0 && <><h6>Ways from here</h6>{ways.map(item)}</>}
        <h6>All places</h6>
        {c.scenes.map((x, i) => item({ x, i }))}
      </div>
    </div>
  );
}
