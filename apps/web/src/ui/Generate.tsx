// "Generate" next to the file pickers in Setup: describe a sound, see the best library
// matches (listen with ▶, tick what fits), then the server reuses the ticked ones and
// generates the rest. Results land in this browser. Asset-reuse research, R1 and R2.

import { useEffect, useRef, useState } from "preact/hooks";
import {
  expandRequest, guessCategory, specKey, INTENSITIES, MUSIC_MOODS, SOUND_CATEGORIES, splitNegation,
  type AssetKind, type AssetRequestInput, type GameState, type Intensity, type RequestChoices,
} from "@moodforge/domain";
import type { Library } from "../store/library";
import { Problem } from "./Problem";
import { fileUrl, preview, requestAndFetch, type Fetched, type Health, type Preview } from "../store/server";

interface Props {
  lib: Library;
  srv: Health | null;
  kind: AssetKind;
  state?: GameState;
  /** Starting text for the description field. */
  hint: string;
  /** Music: starting mood (the scene's default mood). */
  mood?: string;
  label?: string;
  onDone: (r: Fetched[], description: string) => Promise<void> | void;
}

const KIND_NOTE: Partial<Record<AssetKind, string>> = {
  ambience_bed: "Loopable, up to 30 s per take; takes alternate.",
  ambience_spot: "Short single sounds, played at random intervals.",
  fx: "One-shot sound for a pad.",
};

const SPEC_LABEL = (k: string) =>
  ({ "music:opener": "Fight opener", "music:bed": "Fight takes", music: "Music", stinger: "Stingers" })[k] ?? "Library matches";

const isMusicKind = (k: AssetKind) => k === "music" || k === "stinger";

