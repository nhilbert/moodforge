// "Generate" next to the file pickers in Setup: describe a sound, see library matches and
// the cost estimate, then the server reuses or generates and the files land in this browser.

import { useState } from "preact/hooks";
import { expandRequest, type AssetKind, type AssetRequestInput, type GameState } from "@moodforge/domain";
import type { Library } from "../store/library";
import { preview, requestAndFetch, type Fetched, type Health, type Preview } from "../store/server";

interface Props {
  lib: Library;
  srv: Health | null;
  kind: AssetKind;
  state?: GameState;
  /** Starting text for the description field. */
  hint: string;
  label?: string;
  onDone: (r: Fetched[], description: string) => Promise<void> | void;
}

const KIND_NOTE: Partial<Record<AssetKind, string>> = {
  ambience_bed: "Loopable, up to 30 s per take; takes alternate.",
  ambience_spot: "Short single sounds, played at random intervals.",
  fx: "One-shot sound for a pad.",
};

export function GenerateButton({ lib, srv, kind, state, hint, label = "✦ Generate", onDone }: Props) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [takes, setTakes] = useState<number | "">("");
  const [pre, setPre] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (!srv) return null;
  const input = (): AssetRequestInput => ({
    kind, state, description: text.trim(), ...(takes ? { takes: Number(takes) } : {}),
  });
  const note = kind === "music"
    ? state === "fight" ? "Fight: one short crescendo opener plus several steady fight takes."
      : state === "success" ? "Success: short stingers." : "Several shorter takes that rotate."
    : KIND_NOTE[kind];

  const check = async () => {
    setErr(null);
    try { setPre(await preview(input())); } catch (e) { setErr((e as Error).message); }
  };
  const go = async () => {
    setErr(null);
    setBusy("Starting…");
    try {
      const r = await requestAndFetch(lib, input(), setBusy);
      const errors = r.map((x) => x.error).filter(Boolean);
      await onDone(r, text.trim());
      if (errors.length) setErr(errors.join("; "));
      else { setOpen(false); setPre(null); }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!open)
    return <button class="b" onClick={() => { setText((t) => t || hint); setOpen(true); }} title="Find in the library or generate">{label}</button>;

  const defaults = expandRequest({ kind, state, description: "x" });
  return (
    <div class="gen">
      <textarea rows={2} value={text} placeholder="What should it sound like? English works best." aria-label="Description"
        onInput={(e) => { setText((e.target as HTMLTextAreaElement).value); setPre(null); }} />
      <div class="row">
        <label class="muted">takes <input type="number" min="1" max="6" value={takes} placeholder={String(defaults[defaults.length - 1].takes)}
          onInput={(e) => { const v = (e.target as HTMLInputElement).value; setTakes(v ? Number(v) : ""); setPre(null); }} /></label>
        <button class="b" disabled={!text.trim() || !!busy} onClick={check}>Check library</button>
        <button class="b pri" disabled={!text.trim() || !!busy || !srv.generator && !pre?.specs.every((s) => s.plan.generate === 0)} onClick={go}>
          {pre && pre.estimated_credits === 0 ? "Use matches" : "Get it"}
        </button>
        <button class="b" disabled={!!busy} onClick={() => { setOpen(false); setPre(null); setErr(null); }}>Cancel</button>
      </div>
      {note && <div class="muted">{note}</div>}
      {pre && (
        <div class="muted">
          {pre.specs.map((s, i) => (
            <div key={i}>
              {s.spec.role ?? s.spec.kind}: {s.plan.reuse.length} from library, {s.plan.generate} to generate
              {s.plan.matches.length > 0 && <> (best match {Math.round(s.plan.matches[0].score * 100)}%: {s.plan.matches[0].asset.title})</>}
            </div>
          ))}
          <div>About {pre.estimated_credits} credits{pre.budget.cap ? `; ${Math.max(0, pre.budget.cap - pre.budget.spent - pre.budget.reserved)} left this month` : ""}.</div>
        </div>
      )}
      {!srv.generator && <div class="muted">Generation is off on the server (no ElevenLabs key): library matches only.</div>}
      {busy && <div><b>{busy}</b></div>}
      {err && <div class="err">{err}</div>}
    </div>
  );
}
