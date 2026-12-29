// The selected scene: its name, short line and mood for the left column (SceneProps), and the middle
// column laid out like a planned place (SceneView): music for three states, ambience backgrounds made
// of parts, sounds 1–8. Empty places say what plays instead. A click on a line selects it for the
// right column (Detail.tsx); music files can be dropped onto Normal, Fight or Success.

import { DEFAULT_MOODS, GAME_STATES, SPOT_INTERVAL, moveItem, newId, type Asset, type GameState, type Scene } from "@moodforge/domain";
import { DraftInput } from "../Draft";
import { DropZone } from "../FileDrop";
import { length } from "../format";
import { padIcon } from "../icons";
import { LAYER_COLOR, STATE_LABEL } from "../labels";
import { GRIP, useReorder } from "../reorder";
import { putBackground } from "../undo";
import type { Ctx, Sel } from "./ctx";
import { MUSIC_KINDS, addMusic, musicIn, musicKind } from "./music";

export function SceneProps({ sc, edit, onRemove }: { sc: Scene; edit: Ctx["edit"]; onRemove: () => void }) {
  return (
    <div class="sprops">
      <label class="hd5" for="scname">Name</label>
      <DraftInput id="scname" class="big" type="text" value={sc.name} onCommit={(v) => edit((s) => { s.name = v; })} />
      <label class="hd5" for="scsum">Short line</label>
      <DraftInput id="scsum" type="text" value={sc.summary} placeholder="e.g. Harbour tavern, evening" onCommit={(v) => edit((s) => { s.summary = v; })} />
      <span class="hd5">Mood when the scene opens</span>
      <div class="moods">
        {Object.entries(DEFAULT_MOODS).map(([m, col]) => (
          <button key={m} aria-pressed={sc.default_mood === m} class={sc.default_mood === m ? "on" : ""} style={{ "--mc": col }} onClick={() => edit((s) => { s.default_mood = m; })}>{m}</button>
        ))}
      </div>
      <div class="inl">
        <span class="sp" />
        <button class="btn del" onClick={onRemove}>Remove scene</button>
      </div>
    </div>
  );
}

// ---------- middle column: the scene ----------

