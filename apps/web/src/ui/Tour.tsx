// The guided tour (help/tour.tsx has the steps): a card beside a highlighted part of the screen, one step at
// a time, moving between tabs where a step belongs to another one. It only shows; the app underneath cannot
// be clicked while it runs. It opens by itself on the first start and again from Help ("Take the tour").
// Esc ends it, ← → step through it, Enter presses the focused button. Silence stays within reach.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { useBack } from "./back";
import type { Screen } from "./Nav";
import { OverDialog } from "./Sheet";

export interface TourStep {
  /** The tab the step is about; the tour switches there first. */
  screen?: Screen;
  /** What to highlight (CSS selector). Of several the first that shows counts, in the order given. Without one the card stands in the middle. */
  target?: string | string[];
  title: string;
  body: ComponentChildren;
}

const DONE_KEY = "moodforge.tour.done";
export const tourSeen = () => { try { return localStorage.getItem(DONE_KEY) === "1"; } catch { return true; } };
const markSeen = () => { try { localStorage.setItem(DONE_KEY, "1"); } catch { /* private mode */ } };

/** Opens the tour from anywhere (Help page, Settings). */
export const startTour = () => window.dispatchEvent(new Event("moodforge:tour"));

type Box = { top: number; left: number; width: number; height: number };
const PAD = 6;

/** `all`: a target further down the list will do; before, only the first is looked for (its part of the tab may still load). */
function find(target: TourStep["target"], all: boolean): Element | null {
  const list = target === undefined ? [] : [target].flat();
  for (const s of all ? list : list.slice(0, 1)) { const el = visible(s); if (el) return el; }
  return null;
}

function visible(selector: string): Element | null {
  for (const el of document.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

export function Tour({ steps, onNav, onClose }: { steps: TourStep[]; onNav: (s: Screen) => void; onClose: () => void }) {
  const [i, setI] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [card, setCard] = useState<{ top: number; left: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const step = steps[i];
  const last = i === steps.length - 1;

  const close = () => { markSeen(); onClose(); };
  // The tour changes the tabs on its own; Back ends it.
  useBack(true, close);
  const next = () => (last ? close() : setI(i + 1));
  const back = () => setI(Math.max(0, i - 1));

  // Switch tab, then wait for the target to appear (a tab renders on the next frame, some parts load later).
  useEffect(() => {
    if (step.screen) onNav(step.screen);
    setBox(null);
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      const el = find(step.target, tries >= 6);
      if (el) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        const r = el.getBoundingClientRect();
        setBox({ top: r.top - PAD, left: r.left - PAD, width: r.width + 2 * PAD, height: r.height + 2 * PAD });
      } else if (step.target && tries++ < 15) timer = setTimeout(look, 100);
      else setBox(null);
    };
    timer = setTimeout(look, 60);
    return () => clearTimeout(timer);
  }, [i]);

  // Follow the target when the window changes size.
  useEffect(() => {
    const again = () => {
      const el = find(step.target, true);
      if (!el) return;
      const r = el.getBoundingClientRect();
      setBox({ top: r.top - PAD, left: r.left - PAD, width: r.width + 2 * PAD, height: r.height + 2 * PAD });
    };
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, [i]);

  // The card goes below the target, or above it when there is no room, kept inside the window.
  useLayoutEffect(() => {
    const c = cardRef.current;
    if (!c) return;
    const w = c.offsetWidth, h = c.offsetHeight, vw = window.innerWidth, vh = window.innerHeight, gap = 12;
    if (!box) { setCard({ top: Math.max(16, (vh - h) / 2), left: Math.max(16, (vw - w) / 2) }); return; }
    let top = box.top + box.height + gap;
    if (top + h > vh - 16) top = box.top - h - gap;
    if (top < 16) top = Math.min(vh - h - 16, Math.max(16, box.top + box.height / 2 - h / 2));
    const left = Math.min(vw - w - 16, Math.max(16, box.left + box.width / 2 - w / 2));
    setCard({ top, left });
  }, [box, i]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); close(); }
      else if (e.key === "Tab") {
        // Round the card's own buttons: the app behind it cannot be used while the tour runs.
        const all = [...(cardRef.current?.querySelectorAll<HTMLElement>("button, a[href]") ?? [])];
        const at = all.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      }
      // Enter presses the button that has the focus (Back, Skip); without one it goes on.
      else if (e.key === "ArrowRight" || (e.key === "Enter" && !(e.target as HTMLElement).closest?.("button"))) { e.preventDefault(); next(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); back(); }
      e.stopPropagation();
    };
    // Capture: the live screen's keys (Space, 1-8, Esc) must not act while the tour runs.
    document.addEventListener("keydown", k, true);
    return () => document.removeEventListener("keydown", k, true);
  }, [i]);

  useEffect(() => { cardRef.current?.querySelector<HTMLButtonElement>(".tour-next")?.focus(); }, [i, card === null]);

  return (
    <div class="tour" data-overlay>
      <OverDialog />
      {/* Catches clicks: the tour shows the app, it does not let it be used. */}
      <div class={`tour-block ${box ? "" : "dim"}`} />
      {box && <div class="tour-spot" style={{ top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, height: `${box.height}px` }} />}
      <div class="tour-card" ref={cardRef} role="dialog" aria-modal="true" aria-label={`Tour, step ${i + 1} of ${steps.length}: ${step.title}`}
        style={card ? { top: `${card.top}px`, left: `${card.left}px` } : { visibility: "hidden" }}>
        <div class="tour-h"><span class="tour-n">{i + 1} / {steps.length}</span><button class="tour-x" aria-label="End the tour" onClick={close}>✕</button></div>
        <h3>{step.title}</h3>
        <div class="tour-b">{step.body}</div>
        <div class="tour-acts">
          {i > 0 ? <button class="btn" onClick={back}>Back</button> : <button class="lnk" onClick={close}>Skip the tour</button>}
          <button class="btn pri tour-next" onClick={next}>{last ? "Done" : "Next"}</button>
        </div>
      </div>
    </div>
  );
}
