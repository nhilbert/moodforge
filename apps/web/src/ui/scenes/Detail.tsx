// Right column: opens the panel for what is selected in the scene, a line to change or a place to
// add to.

import { STATE_LABEL } from "../labels";
import { AddPanel, AddPart } from "./AddPanel";
import type { Ctx } from "./ctx";
import { addMusic, musicIn, musicKind } from "./music";
import { PadDetail } from "./PadDetail";
import { PartDetail } from "./PartDetail";
import { TrackDetail } from "./TrackDetail";

export function Detail({ c }: { c: Ctx }) {
  const { sel, sc } = c;
  if (!sel)
    return (
      <div class="dt">
        <h4>Nothing selected</h4>
        <p class="muted">Click a line to change it. Click “+ Add” or an empty sound slot to look in your library, pick your own files, or describe something new.</p>
        <p class="muted dropsay">Music files from your computer can also be dropped straight onto Normal, Fight or Success.</p>
      </div>
    );
  if (sel.k === "track" || sel.k === "opener") return <TrackDetail c={c} />;
  // Each panel is keyed by what it edits: a panel opened for another target starts fresh
  // (no cost check, search or busy state carried over from the previous one).
  if (sel.k === "part") return <PartDetail c={c} key={`${c.sc.id}:${sel.bed}:${sel.el}`} />;
  if (sel.k === "pad") return <PadDetail c={c} key={`${sc.id}:pad:${sel.key}`} />;
  if (sel.k === "add-music") {
    const st = sel.state;
    return (
      <AddPanel key={`${c.sc.id}:music:${st}`} c={c} eyebrow="Add to music" title={`${STATE_LABEL[st]} music`} kinds={st === "success" ? ["stinger", "music"] : ["music"]}
        inScene={musicIn(sc, st)} fileKind={musicKind(st)} genKind="music" state={st}
        onAdd={(assets) => addMusic(c, st, assets)}
        onGenerated={async (res) => {
          await c.edit((s) => {
            const p = s.slots.find((x) => x.state === st)!;
            for (const r of res) {
              if (r.spec.role === "opener") { if (r.assets[0]) p.opener = r.assets[0].id; continue; }
              for (const a of r.assets) if (!p.pins.includes(a.id)) p.pins.push(a.id);
            }
          });
          c.plan(st, { add: res.flatMap((r) => r.assets) });
        }} />
    );
  }
  return <AddPart key={`${c.sc.id}:part:${sel.bed}`} c={c} bedId={sel.bed} />;
}