export function SceneView({ c, index, count }: { c: Ctx; index: number; count: number }) {
  const { sc, lib, sel, setSel } = c;
  const is = (s: Sel) => JSON.stringify(s) === JSON.stringify(sel);
  const title = (id: string) => lib.get(id)?.title ?? "(file missing in this browser)";
  const assetsOf = (ids: string[]) => ids.map((id) => lib.get(id)).filter((a): a is Asset => !!a);
  const normalEmpty = !sc.slots.find((s) => s.state === "normal")?.pins.length;

  return (
    <div class="col plan" data-tour="scenes">
      <div class="phead">
        <span class="hd5">Scene {index + 1} of {count}</span>
        <h2>{sc.name || "Untitled scene"}</h2>
        {sc.summary && <p class="psum">{sc.summary}</p>}
      </div>

      <div class="sect" style={{ "--lc": LAYER_COLOR.music }}>
        <h3>Music</h3>
        {GAME_STATES.map((st) => {
          const slot = sc.slots.find((x) => x.state === st)!;
          return (
            <DropZone key={st} armed={c.dragging} onFiles={(f) => void c.files(f, musicKind(st), { name: `“${STATE_LABEL[st]} music”`, has: musicIn(sc, st), only: MUSIC_KINDS }).then((a) => addMusic(c, st, a))}>
              <div class="grp">{STATE_LABEL[st]}
                {slot.pins.length > 1 && (
                  <span class="mode" role="group" aria-label={`${STATE_LABEL[st]} order`}>
                    {(["shuffle", "sequence"] as const).map((m) => (
                      <button key={m} aria-pressed={slot.mode === m} class={slot.mode === m ? "on" : ""} onClick={() => { void c.edit((s) => { s.slots.find((x) => x.state === st)!.mode = m; }); c.plan(st, { mode: m, ...(m === "sequence" ? { order: assetsOf(slot.pins) } : {}) }); }}>{m === "shuffle" ? "shuffle" : "in order"}</button>
                    ))}
                  </span>
                )}
              </div>
              {st === "fight" && slot.opener && (
                <Line sel={is({ k: "opener" })} onSel={() => setSel({ k: "opener" })} name={title(slot.opener)} tags={["opener, once at fight start"]} chip="Ready" />
              )}
              <SlotTracks c={c} st={st} pins={slot.pins} ordered={slot.mode === "sequence"} />
              {!slot.pins.length && (
                <div class="none">{st === "normal" ? "No music of its own: only the ambience plays." : normalEmpty ? `Nothing of its own, and no normal music: ${STATE_LABEL[st]} stays quiet.` : `Nothing of its own: the normal music keeps playing.`}</div>
              )}
              <button class={`addl ${is({ k: "add-music", state: st }) ? "on" : ""}`} onClick={() => setSel({ k: "add-music", state: st })}>
                + {slot.pins.length ? "Add music" : st === "normal" ? "Add music" : `Add own ${st} music`}
              </button>
              {c.dragging && <span class="drophint">Drop here for the {st} music</span>}
            </DropZone>
          );
        })}
      </div>

      <div class="sect" style={{ "--lc": LAYER_COLOR.ambience }}>
        <h3>Ambience</h3>
        {sc.soundscapes.map((b, j) => (
          <div key={b.id}>
            <div class="grp">
              <DraftInput class="bedname" type="text" value={b.name} aria-label="Background name" onCommit={(v) => c.edit((s) => { const x = s.soundscapes.find((y) => y.id === b.id); if (x) x.name = v; })} />
              <small>{j === 0 ? "plays when the scene opens" : "another background, one click away in play"}</small>
              {j > 0 && <button class="lnk" aria-label={`Remove the background ${b.name}`} onClick={() => void c.takeOut(`the background “${b.name}”`,
                (s) => { s.soundscapes = s.soundscapes.filter((x) => x.id !== b.id); }, (s) => putBackground(s, structuredClone(b), j))}>remove</button>}
            </div>
            {b.elements.map((el) => (
              <Line key={el.id} sel={is({ k: "part", bed: b.id, el: el.id })} onSel={() => setSel({ k: "part", bed: b.id, el: el.id })} name={el.label}
                tags={[el.type === "continuous" ? "continuous" : `every ${el.interval_s?.[0] ?? SPOT_INTERVAL[0]}–${el.interval_s?.[1] ?? SPOT_INTERVAL[1]} s`, el.default_on ? "" : "starts off", el.assets.length > 1 ? `${el.assets.length} takes` : ""]}
                chip={el.assets.length ? "Ready" : "Empty"} />
            ))}
            {!b.elements.length && <div class="none">No parts yet. A background is made of parts you can switch on and off in play.</div>}
            <button class={`addl ${is({ k: "add-part", bed: b.id }) ? "on" : ""}`} onClick={() => setSel({ k: "add-part", bed: b.id })}>+ Add a part</button>
          </div>
        ))}
        <button class="addl wide" onClick={() => {
          const id = newId();
          void c.edit((s) => { s.soundscapes.push({ id, name: `Background ${s.soundscapes.length + 1}`, elements: [] }); }).then(() => setSel({ k: "add-part", bed: id }));
        }}>+ Add another background (a second room, night, rain)</button>
      </div>

      <div class="sect" style={{ "--lc": LAYER_COLOR.fx, paddingBottom: "16px" }}>
        <h3>Sounds · keys 1–8</h3>
        <div class="tiles">
          {sc.pads.map((p) => {
            const I = padIcon(p.label, p.icon);
            const ready = !!p.asset_id && !!lib.get(p.asset_id);
            return (
              <button key={p.key} class={`tile ${ready ? "" : "empty"} ${is({ k: "pad", key: p.key }) ? "on" : ""}`} onClick={() => setSel({ k: "pad", key: p.key })}>
                <span class="tk"><kbd>{p.key}</kbd>{ready && <I size={16} aria-hidden />}</span>
                <b>{p.label || (ready ? lib.get(p.asset_id)!.title : "+ Add a sound")}</b>
                <small>{ready ? "Ready" : p.label ? "Empty" : "empty"}</small>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * The tracks of one state's music. Each can be dragged into a new order (or moved with ↑ ↓ on its
 * grip); order counts only when the music plays in order, so a dragged shuffle list plays in order.
 */
function SlotTracks({ c, st, pins, ordered }: { c: Ctx; st: GameState; pins: string[]; ordered: boolean }) {
  const { lib, sel, setSel } = c;
  const r = useReorder(pins, (from, to) => {
    const next = moveItem(pins, from, to);
    void c.edit((s) => { const x = s.slots.find((y) => y.state === st)!; x.pins = next; x.mode = "sequence"; });
    c.plan(st, { order: next.map((id) => lib.get(id)).filter((a): a is Asset => !!a), mode: "sequence" });
  });
  const is = (s: Sel) => JSON.stringify(s) === JSON.stringify(sel);
  return (
    <div data-rows style={{ display: "contents" }}>
      {r.shown.map((id, k) => {
        const a = lib.get(id);
        const name = a?.title ?? "(file missing in this browser)";
        return (
          <Line key={id} sel={is({ k: "track", state: st, id })} onSel={() => setSel({ k: "track", state: st, id })} name={name}
            tags={[a?.moods?.[0] ?? "", a?.vocals && a.vocals !== "none" ? (a.vocals === "wordless" ? "wordless choir" : "lyrics") : "", length(a?.duration_ms)]}
            chip={a ? "Ready" : "Missing"}
            order={pins.length > 1 ? { n: ordered ? k + 1 : undefined, grip: r.handle(k, name), drag: r.dragging === k } : undefined} />
        );
      })}
    </div>
  );
}

function Line({ name, tags, chip, sel, onSel, order }: {
  name: string; tags: string[]; chip: "Ready" | "Empty" | "Missing"; sel: boolean; onSel: () => void;
  /** Position in a playlist that plays in order (n), and the grip that drags the track. */
  order?: { n?: number; grip: Record<string, unknown>; drag: boolean };
}) {
  return (
    <div data-row class={`it ${sel ? "sel" : ""} ${order ? "ord" : ""} ${order?.drag ? "drag" : ""}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) onSel(); }}>
      <button class="n" aria-pressed={sel} onClick={onSel}>{order?.n && <b class="ordn">{order.n}.</b>} {name} {tags.filter(Boolean).map((t) => <em key={t}>{t}</em>)}</button>
      {order && (
        <span class="mv"><button class="grip" {...order.grip}>{GRIP}</button></span>
      )}
      <span class={`st ${chip === "Ready" ? "lib" : chip === "Missing" ? "fail" : "dem"}`}>{chip}</span>
    </div>
  );
}
