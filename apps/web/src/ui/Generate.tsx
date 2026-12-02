// "Generate" next to the file pickers in Setup: describe a sound, see the best library
// matches (listen with ▶, tick what fits), then the server reuses the ticked ones and
// generates the rest. Results land in this browser. Asset-reuse research, R1 and R2.

import { useEffect, useRef, useState } from "preact/hooks";
import {
  expandRequest, guessCategory, lengthInText, specKey, INTENSITIES, MUSIC_MOODS, SFX_MAX_S, SFX_MIN_S, SOUND_CATEGORIES, splitNegation,
  type AssetKind, type AssetRequestInput, type GameState, type Intensity, type RequestChoices,
} from "@moodforge/domain";
import type { Library } from "../store/library";
import { Problem } from "./Problem";
import { fileUrl, musicPrompt, preview, requestAndFetch, type Fetched, type Health, type Preview } from "../store/server";

interface Props {
  lib: Library;
  srv: Health | null;
  kind: AssetKind;
  state?: GameState;
  /** Starting text for the description field. */
  hint: string;
  /** Music: starting mood (the scene's default mood). */
  mood?: string;
  /** Music for a scene: with a planner on the server, Claude writes the prompt from this. */
  scene?: { name: string; summary: string };
  label?: string;
  onDone: (r: Fetched[], description: string) => Promise<void> | void;
}

const KIND_NOTE: Partial<Record<AssetKind, string>> = {
  ambience_bed: "Loopable, up to 30 s per take; takes alternate.",
  ambience_spot: "Short single sounds, played at random intervals. Without a length the generator picks one.",
  fx: "One-shot sound for a pad. Without a length the generator picks one, often about a second.",
};

const SPEC_LABEL = (k: string) =>
  ({ "music:opener": "Fight opener", "music:bed": "Fight takes", music: "Music", stinger: "Stingers" })[k] ?? "Library matches";

const mmss = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

const isMusicKind = (k: AssetKind) => k === "music" || k === "stinger";

