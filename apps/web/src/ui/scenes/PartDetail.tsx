// Right column for a selected ambience part: name, kind, interval, whether it starts on, and its takes.

import { SPOT_INTERVAL, type AmbienceElement, type AssetKind } from "@moodforge/domain";
import { DraftInput } from "../Draft";
import { putPart, putTake } from "../undo";
import { AddPanel } from "./AddPanel";
import type { Ctx } from "./ctx";

export function PartDetail({ c }: { c: Ctx }) {
  const sel = c.sel as { k: "part"; bed: string; el: string };
  const bi = c.sc.soundscapes.findIndex((b) => b.id === sel.bed);
  const bed = c.sc.soundscapes[bi];
  const ei = bed?.elements.findIndex((e) => e.id === sel.el) ?? -1;
  const el = bed?.elements[ei];
  if (!el) return null;
  const set = (f: (e: AmbienceElement) => void) => c.edit((s) => f(s.soundscapes[bi].elements[ei]));
  const kind: AssetKind = el.type === "continuous" ? "ambience_bed" : "ambience_spot";
  return (
    <div class="dt">
      <span class="hd5" style={{ color: "var(--c-atmo)" }}>Ambience · {bed.name}</span>
      <h4>{el.label}</h4>
      <dl class="kv">
        <dt><label for="pname">Name</label></dt>
        <dd><DraftInput id="pname" type="text" value={el.label} onCommit={(v) => set((x) => { x.label = v; })} /></dd>
        <dt>Kind</dt>
        <dd>
          <div class="mode seg2">
            <button aria-pressed={el.type === "continuous"} class={el.type === "continuous" ? "on" : ""} onClick={() => set((x) => { x.type = "continuous"; x.interval_s = undefined; })}>Continuous</button>
            <button aria-pressed={el.type === "occasional"} class={el.type === "occasional" ? "on" : ""} onClick={() => set((x) => { x.type = "occasional"; x.interval_s ??= [...SPOT_INTERVAL]; })}>Now and then</button>
          </div>
        </dd>
        {el.type === "occasional" && (
          <>
            <dt>Every</dt>
            <dd class="inl">
              <DraftInput type="number" min="0" value={el.interval_s?.[0] ?? SPOT_INTERVAL[0]} aria-label="Minimum seconds" onCommit={(t) => set((x) => { const v = +t; x.interval_s = [v, Math.max(v, x.interval_s?.[1] ?? v)]; })} />
              to
              <DraftInput type="number" min="0" value={el.interval_s?.[1] ?? SPOT_INTERVAL[1]} aria-label="Maximum seconds" onCommit={(t) => set((x) => { const v = +t; x.interval_s = [Math.min(v, x.interval_s?.[0] ?? v), v]; })} />
              seconds
            </dd>
          </>
        )}
        <dt>At scene start</dt>
        <dd><label class="chk"><input type="checkbox" checked={el.default_on} onChange={(e) => set((x) => { x.default_on = (e.target as HTMLInputElement).checked; })} /> on</label></dd>
        {el.condition && <><dt>When</dt><dd>{el.condition}</dd></>}
      </dl>
      <span class="hd5">Takes{el.assets.length > 1 ? " · they alternate" : ""}</span>
      <div class="hits2">
        {el.assets.map((id) => (
          <div key={id} class="hit">
            <button class="play" aria-label="Listen" onClick={() => void c.listen(id)}>{c.playing === id ? "■" : "▶"}</button>
            <span class="nm"><b>{c.lib.get(id)?.title ?? "(file missing)"}</b></span>
            <button class="btn del" aria-label="Remove take" onClick={() => {
              const at = el.assets.indexOf(id);
              void c.takeOut(`a take of “${el.label}”`, (s) => { const x = s.soundscapes.find((b) => b.id === bed.id)?.elements.find((e) => e.id === el.id); if (x) x.assets = x.assets.filter((a) => a !== id); },
                (s) => putTake(s, bed.id, el.id, id, at));
            }}>×</button>
          </div>
        ))}
        {!el.assets.length && <p class="muted">No sound yet: the part stays silent in play until it has one.</p>}
      </div>
      <AddPanel nested c={c} eyebrow="Add takes" title={el.label} kinds={[kind, ...(el.type === "occasional" ? ["fx" as const] : [])]} inScene={el.assets}
        fileKind={kind} genKind={kind} onAdd={(a) => set((x) => { for (const t of a) if (!x.assets.includes(t.id)) x.assets.push(t.id); })}
        onGenerated={(res) => set((x) => { for (const t of res.flatMap((r) => r.assets)) if (!x.assets.includes(t.id)) x.assets.push(t.id); })} />
      <div class="danger">
        <button class="btn del" onClick={() => {
          c.setSel(null);
          void c.takeOut(`“${el.label}”`, (s) => { const b = s.soundscapes.find((x) => x.id === bed.id); if (b) b.elements = b.elements.filter((x) => x.id !== el.id); },
            (s) => putPart(s, bed.id, structuredClone(el), ei));
        }}>Remove part</button>
      </div>
    </div>
  );
}
