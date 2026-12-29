// The panel of a row that puts its file into a scene: as music for a state, into a background, or
// onto a sound key, whichever fits its kind.

import { useState } from "preact/hooks";
import { GAME_STATES, type GameState, type ScenePlace } from "@moodforge/domain";
import type { Setup } from "../../store/db";
import { groupOf, type Entry } from "../../store/libraryView";

export function AddToScene({ e, setup, defaultState, onAdd, onError }: {
  e: Entry; setup: Setup; defaultState?: GameState;
  onAdd: (sceneId: string, t: ScenePlace) => Promise<void>; onError: (x: unknown) => void;
}) {
  const g = groupOf(e.a.kind);
  const [sceneId, setSceneId] = useState(setup.scenes[0]?.id ?? "");
  const [state, setState] = useState<GameState>(defaultState ?? "normal");
  const sc = setup.scenes.find((s) => s.id === sceneId);
  const [bed, setBed] = useState("");
  const [busy, setBusy] = useState(false);
  if (!setup.scenes.length) return <div class="lib-edit"><p class="muted">No scenes yet. Make one on the Scenes tab first.</p></div>;
  const target: ScenePlace = g === "music" ? { state } : g === "ambience" ? { bed: bed || sc?.soundscapes[0]?.id || "" } : { pads: true };
  return (
    <div class="lib-edit lib-add">
      <label><span>Scene</span>
        <select value={sceneId} onChange={(x) => { setSceneId((x.target as HTMLSelectElement).value); setBed(""); }}>
          {setup.scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      {g === "music" && (
        <label><span>As music for</span>
          <select value={state} onChange={(x) => setState((x.target as HTMLSelectElement).value as GameState)}>
            {GAME_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      )}
      {g === "ambience" && (sc?.soundscapes.length ?? 0) > 1 && (
        <label><span>Background</span>
          <select value={bed || sc?.soundscapes[0]?.id} onChange={(x) => setBed((x.target as HTMLSelectElement).value)}>
            {sc!.soundscapes.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {g === "fx" && <span class="muted small">Goes onto the first free key, else to the end of the sound list.</span>}
      <button class="btn pri" disabled={busy || !sc} onClick={async () => {
        setBusy(true);
        try { await onAdd(sceneId, target); } catch (x) { onError(x); } finally { setBusy(false); }
      }}>{busy ? (e.local ? "Adding…" : "Downloading…") : e.local ? "Add" : "Download and add"}</button>
    </div>
  );
}