export function GenerateButton({ lib, srv, kind, state, hint, mood, scene, label = "✦ Generate", onDone }: Props) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [takes, setTakes] = useState<number | "">("");
  /** Sounds: length in seconds; empty = from the text ("6 s") or chosen by the generator. */
  const [len, setLen] = useState<number | "">("");
  const [category, setCategory] = useState("");
  const [mo, setMo] = useState(MUSIC_MOODS.includes(mood as never) ? mood! : "");
  const [intensity, setIntensity] = useState<Intensity | "">("");
  /**
   * The last library check and the exact request it was made for. It is shown, and can be sent,
   * only while the panel would still ask for that same request: a different target (state, kind)
   * or a changed field makes it stale, so the cost on screen is always the cost of what is sent.
   */
  const [checked, setChecked] = useState<{ preview: Preview; input: AssetRequestInput } | null>(null);
  /** Answers to an older check that arrive late are dropped. */
  const seq = useRef(0);
  /** Ticked library assets per spec; undefined = not decided yet (server's pre-selection). */
  const [picked, setPicked] = useState<Record<string, string[]> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [writing, setWriting] = useState(false);
  /** The last prompt Claude wrote; when the text still equals it, "Rewrite" asks for a fresh one. */
  const [aiText, setAiText] = useState("");

  useEffect(() => () => audio.current?.pause(), []);
  if (!srv) return null;

  const music = isMusicKind(kind);
  const canWrite = music && !!scene && !!state && !!srv.planner;
  const input = (desc = text): AssetRequestInput => ({
    kind, state, description: desc.trim(),
    ...(takes ? { takes: Number(takes) } : {}),
    ...(!music && kind !== "ambience_bed" && len ? { duration_s: Number(len) } : {}),
    ...(music ? { mood: mo || undefined, intensity: intensity || undefined } : { category: category || undefined }),
  });
  const pre = checked && JSON.stringify(checked.input) === JSON.stringify(input()) ? checked.preview : null;
  const choices = (p: Record<string, string[]> | null): RequestChoices | undefined =>
    p ? Object.fromEntries(Object.entries(p).map(([k, use]) => [k, { use }])) : undefined;
  const reset = () => { seq.current++; setChecked(null); setPicked(null); };

  const find = async (p: Record<string, string[]> | null = picked, desc = text) => {
    setErr(null);
    const n = ++seq.current;
    const asked = input(desc);
    try {
      const r = await preview(asked, choices(p));
      if (n !== seq.current) return;
      setChecked({ preview: r, input: asked });
      setPicked(Object.fromEntries(r.specs.map((x) => [specKey(x.spec), p?.[specKey(x.spec)] ?? x.plan.reuse])));
    } catch (e) { if (n === seq.current) setErr(e); }
  };
  /** Claude turns the scene (a place) into a music prompt; the library check follows at once. */
  const write = async () => {
    setErr(null);
    setWriting(true);
    reset();
    try {
      const draft = text.trim() && text !== aiText ? text : "";
      const p = await musicPrompt({
        scene: scene!.name, summary: scene!.summary, state: state!, kind: kind as "music" | "stinger",
        mood: mo || undefined, intensity: intensity || undefined, draft,
      });
      setText(p);
      setAiText(p);
      await find(null, p);
    } catch (e) { setErr(e); } finally { setWriting(false); }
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
    if (!pre || !checked) return;
    const asked = checked.input;
    setErr(null);
    audio.current?.pause();
    setPlaying(null);
    setBusy("Starting…");
    try {
      const r = await requestAndFetch(lib, asked, setBusy, choices(picked));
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
    return (
      <button class="b" title="Find in the library or generate" onClick={() => {
        setOpen(true);
        if (canWrite) { if (!text) void write(); } else setText((t) => t || hint);
      }}>{label}</button>
    );

  const defaults = expandRequest({ kind, state, description: "x" });
  const guessed = text.trim() ? guessCategory(splitNegation(text).positive, kind) : "";
  const note = music
    ? state === "fight" ? "Fight: one short crescendo opener plus several steady fight takes."
      : state === "success" ? "Success: short stingers." : "Several shorter takes that rotate."
    : KIND_NOTE[kind];
  const total = pre?.specs.reduce((n, x) => n + x.plan.generate, 0) ?? 0;

  return (
    <div class="gen">
      <div class="glab">
        <label for="gen-text">{music ? "Music prompt" : "Description"}</label>
        {canWrite && (
          <button class="lnk" disabled={writing || !!busy} onClick={() => void write()}
            title={text.trim() && text !== aiText ? "Claude improves your text into a music prompt" : "Claude writes a new prompt from the scene"}>
            {writing ? "Writing…" : text.trim() && text !== aiText ? "✦ Improve with AI" : text.trim() ? "✦ Rewrite with AI" : "✦ Write with AI"}
          </button>
        )}
      </div>
      <textarea id="gen-text" rows={music ? 4 : 2} value={text} disabled={writing} aria-busy={writing}
        placeholder={writing ? "Claude is turning the scene into a music prompt…" : music ? "Style, instruments, tempo, feeling. English works best." : "What should it sound like? English works best."}
        onInput={(e) => { setText((e.target as HTMLTextAreaElement).value); reset(); }} />
      {music && !canWrite && srv && !srv.planner && <div class="muted">With ANTHROPIC_API_KEY on the server, Claude writes this prompt from the scene.</div>}
      <div class="opts">
        {music ? (
          <>
            <label><span>Mood</span>
              <select value={mo} onChange={(e) => { setMo((e.target as HTMLSelectElement).value); reset(); }}>
                <option value="">any</option>
                {MUSIC_MOODS.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
            <label><span>Intensity</span>
              <select value={intensity} onChange={(e) => { setIntensity((e.target as HTMLSelectElement).value as Intensity | ""); reset(); }}>
                <option value="">any</option>
                {INTENSITIES.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          </>
        ) : (
          <label><span>Category</span>
            <select value={category} class="cat" onChange={(e) => { setCategory((e.target as HTMLSelectElement).value); reset(); }}>
              <option value="">{guessed ? `auto: ${SOUND_CATEGORIES.find((c) => c.id === guessed)?.label}` : "auto"}</option>
              {SOUND_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </label>
        )}
        {!music && kind !== "ambience_bed" && (
          <label><span>Length (s)</span>
            <input type="number" min={SFX_MIN_S} max={SFX_MAX_S} step="0.5" value={len}
              placeholder={lengthInText(text) ? String(lengthInText(text)) : "auto"} aria-label="Length in seconds"
              onInput={(e) => { const v = (e.target as HTMLInputElement).value; setLen(v ? Number(v) : ""); reset(); }} />
          </label>
        )}
        <label><span>Takes</span>
          <input type="number" min="1" max="6" value={takes} placeholder={String(defaults[defaults.length - 1].takes)}
            onInput={(e) => { const v = (e.target as HTMLInputElement).value; setTakes(v ? Number(v) : ""); reset(); }} />
        </label>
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
                <span class="nm" title={m.asset.description || m.asset.title}>
                  <span class="t">{m.asset.title}</span>
                  <small>{[m.asset.duration_ms ? mmss(m.asset.duration_ms) : "", m.asset.moods?.[0] ?? "", `${Math.round(m.score * 100)}% match`, x.plan.worn.includes(m.asset.id) ? "heard often" : ""].filter(Boolean).join(" · ")}</small>
                </span>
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
        {pre
          ? <button class="b pri" disabled={!!busy || writing || (!srv.generator && total > 0)} onClick={go}>{total ? `Get it (${total} new)` : "Use selected"}</button>
          : <button class="b pri" disabled={!text.trim() || !!busy || writing} onClick={() => find(null)}>Check library and cost</button>}
        <button class="b" disabled={!!busy} onClick={() => { audio.current?.pause(); setOpen(false); reset(); setErr(null); }}>Cancel</button>
      </div>
      {busy && <div class="gstat" role="status"><span class="spin" aria-hidden="true" />{busy}</div>}
      <Problem err={err} onDismiss={() => setErr(null)} />
    </div>
  );
}
