// Right column for a selected music track or fight opener: name, facts, labels, listen, remove.

import { useEffect, useState } from "preact/hooks";
import { DEFAULT_MOODS, MUSIC_MOODS, type Asset, type GameState } from "@moodforge/domain";
import { labelServerCopy } from "../../store/server";
import { setupStore } from "../../store/setupStore";
import { EditableTitle } from "../EditableTitle";
import { length } from "../format";
import { STATE_LABEL, VOCALS, VOCALS_LABEL } from "../labels";
import { putTrack } from "../undo";
import type { Ctx } from "./ctx";

const moodTag = (m: string) => <span key={m} class="tagc" style={{ "--mc": DEFAULT_MOODS[m] ?? "var(--b-dim)" }}>{m}</span>;

export function TrackDetail({ c }: { c: Ctx }) {
  const sel = c.sel as { k: "track"; state: GameState; id: string } | { k: "opener" };
  const slot = c.sc.slots.find((x) => x.state === (sel.k === "opener" ? "fight" : sel.state))!;
  const id = sel.k === "opener" ? slot.opener! : sel.id;
  const a = c.lib.get(id);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => { setEditing(false); setNote(""); }, [id]);
  /** Labels change in this browser and, when the server has the file, in the shared library too. */
  const label = async (patch: Partial<Pick<Asset, "vocals" | "moods" | "title">>) => {
    if (!a) return;
    await c.lib.update({ ...a, ...patch });
    if (!c.srv || !a.sha256) return;
    try {
      const r = await labelServerCopy(a.sha256, patch);
      setNote(r ? "" : "Changed in this browser. The server library has no copy of this file.");
    } catch {
      setNote("Changed in this browser. The server library could not be updated; it still has the old name and labels.");
    }
  };
  return (
    <div class="dt">
      <span class="hd5" style={{ color: "var(--c-music)" }}>Music · {sel.k === "opener" ? "fight opener" : STATE_LABEL[sel.state]}</span>
      {a ? <EditableTitle as="h4" value={a.title} onSave={(title) => label({ title })} label="Rename this piece" /> : <h4>File missing</h4>}
      {a ? (
        <>
          <dl class="kv">
            <dt>Length</dt><dd>{length(a.duration_ms) || "unknown"}</dd>
            <dt>Loudness</dt><dd>{a.loudness_lufs !== undefined && Number.isFinite(a.loudness_lufs) ? `${a.loudness_lufs} LUFS, evened out in play` : "not measured"}</dd>
            <dt>Source</dt><dd>{a.source === "generated" ? "generated" : a.source === "test_tone" ? "test tone" : "own file"}</dd>
            <dt>Mood</dt><dd class="tagrow">{a.moods?.length ? a.moods.map(moodTag) : <span class="muted">not set</span>}</dd>
            <dt>Voices</dt><dd class="tagrow"><span class={`tagc v ${(a.vocals ?? "none") !== "none" ? "voice" : ""}`}>{VOCALS_LABEL[a.vocals ?? "none"]}</span></dd>
          </dl>
          {!editing ? (
            <button class="lnk start" onClick={() => setEditing(true)}>Change labels</button>
          ) : (
            <div class="lbled">
              <p class="muted small">Labels tell the library what is in this file, so it offers the file for the right scenes. They don't change the sound.</p>
              <span class="hd5">Mood</span>
              <div class="moods">
                {MUSIC_MOODS.map((m) => {
                  const on = a.moods?.includes(m) ?? false;
                  return <button key={m} class={on ? "on" : ""} style={{ "--mc": DEFAULT_MOODS[m] }} aria-pressed={on}
                    onClick={() => void label({ moods: on ? (a.moods ?? []).filter((x) => x !== m) : [...(a.moods ?? []), m] })}>{m}</button>;
                })}
              </div>
              <span class="hd5">Voices in this track</span>
              <div class="mode seg3">
                {VOCALS.map(([v, l]) => <button key={v} class={(a.vocals ?? "none") === v ? "on" : ""} aria-pressed={(a.vocals ?? "none") === v} onClick={() => void label({ vocals: v })}>{l}</button>)}
              </div>
              <button class="btn start" onClick={() => setEditing(false)}>Done</button>
            </div>
          )}
          {note && <p class="muted small">{note}</p>}
          <div class="inl"><button class="btn" onClick={() => void c.listen(id)}>{c.playing === id ? "■ Stop" : "▶ Listen"}</button></div>
        </>
      ) : <p class="muted">The file is not stored in this browser any more. Remove it here, or prepare the adventure again.</p>}
      <div class="danger">
        <button class="btn del" onClick={() => {
          const opener = sel.k === "opener", at = slot.pins.indexOf(id);
          if (a) c.plan(slot.state, { remove: [a] });
          c.setSel(null);
          void c.takeOut(`“${a?.title ?? "the missing file"}”`, (s) => {
            const p = s.slots.find((x) => x.state === slot.state)!;
            if (opener) p.opener = null; else p.pins = p.pins.filter((x) => x !== id);
          }, (s) => putTrack(s, slot.state, id, opener ? "opener" : at), async () => {
            // The order as it is stored now: the tracks may have been moved since.
            const now = (await setupStore.get())?.scenes.find((x) => x.id === c.sc.id)?.slots.find((x) => x.state === slot.state);
            const order = now?.mode === "sequence" ? now.pins : null;
            if (a) c.plan(slot.state, { add: [a], ...(order ? { order: order.map((x) => c.lib.get(x)).filter((x): x is Asset => !!x) } : {}) });
          });
        }}>Remove from this scene</button>
        <span class="muted">The file stays stored.</span>
      </div>
    </div>
  );
}
