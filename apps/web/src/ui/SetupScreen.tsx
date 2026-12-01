// Setup: the minimal prep needed to play own files before the planner and library
// backend exist. Scenes, music per state, ambience beds with parts, eight pads.
// File pickers live here only; the live screen has none (architecture.md).

import { useEffect, useState } from "preact/hooks";
import {
  DEFAULT_MOODS, GAME_STATES, newId,
  type AmbienceElement, type Asset, type AssetKind, type GameState, type Scene, type Soundscape,
} from "@moodforge/domain";
import { ACCEPT, type Library } from "../store/library";
import type { Setup } from "../store/db";
import { buildDemo } from "../store/demo";
import { ICONS, padIcon } from "./icons";
import { GenerateButton } from "./Generate";
import { health, setToken, syncPlays, token, type Health } from "../store/server";
import { ask } from "./Confirm";

interface Props {
  lib: Library;
  setup: Setup;
  save: (s: Setup) => Promise<void>;
  persisted: boolean | null;
  onLive: () => void;
  onPrep: () => void;
}

function audioDuration(f: Blob): Promise<number | undefined> {
  return new Promise((res) => {
    const url = URL.createObjectURL(f);
    const a = new Audio();
    a.preload = "metadata";
    a.onloadedmetadata = () => { URL.revokeObjectURL(url); res(Number.isFinite(a.duration) ? a.duration * 1000 : undefined); };
    a.onerror = () => { URL.revokeObjectURL(url); res(undefined); };
    a.src = url;
  });
}

async function importMany(lib: Library, files: FileList | null, kind: AssetKind): Promise<Asset[]> {
  const out: Asset[] = [];
  for (const f of Array.from(files ?? [])) {
    const a = await lib.importFile(f, kind);
    const d = await audioDuration(f);
    if (d) { a.duration_ms = Math.round(d); await lib.update(a); }
    out.push(a);
  }
  return out;
}

function FilePick({ label, multiple = true, onFiles }: { label: string; multiple?: boolean; onFiles: (f: FileList | null) => void }) {
  return (
    <span class="filebtn b">{label}
      <input type="file" accept={ACCEPT} multiple={multiple} onChange={(e) => { const i = e.target as HTMLInputElement; onFiles(i.files); i.value = ""; }} />
    </span>
  );
}

/** Measured loudness, shown so very quiet or loud files stand out; playback normalises it. */
const lufs = (a?: Asset) =>
  a?.loudness_lufs !== undefined && Number.isFinite(a.loudness_lufs)
    ? <span class="muted" title="Measured loudness; playback evens it out"> {a.loudness_lufs} LUFS</span> : null;

const emptyScene = (n: number): Scene => ({
  id: newId(), name: `Scene ${n}`, summary: "", default_mood: "Mystery",
  slots: GAME_STATES.map((state) => ({ state, pins: [], mode: "shuffle" as const })),
  soundscapes: [{ id: newId(), name: "Ambience", elements: [] }],
  pads: Array.from({ length: 8 }, (_, i) => ({ key: i + 1, label: "", asset_id: null })),
});

