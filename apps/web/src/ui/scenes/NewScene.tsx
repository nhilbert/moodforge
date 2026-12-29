// Left column while a scene is being created: start from a type (small skeleton), a copy, or empty.

import { useState } from "preact/hooks";
import { copyScene, emptyScene, type Scene } from "@moodforge/domain";
import { TYPES, fromType } from "./sceneTypes";

export function NewScene({ scenes, onCreate }: { scenes: Scene[]; onCreate: (s: Scene) => void }) {
  const [from, setFrom] = useState<"type" | "copy" | "empty">("type");
  const [name, setName] = useState("");
  return (
    <div class="sprops">
      <span class="hd5">Start from</span>
      <div class="mode seg3">
        {(["type", "copy", "empty"] as const).map((k) => (
          <button key={k} aria-pressed={from === k} class={from === k ? "on" : ""} onClick={() => setFrom(k)}>{{ type: "Type", copy: "Copy", empty: "Empty" }[k]}</button>
        ))}
      </div>
      {from === "type" && (
        <>
          <div class="types">
            {TYPES.map((t) => (
              <button key={t.name} class="tcard" onClick={() => onCreate(fromType(t))}>
                <b>{t.name}</b><span>{t.parts.length} parts · {t.pads.length} sounds</span>
              </button>
            ))}
          </div>
          <p class="muted">A type is a small skeleton. Everything in it can be changed; the parts are empty until you add sounds.</p>
        </>
      )}
      {from === "copy" && (
        scenes.length
          ? <div class="types">{scenes.map((s) => <button key={s.id} class="tcard" onClick={() => onCreate(copyScene(s))}><b>{s.name}</b><span>same files, own changes</span></button>)}</div>
          : <p class="muted">No scene to copy yet.</p>
      )}
      {from === "empty" && (
        <>
          <input type="text" placeholder="Name of the scene" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <button class="btn pri" onClick={() => onCreate(emptyScene(name.trim() || `Scene ${scenes.length + 1}`))}>Create scene</button>
        </>
      )}
    </div>
  );
}
