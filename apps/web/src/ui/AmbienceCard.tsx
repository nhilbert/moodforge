// The live screen's ambience card: which background plays, its parts (switch and level), and at the
// bottom the same Finder as the Sounds panel ("Add a part" with proposals and a search).

import { useEffect, useRef, useState } from "preact/hooks";
import { everyText, SPOT_INTERVAL, type AmbienceElement, type Scene } from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { useBack } from "./back";
import { Finder } from "./Finder";

export function AmbienceCard({ c, adventureId, searchId }: { c: LiveController; adventureId?: string; searchId: string }) {
  const sc = c.current!;
  const scape = c.soundscape();
  const [picker, setPicker] = useState(false);

  return (
    <div class="card amb">
      <div class="amb-head">
        <span class="amb-tag">Ambience</span>
        <div class="amb-pick">
          <button class="amb-cur" aria-haspopup="menu" aria-expanded={picker} onClick={() => setPicker(!picker)} title="Switch the whole background">
            {scape?.name ?? "No background"}{c.s.scapeSceneId && c.s.scapeSceneId !== sc.id && <small> from {c.scene(c.s.scapeSceneId)?.name}</small>} ▾
          </button>
          {picker && <BackgroundMenu c={c} sc={sc} close={() => setPicker(false)} />}
        </div>
        {c.partsChanged && <button class="lnk" onClick={() => c.resetParts()} title="Switches and levels back to what the scene says (yours last for this session)">Reset</button>}
        <span class="amb-count">{scape ? `${scape.elements.filter((e) => c.elementOn(e)).length} of ${scape.elements.length} on` : ""}</span>
      </div>

      <div class="els">
        {scape?.elements.map((e) => <PartRow key={e.id} c={c} e={e} />)}
        {!scape?.elements.length && <p class="foot">No parts in this background. Add one below.</p>}
      </div>

      <Finder c={c} kind="ambience" adventureId={adventureId} inputId={searchId} placeholder={matchMedia("(pointer: coarse)").matches ? "Add a part, e.g. rain" : "Add a part, e.g. rain (A)"} />
    </div>
  );
}

/** One part: switch, name, how it plays, level. */
function PartRow({ c, e }: { c: LiveController; e: AmbienceElement }) {
  const on = c.elementOn(e);
  const now = Date.now();
  const next = c.engineRef?.spotNextAt(e.id) ?? 0;
  const pinged = now - (c.t.pinged[e.id] ?? 0) < 700;
  const kd = on && c.engineRef?.partMissing(e.id) ? "file missing" : e.type === "continuous" ? "continuous"
    : `${everyText(e.interval_s ?? SPOT_INTERVAL)}${on && next > now ? ` · next ${Math.ceil((next - now) / 1000)} s` : ""}`;
  return (
    <div class={`el ${on ? "" : "off"} ${pinged ? "ping" : ""}`}>
      <button class={`sw ${on ? "on" : ""}`} onClick={() => void c.toggleElement(e.id)} role="switch" aria-checked={on} aria-label={e.label} />
      <span class="nm">{e.label}</span>
      <span class="kd" title={kd === "file missing" ? "No file of this part can be played in this browser. It is tried again on its own." : undefined}>{kd}</span>
      <input type="range" min="0" max="100" value={Math.round(c.elementLevel(e) * 100)} aria-label={`${e.label} level`}
        onInput={(ev) => c.setElementLevel(e.id, +(ev.target as HTMLInputElement).value / 100)} />
    </div>
  );
}

/** Whole-background switch: this place first, then the ways from here, then everything else. */
function BackgroundMenu({ c, sc, close }: { c: LiveController; sc: Scene; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    setTimeout(() => document.addEventListener("click", h));
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("click", h); document.removeEventListener("keydown", k); };
  }, []);
  useBack(true, close);
  const routes = new Set(sc.routes ?? []);
  const groups: [string, Scene[]][] = [
    ["This place", [sc]],
    ["Ways from here", c.scenes.filter((x) => routes.has(x.id))],
    ["Other places", c.scenes.filter((x) => x.id !== sc.id && !routes.has(x.id))],
  ];
  const cur = c.s.soundscapeId ?? c.soundscape()?.id;
  return (
    <div class="amb-menu" data-overlay role="group" aria-label="Backgrounds" ref={ref}>
      {groups.filter(([, list]) => list.some((x) => x.soundscapes.length)).map(([title, list]) => (
        <div key={title}>
          <h6>{title}</h6>
          {list.flatMap((scene) => scene.soundscapes.map((b) => (
            <button key={b.id} aria-current={b.id === cur ? "true" : undefined} class={b.id === cur ? "on" : ""} onClick={() => { close(); void c.switchSoundscape(scene.id, b.id); }}>
              {b.name}{scene.id !== sc.id && <small>{scene.name}</small>}
            </button>
          )))}
        </div>
      ))}
    </div>
  );
}