export function SetupScreen({ lib, setup, save, persisted, onLive, onPrep }: Props) {
  const [, force] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [srv, setSrv] = useState<Health | null>(null);
  const [tok, setTok] = useState(token());
  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);
  useEffect(() => {
    void health().then((h) => {
      setSrv(h);
      // Report plays of earlier sessions so the server can count exposure across evenings.
      if (h) void syncPlays(lib).catch(() => undefined);
    });
  }, []);

  const mutate = async (f: (s: Setup) => void) => {
    const next: Setup = structuredClone(setup);
    f(next);
    await save(next);
  };
  const scene = (s: Setup, id: string) => s.scenes.find((x) => x.id === id)!;

  const demo = async () => {
    if (setup.scenes.length && !(await confirmReplace())) return;
    setBusy("Rendering test tones… 0%");
    const d = await buildDemo(lib, (done, total) => setBusy(`Rendering test tones… ${Math.round((100 * done) / total)}%`));
    await save(d);
    setBusy(null);
  };
  const clear = async () => {
    if (!(await ask({ title: "Delete everything stored in this browser?", body: ["All scenes and all audio files in this browser are removed. This cannot be undone."], ok: "Delete all", danger: true }))) return;
    await lib.clear();
    await save({ id: "current", name: "My adventure", scenes: [] });
  };

  return (
    <div class="setup">
      <header>
        <button class="b" onClick={onPrep}>◂ Prep view</button>
        <h1>Manual setup</h1>
        <button class="b" onClick={demo} disabled={!!busy}>Build test-tone demo</button>
        <button class="b del" onClick={clear} disabled={!!busy}>Delete everything</button>
        <button class="b pri" onClick={onLive}>Live screen ▸</button>
      </header>
      <p class="note">
        Files stay in this browser (Origin Private File System) and never go to the repository or a server.
        Storage protected from eviction: <b>{persisted === null ? "unknown" : persisted ? "yes" : "no (the browser may delete files under storage pressure)"}</b>.
        {" "}{lib.size} files stored. {busy && <b>{busy}</b>}
      </p>
      <p class="note">
        Library server: <b>{srv ? `connected (${srv.storage} storage${srv.generator ? ", generation on" : ", generation off"})` : "not running"}</b>.
        {srv ? " ✦ Generate buttons find matching sounds in the library first and generate only what is missing; results are copied into this browser." : " Start it with npm run server to generate sounds."}
        {srv?.auth && <> Token <input type="text" value={tok} aria-label="Server token" onChange={(e) => { const v = (e.target as HTMLInputElement).value; setTok(v); setToken(v); }} /></>}
      </p>
      <section>
        <div class="row">
          <label>Adventure name <input type="text" value={setup.name} onChange={(e) => mutate((s) => { s.name = (e.target as HTMLInputElement).value; })} /></label>
          <button class="b" onClick={() => mutate((s) => { s.scenes.push(emptyScene(s.scenes.length + 1)); })}>＋ Scene</button>
        </div>
      </section>
      {setup.scenes.map((sc, i) => (
        <SceneEditor key={sc.id} lib={lib} srv={srv} sc={sc} index={i} count={setup.scenes.length}
          edit={(f) => mutate((s) => f(scene(s, sc.id), s))} />
      ))}
    </div>
  );
}

function confirmReplace() {
  return ask({ title: "Replace the current scenes with the test-tone demo?", body: ["Imported files stay in storage."], ok: "Replace" });
}