export function GenerateButton({ lib, srv, kind, state, hint, mood, label = "✦ Generate", onDone }: Props) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [takes, setTakes] = useState<number | "">("");
  const [category, setCategory] = useState("");
  const [mo, setMo] = useState(MUSIC_MOODS.includes(mood as never) ? mood! : "");
  const [intensity, setIntensity] = useState<Intensity | "">("");
  const [pre, setPre] = useState<Preview | null>(null);
  /** Ticked library assets per spec; undefined = not decided yet (server's pre-selection). */
  const [picked, setPicked] = useState<Record<string, string[]> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => () => audio.current?.pause(), []);
  if (!srv) return null;

  const music = isMusicKind(kind);
  const input = (): AssetRequestInput => ({
    kind, state, description: text.trim(),
    ...(takes ? { takes: Number(takes) } : {}),
    ...(music ? { mood: mo || undefined, intensity: intensity || undefined } : { category: category || undefined }),
  });
  const choices = (p: Record<string, string[]> | null): RequestChoices | undefined =>
    p ? Object.fromEntries(Object.entries(p).map(([k, use]) => [k, { use }])) : undefined;
  const reset = () => { setPre(null); setPicked(null); };

  const find = async (p: Record<string, string[]> | null = picked) => {
    setErr(null);
    try {
      const r = await preview(input(), choices(p));
      setPre(r);
      setPicked(Object.fromEntries(r.specs.map((x) => [specKey(x.spec), p?.[specKey(x.spec)] ?? x.plan.reuse])));
    } catch (e) { setErr(e); }
  };
  const toggle = (key: string, id: string) => {
    const cur = picked?.[key] ?? [];
    const next = { ...(picked ?? {}), [key]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] };
    void find(next);
  };
  const listen = async (id: string) => {
    audio.current?.pause();
    if (playing === id) { setPlaying(null); return; }
    try {
      const a = new Audio(await fileUrl(id));
      a.onended = () => setPlaying(null);
      audio.current = a;
      setPlaying(id);
      await a.play();
    } catch (e) { setErr(e); setPlaying(null); }
  };
  const go = async () => {
    setErr(null);
    audio.current?.pause();
    setPlaying(null);
    setBusy("Starting…");
    try {
      const r = await requestAndFetch(lib, input(), setBusy, choices(picked));
      const errors = r.map((x) => x.error).filter(Boolean);
      await onDone(r, text.trim());
      if (errors.length) setErr(new Error(`Not everything could be generated: ${errors.join("; ")}`));
      else { setOpen(false); reset(); }
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };

  if (!open)
    return <button class="b" onClick={() => { setText((t) => t || hint); setOpen(true); }} title="Find in the library or generate">{label}</button>;

  const defaults = expandRequest({ kind, state, description: "x" });
  const guessed = text.trim() ? guessCategory(splitNegation(text).positive, kind) : "";
  const note = music
    ? state === "fight" ? "Fight: one short crescendo opener plus several steady fight takes."
      : state === "success" ? "Success: short stingers." : "Several shorter takes that rotate."
    : KIND_NOTE[kind];
  const total = pre?.specs.reduce((n, x) => n + x.plan.generate, 0) ?? 0;

  return (
    <div class="gen">
      <textarea rows={2} value={text} placeholder="What should it sound like? English works best." aria-label="Description"
        onInput={(e) => { setText((e.target as HTMLTextAreaElement).value); reset(); }} />
      <div class="row">
        {music ? (
          <>
            <select value={mo} aria-label="Mood" onChange={(e) => { setMo((e.target as HTMLSelectElement).value); reset(); }}>
              <option value="">any mood</option>
              {MUSIC_MOODS.map((m) => <option key={m}>{m}</option>)}
            </select>
            <select value={intensity} aria-label="Intensity" onChange={(e) => { setIntensity((e.target as HTMLSelectElement).value as Intensity | ""); reset(); }}>
              <option value="">any intensity</option>
              {INTENSITIES.map((m) => <option key={m} value={m}>{m} intensity</option>)}
            </select>
          </>
        ) : (
          <select value={category} aria-label="Category" class="cat" onChange={(e) => { setCategory((e.target as HTMLSelectElement).value); reset(); }}>
            <option value="">{guessed ? `auto: ${SOUND_CATEGORIES.find((c) => c.id === guessed)?.label}` : "category: auto"}</option>
            {SOUND_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        )}
        <label class="muted">takes <input type="number" min="1" max="6" value={takes} placeholder={String(defaults[defaults.length - 1].takes)}
          onInput={(e) => { const v = (e.target as HTMLInputElement).value; setTakes(v ? Number(v) : ""); reset(); }} /></label>
        <button class="b" disabled={!text.trim() || !!busy} onClick={() => find(null)}>Find in library</button>
      </div>
      {note && <div class="muted">{note}</div>}
      {pre && pre.specs.map((x) => {
        const key = specKey(x.spec);
        return (
          <div key={key} class="matches">
            <div class="muted">{SPEC_LABEL(key)}{!music && x.spec.category ? ` · ${SOUND_CATEGORIES.find((c) => c.id === x.spec.category)?.label}` : ""}</div>
            {x.plan.matches.map((m) => (
              <label key={m.asset.id} class="match">
                <input type="checkbox" checked={picked?.[key]?.includes(m.asset.id) ?? false} disabled={!!busy} onChange={() => toggle(key, m.asset.id)} />
                <button class="b play" type="button" aria-label={`Listen to ${m.asset.title}`} onClick={(e) => { e.preventDefault(); void listen(m.asset.id); }}>{playing === m.asset.id ? "■" : "▶"}</button>
                <span class="nm">{m.asset.title}</span>
                <span class="muted">{Math.round(m.score * 100)}%{x.plan.worn.includes(m.asset.id) ? " · heard often" : ""}</span>
              </label>
            ))}
            {!x.plan.matches.length && <div class="muted">Nothing similar in the library.</div>}
            <div class="muted">Use {x.plan.reuse.length}, generate {x.plan.generate} new.</div>
          </div>
        );
      })}
      {pre && <div class="muted">{total ? `About ${pre.estimated_credits} credits` : "No credits needed"}{pre.budget.cap ? `; ${Math.max(0, pre.budget.cap - pre.budget.spent - pre.budget.reserved)} left this month` : ""}.</div>}
      {!srv.generator && <div class="muted">Generation is off on the server (no ElevenLabs key): library matches only.</div>}
      <div class="row">
        <button class="b pri" disabled={!pre || !!busy || (!srv.generator && total > 0)} onClick={go}>
          {!pre ? "Find first" : total ? `Get it (${total} new)` : "Use selected"}
        </button>
        <button class="b" disabled={!!busy} onClick={() => { audio.current?.pause(); setOpen(false); reset(); setErr(null); }}>Cancel</button>
        {busy && <b>{busy}</b>}
      </div>
      <Problem err={err} onDismiss={() => setErr(null)} />
    </div>
  );
}
