// Right column for a selected sound slot (keys 1–8): label, icon and the sound itself.

import type { Asset, FxPad } from "@moodforge/domain";
import { DraftInput } from "../Draft";
import { ICONS, padIcon } from "../icons";
import { putPad } from "../undo";
import { AddPanel } from "./AddPanel";
import type { Ctx } from "./ctx";

export function PadDetail({ c }: { c: Ctx }) {
  const key = (c.sel as { k: "pad"; key: number }).key;
  const pi = c.sc.pads.findIndex((p) => p.key === key);
  const p = c.sc.pads[pi];
  const a = c.lib.get(p?.asset_id);
  const set = (f: (x: FxPad) => void) => c.edit((s) => f(s.pads[pi]));
  const use = (x: Asset, label?: string) => set((pad) => { pad.asset_id = x.id; if (!pad.label) pad.label = label ?? x.title; });
  const I = padIcon(p.label, p.icon);
  return (
    <div class="dt">
      <span class="hd5" style={{ color: "var(--c-fx)" }}>Sound · key {key}</span>
      <h4 class="inl"><span class="padico"><I size={20} aria-hidden /></span>{p.label || a?.title || "Empty slot"}</h4>
      <dl class="kv">
        <dt><label for="plabel">Label</label></dt>
        <dd><DraftInput id="plabel" type="text" value={p.label} placeholder={a?.title ?? "e.g. Door slam"} onCommit={(v) => set((x) => { x.label = v; })} /></dd>
        <dt><label for="picon">Icon</label></dt>
        <dd>
          <select id="picon" value={p.icon ?? ""} onChange={(e) => { const v = (e.target as HTMLSelectElement).value; void set((x) => { x.icon = v || undefined; }); }}>
            <option value="">from the label</option>
            {Object.keys(ICONS).map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </dd>
        {a && <><dt>Sound</dt><dd class="inl">{a.title}<button class="btn" onClick={() => void c.listen(a.id)}>{c.playing === a.id ? "■" : "▶"}</button></dd></>}
      </dl>
      <AddPanel nested single c={c} eyebrow={a ? "Replace the sound" : "Add a sound"} title={p.label || `Key ${key}`} kinds={["fx", "ambience_spot"]} inScene={a ? [a.id] : []}
        fileKind="fx" genKind="fx" onAdd={(x) => x[0] && use(x[0])}
        onGenerated={(res, desc) => { const x = res[0]?.assets[0]; if (x) return use(x, desc.length > 24 ? `${desc.slice(0, 23)}…` : desc); }} />
      {(a || p.label) && (
        <div class="danger">
          <button class="btn del" onClick={() => {
            const pad = { ...p };
            void c.takeOut(`“${pad.label || a?.title || "the sound"}” from key ${key}`, (s) => { Object.assign(s.pads[pi], { asset_id: null, label: "", icon: undefined }); }, (s) => putPad(s, pad));
          }}>Empty this slot</button>
        </div>
      )}
    </div>
  );
}