function SceneEditor({ lib, srv, sc, index, count, edit }: {
  lib: Library; srv: Health | null; sc: Scene; index: number; count: number;
  edit: (f: (sc: Scene, all: Setup) => void) => Promise<void>;
}) {
  const title = (id: string) => lib.get(id)?.title ?? "(missing file)";
  const hint = [sc.name, sc.summary].filter(Boolean).join(": ");
  return (
    <section>
      <div class="row">
        <input type="text" value={sc.name} aria-label="Scene name" onChange={(e) => edit((s) => { s.name = (e.target as HTMLInputElement).value; })} />
        <input type="text" value={sc.summary} placeholder="Short line, e.g. Harbour tavern, evening" style={{ flex: 1 }} aria-label="Scene summary"
          onChange={(e) => edit((s) => { s.summary = (e.target as HTMLInputElement).value; })} />
        <select value={sc.default_mood} aria-label="Default mood" onChange={(e) => edit((s) => { s.default_mood = (e.target as HTMLSelectElement).value; })}>
          {Object.keys(DEFAULT_MOODS).map((m) => <option key={m}>{m}</option>)}
        </select>
        <button class="b" disabled={index === 0} onClick={() => edit((_, all) => { const [x] = all.scenes.splice(index, 1); all.scenes.splice(index - 1, 0, x); })}>↑</button>
        <button class="b" disabled={index === count - 1} onClick={() => edit((_, all) => { const [x] = all.scenes.splice(index, 1); all.scenes.splice(index + 1, 0, x); })}>↓</button>
        <button class="b del" onClick={async () => { if (await ask({ title: `Remove scene “${sc.name}”?`, body: ["Its files stay stored."], ok: "Remove", danger: true })) void edit((_, all) => { all.scenes.splice(index, 1); }); }}>Remove</button>
      </div>

      <h3>Music</h3>
      <div class="grid3">
        {GAME_STATES.map((st: GameState) => {
          const slot = sc.slots.find((x) => x.state === st)!;
          return (
            <div key={st}>
              <div class="row"><b style={{ textTransform: "capitalize" }}>{st}</b>
                <select value={slot.mode} aria-label={`${st} order`} onChange={(e) => edit((s) => { s.slots.find((x) => x.state === st)!.mode = (e.target as HTMLSelectElement).value as "sequence" | "shuffle"; })}>
                  <option value="shuffle">shuffle</option><option value="sequence">in order</option>
                </select>
                <FilePick label="＋ Files" onFiles={async (f) => {
                  const added = await importMany(lib, f, st === "success" ? "stinger" : "music");
                  await edit((s) => { s.slots.find((x) => x.state === st)!.pins.push(...added.map((a) => a.id)); });
                }} />
                <GenerateButton lib={lib} srv={srv} kind="music" state={st} hint={hint} mood={sc.default_mood} onDone={(res) => edit((s) => {
                  const slot = s.slots.find((x) => x.state === st)!;
                  for (const r of res) {
                    if (r.spec.role === "opener") { if (r.assets[0]) slot.opener = r.assets[0].id; continue; }
                    for (const a of r.assets) if (!slot.pins.includes(a.id)) slot.pins.push(a.id);
                  }
                })} />
              </div>
              {slot.opener && (
                <div class="row muted">Opener: {title(slot.opener)}
                  <button class="b del" aria-label="Remove opener" onClick={() => edit((s) => { s.slots.find((x) => x.state === st)!.opener = null; })}>×</button>
                </div>
              )}
              <ul>
                {slot.pins.map((id) => {
                  const a = lib.get(id);
                  return (
                    <li key={id}><span class="nm">{title(id)}</span>{lufs(a)}
                      {a && <select value={a.vocals ?? "none"} aria-label="Vocals" onChange={(e) => lib.update({ ...a, vocals: (e.target as HTMLSelectElement).value as Asset["vocals"] })}>
                        <option value="none">instrumental</option><option value="wordless">wordless</option><option value="lyrics">lyrics</option>
                      </select>}
                      <button class="b del" aria-label="Remove" onClick={() => edit((s) => { const p = s.slots.find((x) => x.state === st)!; p.pins = p.pins.filter((x) => x !== id); })}>×</button>
                    </li>
                  );
                })}
                {!slot.pins.length && <li class="muted">{st === "normal" ? "No music: ambience only" : "Empty: normal music plays"}</li>}
              </ul>
            </div>
          );
        })}
      </div>

      <h3>Ambience</h3>
      {sc.soundscapes.map((b, bi) => <ScapeEditor key={b.id} lib={lib} srv={srv} hint={hint} b={b} first={bi === 0}
        edit={(f) => edit((s) => f(s.soundscapes[bi]))}
        remove={() => edit((s) => { s.soundscapes.splice(bi, 1); })} />)}
      <button class="b" style={{ marginTop: 8 }} onClick={() => edit((s) => { s.soundscapes.push({ id: newId(), name: `Ambience ${s.soundscapes.length + 1}`, elements: [] }); })}>＋ Ambience bed</button>

      <h3>Sounds (keys 1–8)</h3>
      <div class="padgrid">
        {sc.pads.map((p, pi) => (
          <div class="cell" key={p.key}>
            <span><kbd>{p.key}</kbd> {p.asset_id ? p.label : <span class="muted">empty</span>}</span>
            <div class="row">
              <FilePick label="File" multiple={false} onFiles={async (f) => {
                const [a] = await importMany(lib, f, "fx");
                if (a) await edit((s) => { s.pads[pi] = { ...s.pads[pi], key: p.key, label: a.title, asset_id: a.id }; });
              }} />
              <select value="" aria-label="Pick a stored sound" onChange={(e) => {
                const a = lib.get((e.target as HTMLSelectElement).value);
                if (a) void edit((s) => { s.pads[pi] = { ...s.pads[pi], key: p.key, label: a.title, asset_id: a.id }; });
              }}>
                <option value="">stored…</option>
                {lib.byKind("fx").map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
              </select>
              <GenerateButton lib={lib} srv={srv} kind="fx" hint={p.label} label="✦" onDone={(res, desc) => {
                const a = res[0]?.assets[0];
                if (a) return edit((s) => { s.pads[pi] = { ...s.pads[pi], key: p.key, label: desc.length > 24 ? `${desc.slice(0, 23)}…` : desc, asset_id: a.id }; });
              }} />
              {p.asset_id && <button class="b del" aria-label="Clear" onClick={() => edit((s) => { s.pads[pi] = { key: p.key, label: "", asset_id: null }; })}>×</button>}
            </div>
            <div class="row">
              <span class="padico">{(() => { const I = padIcon(p.label, p.icon); return <I size={18} aria-hidden />; })()}</span>
              <select value={p.icon ?? ""} aria-label="Icon" onChange={(e) => {
                const v = (e.target as HTMLSelectElement).value;
                void edit((s) => { s.pads[pi].icon = v || undefined; });
              }}>
                <option value="">icon: from name</option>
                {Object.keys(ICONS).map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ScapeEditor({ lib, srv, hint, b, first, edit, remove }: {
  lib: Library; srv: Health | null; hint: string; b: Soundscape; first: boolean;
  edit: (f: (b: Soundscape) => void) => Promise<void>; remove: () => Promise<void>;
}) {
  const [newType, setNewType] = useState<AmbienceElement["type"]>("continuous");
  return (
    <div class="scape">
      <div class="row">
        <input type="text" value={b.name} aria-label="Ambience bed name" onChange={(e) => edit((x) => { x.name = (e.target as HTMLInputElement).value; })} />
        {first && <span class="muted">default for this scene</span>}
        <span style={{ flex: 1 }} />
        <select value={newType} aria-label="Type of new part" onChange={(e) => setNewType((e.target as HTMLSelectElement).value as AmbienceElement["type"])}>
          <option value="continuous">continuous part</option><option value="occasional">spot part</option>
        </select>
        <FilePick label="＋ Part from files" onFiles={async (f) => {
          const added = await importMany(lib, f, newType === "continuous" ? "ambience_bed" : "ambience_spot");
          if (!added.length) return;
          await edit((x) => {
            x.elements.push({
              id: newId(), label: added[0].title, type: newType, assets: added.map((a) => a.id), default_on: true, level: 0.7,
              interval_s: newType === "occasional" ? [8, 25] : undefined, pan_range: 0.7,
            });
          });
        }} />
        <GenerateButton lib={lib} srv={srv} kind={newType === "continuous" ? "ambience_bed" : "ambience_spot"} hint="" label="✦ Generate part"
          onDone={(res, desc) => {
            const added = res.flatMap((r) => r.assets);
            if (!added.length) return;
            return edit((x) => {
              x.elements.push({
                id: newId(), label: desc.length > 32 ? desc.slice(0, 31) + "…" : desc, type: newType, assets: added.map((a) => a.id), default_on: true, level: 0.7,
                interval_s: newType === "occasional" ? [8, 25] : undefined, pan_range: 0.7,
              });
            });
          }} />
        <button class="b del" onClick={async () => { if (await ask({ title: `Remove “${b.name}”?`, ok: "Remove", danger: true })) void remove(); }}>Remove bed</button>
      </div>
      <ul style={{ marginTop: 6 }}>
        {b.elements.map((el, ei) => (
          <li key={el.id}>
            <input type="text" class="nm" value={el.label} aria-label="Part name" onChange={(e) => edit((x) => { x.elements[ei].label = (e.target as HTMLInputElement).value; })} />
            <span class="muted">{el.type === "continuous" ? "continuous" : "spot"} · {el.assets.length} take{el.assets.length === 1 ? "" : "s"}{el.assets.map((id) => lufs(lib.get(id)))}</span>
            {el.type === "occasional" && (
              <span class="muted">every
                <input type="number" min="0" value={el.interval_s?.[0] ?? 8} aria-label="Minimum seconds" onChange={(e) => edit((x) => { const v = +(e.target as HTMLInputElement).value; x.elements[ei].interval_s = [v, Math.max(v, x.elements[ei].interval_s?.[1] ?? v)]; })} />–
                <input type="number" min="0" value={el.interval_s?.[1] ?? 25} aria-label="Maximum seconds" onChange={(e) => edit((x) => { const v = +(e.target as HTMLInputElement).value; x.elements[ei].interval_s = [Math.min(v, x.elements[ei].interval_s?.[0] ?? v), v]; })} /> s
              </span>
            )}
            <label class="muted"><input type="checkbox" checked={el.default_on} onChange={(e) => edit((x) => { x.elements[ei].default_on = (e.target as HTMLInputElement).checked; })} /> on at start</label>
            <FilePick label="＋ Take" onFiles={async (f) => {
              const added = await importMany(lib, f, el.type === "continuous" ? "ambience_bed" : "ambience_spot");
              await edit((x) => { x.elements[ei].assets.push(...added.map((a) => a.id)); });
            }} />
            <button class="b del" aria-label="Remove part" onClick={() => edit((x) => { x.elements.splice(ei, 1); })}>×</button>
          </li>
        ))}
        {!b.elements.length && <li class="muted">No parts yet. Pick several files at once to add them as alternating takes of one part.</li>}
      </ul>
    </div>
  );
}
