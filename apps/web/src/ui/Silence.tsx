// Silence in two stages, by key (Esc, Esc) and by tap. The first press fades everything out; while it
// fades, the same place holds "Stop now", so a double tap is a hard stop (as Esc twice), never a
// resume. Resume sits to its left. Shown on every screen while a session runs, so sound can always be
// stopped, whichever tab is open.

import { useEffect, useState } from "preact/hooks";
import type { LiveController } from "../live/controller";

const ICON = <svg class="ico" viewBox="0 0 24 24" aria-hidden="true" style="stroke-width:1.6"><path d="M4 9h4l5-4v14l-5-4H4z" /><path d="M17 9l5 6M22 9l-5 6" /></svg>;

export function SilenceControl({ c, onlyWhenStarted = false }: { c: LiveController; onlyWhenStarted?: boolean }) {
  const [, force] = useState(0);
  useEffect(() => c.subscribe(() => force((n) => n + 1)), [c]);
  if (onlyWhenStarted && !c.t.started) return null;
  // On the live screen the pause covers the screen with its own Continue.
  if (onlyWhenStarted && c.t.interrupted)
    return <button class="pill silence on btn" onClick={() => void c.recover()} title="The device paused the sound: bring it back">Paused · Continue</button>;
  if (c.t.silenced === 1)
    return (
      // The bar is right-aligned: "Stop now" comes last so it takes the Silence button's place.
      <span class="silence-st">
        <button class="lnk" onClick={() => void c.resumeFromSilence()} title="Bring the sound back">Resume</button>
        <button class="pill silence on btn" onClick={() => c.stopNow()} title="Stop everything now (Esc)">Stop now</button>
      </span>
    );
  if (c.t.silenced === 2)
    return <button class="pill silence on btn" onClick={() => void c.resumeFromSilence()} title="Bring sound back">Stopped · Resume</button>;
  return (
    <button class="ic silence" onClick={() => c.silence()} aria-label="Silence: fade everything out (Esc); press again to stop">
      {ICON}<span class="tip" aria-hidden="true">Silence · Esc</span>
    </button>
  );
}
