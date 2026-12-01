import { useEffect, useRef, useState } from "preact/hooks";
import {
  DEFAULT_MOODS, PRESETS, gainToDisplay, TRIANGLE, everyText, toPoint, toWeights,
  type AmbienceElement, type GameState, type Weights,
} from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { padIcon } from "./icons";

const fmt = (s: number) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const fmtH = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
const VOCALS: Record<string, string> = { none: "Instrumental", wordless: "Wordless choir", lyrics: "Lyrics" };
const STATES: GameState[] = ["normal", "fight", "success"];

const I = {
  skip: <svg class="ico fill" viewBox="0 0 24 24"><path d="M5 5l9 7-9 7zM16 5h3v14h-3z" /></svg>,
  up: <svg class="ico" viewBox="0 0 24 24"><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></svg>,
  down: <svg class="ico" viewBox="0 0 24 24" style="transform:rotate(180deg)"><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></svg>,
};

export function LiveScreen({ c, setupName, onSetup }: { c: LiveController; setupName: string; onSetup: () => void }) {
  const [, force] = useState(0);
  const [moodOpen, setMoodOpen] = useState(false);
  const [tab, setTab] = useState<"fx" | "amb">("fx");
  const [q, setQ] = useState("");
  const [eq, setEq] = useState("");
  const [moreBeds, setMoreBeds] = useState(false);
  const [sessionStart] = useState(Date.now());
  useEffect(() => c.subscribe(() => force((n) => n + 1)), [c]);

  // Keyboard: 1-8 pads, N/F/S state, K skip, A ambience tab, Space next scene, Esc silence.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.matches("input[type=search],input[type=text]")) {
        if (e.key === "Escape") { setQ(""); setEq(""); t.blur(); }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || t.id === "tri") return;
      const k = e.key.toLowerCase();
      if (k >= "1" && k <= "8") void c.pad(+k);
      else if (k === "n" || k === "f" || k === "s") void c.setState(({ n: "normal", f: "fight", s: "success" } as const)[k]);
      else if (k === "k") void c.skip();
      else if (k === "a") setTab((x) => (x === "amb" ? "fx" : "amb"));
      else if (k === "escape") c.silence();
      else if (k === " " && !t.closest("button") && (t as HTMLInputElement).type !== "range") { e.preventDefault(); void c.nextScene(); }
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [c]);

  const sc = c.current;
  const s = c.s, t = c.t;
  const mood = DEFAULT_MOODS[s.mood] ?? "#5168cf";
  const idx = c.scenes.findIndex((x) => x.id === s.sceneId);
  const np = c.lib.get(t.nowPlaying);
  const scape = c.soundscape();
  const scapeScene = c.scene(s.scapeSceneId);
  const lv = c.layerGains().map(gainToDisplay) as Weights;
  const now = Date.now();

  if (!sc) {
    return (
      <div class="vB" style={{ "--mood": mood }}>
        <div class="gate"><div class="box">
          <h3>No scenes yet</h3>
          <p>Import your own music and sounds in Setup, or build the test-tone demo there.</p>
          <button class="big" onClick={onSetup}>Open prep</button>
        </div></div>
      </div>
    );
  }

  const rated = np ? s.rated[np.id] ?? 0 : 0;
  const returnIn = t.returnAt ? Math.max(0, Math.ceil((t.returnAt - now) / 1000)) : 0;

  return (
    <div class="vB" style={{ "--mood": mood }}>
      <div class="topbar">
        <div class="ttl"><b>{setupName}</b>Session · {fmtH(now - sessionStart)}</div>
        <div class="scenes" style={{ "--n": Math.max(1, c.scenes.length) }}>
          {c.scenes.map((x, i) => {
            // Planned adventures are places with routes, not a sequence: mark the ways from here.
            const routes = c.scenes[idx]?.routes;
            const way = !!routes?.length && routes.includes(x.id);
            const next = !routes?.length && i === idx + 1;
            return (
              <button key={x.id} class={`sc ${i === idx ? "on" : ""} ${next || way ? "next" : ""}`} onClick={() => void c.setScene(x.id)}>
                <span>{i === idx ? "Now" : way ? "Way from here" : next ? "Next · Space" : routes?.length ? "Place" : `Scene ${i + 1}`}</span><b>{x.name}</b>
              </button>
            );
          })}
        </div>
        <div class="topright">
          <span class="pill" title="Files stored in this browser"><span class="dot" />{c.lib.size} files local</span>
          {t.silenced
            ? <button class="pill silence on btn" onClick={() => void c.resumeFromSilence()} title="Bring sound back">{t.silenced === 1 ? "Fading · Resume" : "Stopped · Resume"}</button>
            : <button class="pill silence btn" onClick={() => c.silence()} title="Fade everything out (Esc). Press twice to stop.">Silence</button>}
          <button class="pill btn" onClick={onSetup}>Prep</button>
        </div>
      </div>

      <div class="body">
        <div class="left">
          <section class="hero">
            <div class="hrow"><span class="eye">{sc.summary}</span><button class="moodbtn" onClick={() => setMoodOpen(!moodOpen)}>{s.mood} ▾</button></div>
            <h2>{sc.name}</h2>
            {moodOpen && (
              <div class="moodmenu">
                {Object.entries(DEFAULT_MOODS).filter(([m]) => m !== s.mood).map(([m, col]) => (
                  <button key={m} onClick={() => { setMoodOpen(false); void c.setMood(m); }}><span class="sw" style={{ background: col }} />{m}</button>
                ))}
              </div>
            )}
            <div class="layer" style={{ "--lc": "var(--c-music)" }}>
              <span class="tag">Music</span>
              <div class="t" data-testid="now-playing">{np ? np.title : t.started ? "No music in this slot" : "Not started"}</div>
              <div class="ctr">
                <button class="ib" onClick={() => void c.skip()} title="Skip (K): fades out, ambience bridges the gap" aria-label="Skip">{I.skip}</button>
                <button class={`ib ${rated > 0 ? "rated" : ""}`} onClick={() => void c.rate(1)} aria-label="More like this" title="More like this">{I.up}</button>
                <button class={`ib ${rated < 0 ? "rated neg" : ""}`} onClick={() => void c.rate(-1)} aria-label="Less like this" title="Not in this scene again (also skips)">{I.down}</button>
              </div>
              <div class="m">
                {np && <span class={`badge ${np.vocals && np.vocals !== "none" ? "voice" : ""}`}>{VOCALS[np.vocals ?? "none"]}</span>}
                {np && <span>{fmt(t.position)} / {fmt(t.duration)}</span>}
                {s.state !== "normal" && !sc.slots.find((x) => x.state === s.state)?.pins.length && <span>no {s.state} music, playing normal</span>}
              </div>
              <div class="prog"><i style={{ width: `${t.duration ? (100 * t.position) / t.duration : 0}%` }} /></div>
            </div>
            <div class="layer" style={{ "--lc": "var(--c-atmo)" }}>
              <span class="tag">Ambience</span>
              <div class="t">{scape?.name ?? "No ambience"}{scapeScene && scapeScene.id !== sc.id && <small> from {scapeScene.name}</small>}</div>
              <div class="ctr"><button class="openamb" onClick={() => setTab("amb")} title="Switch background or add a part (A)">Change ▸</button></div>
              <div class="m">{scape ? `${scape.elements.filter((e) => c.elementOn(e)).length} of ${scape.elements.length} parts on` : ""}</div>
            </div>
          </section>
          <div class="seg">
            {STATES.map((st) => (
              <button key={st} class={`${st} ${s.state === st ? "on" : ""}`} onClick={() => void c.setState(st)}>{st[0].toUpperCase() + st.slice(1)}</button>
            ))}
          </div>
          <div class="ret">
            {t.transition && <span class="xf">{t.transition.text}</span>}
            {s.state === "success" && (
              <span class="rt">
                <span>{t.hold ? "Holding Success. Pick a state to leave." : `Back to Normal in ${fmt(returnIn)}`}</span>
                {!t.hold && <button onClick={() => c.holdSuccess()}>Hold</button>}
              </span>
            )}
          </div>
          <div class="card parts">
            <div class="sub"><span>Ambience parts</span></div>
            <div class="els">{scape?.elements.map((e) => <PartRow key={e.id} c={c} e={e} />)}</div>
            {!scape?.elements.length && <p class="foot">No parts in this background.</p>}
          </div>
        </div>

        <Mixer c={c} levels={lv} />

        <div class="card fill side">
          <div class="stabs">
            <button class={tab === "fx" ? "on" : ""} style={{ "--tc": "var(--c-fx)" }} onClick={() => setTab("fx")}>Sounds</button>
            <button class={tab === "amb" ? "on" : ""} style={{ "--tc": "var(--c-atmo)" }} onClick={() => setTab("amb")}>Ambience</button>
          </div>
          <div class="sbody">
            {tab === "fx" ? <Sounds c={c} q={q} setQ={setQ} /> : (
              <Ambience c={c} eq={eq} setEq={setEq} moreBeds={moreBeds} setMoreBeds={setMoreBeds} />
            )}
          </div>
        </div>
      </div>

      {!t.started && (
        <div class="gate"><div class="box">
          <h3>{sc.name}</h3>
          <p>The browser plays sound only after a click. Starting fades in the scene's music and ambience.</p>
          <button class="big" data-testid="start" onClick={() => void c.start()}>Start session</button>
          <p>Keys: <kbd>1</kbd>–<kbd>8</kbd> sounds · <kbd>N</kbd> <kbd>F</kbd> <kbd>S</kbd> state · <kbd>K</kbd> skip · <kbd>A</kbd> ambience · <kbd>Space</kbd> next scene · <kbd>Esc</kbd> silence</p>
        </div></div>
      )}
      <div class={`toast ${t.toast && now - t.toast.at < 1800 ? "on" : ""}`}>{t.toast?.text}</div>
    </div>
  );
}

function Mixer({ c, levels }: { c: LiveController; levels: Weights }) {
  const s = c.s;
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef(false);
  const [x, y] = toPoint(s.weights);
  const pt = (ev: PointerEvent) => {
    const svg = ref.current!;
    const p = svg.createSVGPoint();
    p.x = ev.clientX; p.y = ev.clientY;
    return p.matrixTransform(svg.getScreenCTM()!.inverse());
  };
  const move = (ev: PointerEvent) => { const p = pt(ev); c.setWeights(toWeights(p.x, p.y)); };
  const presets: [keyof typeof PRESETS, number, number][] = [["music", 160, 62], ["ambience", 52, 248], ["sounds", 268, 248], ["equal", 160, 185]];
  const onKey = (ev: KeyboardEvent) => {
    const d = 0.05;
    let [a, b, cc] = s.weights;
    if (ev.key === "ArrowUp") a += d; else if (ev.key === "ArrowLeft") b += d; else if (ev.key === "ArrowRight") cc += d;
    else if (ev.key === "ArrowDown") a = Math.max(0, a - d); else return;
    ev.preventDefault();
    const sum = a + b + cc;
    c.setWeights([a / sum, b / sum, cc / sum]);
  };
  const names: [string, string][] = [["Music", "var(--c-music)"], ["Ambience", "var(--c-atmo)"], ["Sounds", "var(--c-fx)"]];
  return (
    <div class="card fill">
      <div class="sub"><span>Balance</span>
        <span class="mode">
          <button class={s.mode === "tri" ? "on" : ""} onClick={() => c.setMode("tri")}>Triangle</button>
          <button class={s.mode === "xf" ? "on" : ""} onClick={() => c.setMode("xf")}>Slider</button>
        </span>
      </div>
      {s.mode === "tri" ? (
        <svg class="tri" id="tri" ref={ref} viewBox="0 0 320 300" role="slider" aria-label="Balance of music, ambience and sounds" tabIndex={0}
          aria-valuetext={`Music ${levels[0]}, ambience ${levels[1]}, sounds ${levels[2]}`}
          onPointerDown={(ev) => {
            const pre = (ev.target as SVGElement).dataset?.pre;
            if (pre) { c.setWeights(PRESETS[pre]); return; }
            drag.current = true; ref.current!.setPointerCapture(ev.pointerId); move(ev);
          }}
          onPointerMove={(ev) => { if (drag.current) move(ev); }}
          onPointerUp={() => { drag.current = false; }} onPointerCancel={() => { drag.current = false; }}
          onKeyDown={onKey}>
          <polygon class="area" points={TRIANGLE.map((p) => p.join(",")).join(" ")} />
          <line class="grid" x1="160" y1="30" x2="160" y2="262" /><line class="grid" x1="24" y1="262" x2="228" y2="146" /><line class="grid" x1="296" y1="262" x2="92" y2="146" />
          {presets.map(([k, px, py]) => <circle key={k} class="preset" data-pre={k} cx={px} cy={py} r="6"><title>{k}</title></circle>)}
          <text x="160" y="20" text-anchor="middle" fill="var(--c-music)">MUSIC</text>
          <text x="24" y="288" text-anchor="start" fill="var(--c-atmo)">AMBIENCE</text>
          <text x="296" y="288" text-anchor="end" fill="var(--c-fx)">SOUNDS</text>
          <circle class="halo" cx={x} cy={y} r="24" /><circle class="puck" cx={x} cy={y} r="12" />
        </svg>
      ) : (
        <div class="xfader">
          <div class="ends"><span style={{ color: "var(--c-music)" }}>MUSIC</span><span style={{ color: "var(--c-atmo)" }}>AMBIENCE</span></div>
          <input type="range" min="0" max="100" value={Math.round(s.xf * 100)} aria-label="Music to ambience" onInput={(e) => c.setXf(+(e.target as HTMLInputElement).value / 100)} />
          <label class="fixed"><span style={{ color: "var(--c-fx)", fontWeight: 800, fontSize: ".78rem", letterSpacing: ".05em" }}>SOUNDS</span>
            <input type="range" min="0" max="100" value={Math.round(s.fxFixed * 100)} onInput={(e) => c.setFxFixed(+(e.target as HTMLInputElement).value / 100)} />
            <span class="v">{Math.round(s.fxFixed * 100)}</span></label>
        </div>
      )}
      <div class="read">
        {names.map(([n, col], i) => (
          <div key={n} style={{ "--lc": col }}>{n}<b>{levels[i]}</b><div class="bar"><i style={{ width: `${levels[i]}%` }} /></div></div>
        ))}
      </div>
      <label class="main"><b>Main</b>
        <input type="range" min="0" max="100" value={Math.round(s.main * 100)} aria-label="Main volume" onInput={(e) => c.setMain(+(e.target as HTMLInputElement).value / 100)} />
        <span class="v">{Math.round(s.main * 100)}</span></label>
    </div>
  );
}

function Sounds({ c, q, setQ }: { c: LiveController; q: string; setQ: (v: string) => void }) {
  const sc = c.current!;
  const flash = c.t.flash && Date.now() - c.t.flash.at < 600 ? c.t.flash.key : 0;
  const ql = q.trim().toLowerCase();
  const hits = ql ? c.lib.byKind("fx", "ambience_spot").filter((a) => a.title.toLowerCase().includes(ql)).slice(0, 5) : [];
  return (
    <>
      <div class="pads">
        {Array.from({ length: 8 }, (_, i) => {
          const p = sc.pads.find((x) => x.key === i + 1);
          return p?.asset_id
            ? <PadButton key={i} label={p.label} icon={p.icon} k={i + 1} hit={flash === i + 1} onClick={() => void c.pad(i + 1)} />
            : <button key={i} class="pad empty" disabled><span class="pi" /><span class="pl">empty</span><kbd>{i + 1}</kbd></button>;
        })}
      </div>
      <div class="srch">
        <input type="search" placeholder="Find a sound" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} autocomplete="off" />
        <div class="hits">
          {hits.map((a) => <button key={a.id} onClick={() => { setQ(""); void c.fx(a.id); }}>▶ {a.title}</button>)}
          {ql && !hits.length && <div class="none">Nothing local. Creating sounds comes with the ElevenLabs step.</div>}
        </div>
      </div>
    </>
  );
}

function Ambience({ c, eq, setEq, moreBeds, setMoreBeds }: {
  c: LiveController; eq: string; setEq: (v: string) => void; moreBeds: boolean; setMoreBeds: (v: boolean) => void;
}) {
  const sc = c.current!;
  const s = c.s;
  const scape = c.soundscape();
  const now = Date.now();
  const engine = c.engineRef;
  const others = c.scenes.filter((x) => x.id !== sc.id).flatMap((x) => x.soundscapes.map((b) => ({ scene: x, bed: b })));
  const ql = eq.trim().toLowerCase();
  const inUse = new Set(scape?.elements.flatMap((e) => e.assets));
  const hits = ql ? c.lib.byKind("ambience_bed", "ambience_spot").filter((a) => !inUse.has(a.id) && a.title.toLowerCase().includes(ql)).slice(0, 4) : [];
  return (
    <>
      <div>
        <h5>Background</h5>
        <div class="beds">
          {sc.soundscapes.map((b) => <button key={b.id} class={s.soundscapeId === b.id ? "on" : ""} onClick={() => void c.switchSoundscape(sc.id, b.id)}>{b.name}</button>)}
          {moreBeds
            ? others.map(({ scene, bed }) => (
              <button key={bed.id} class={s.soundscapeId === bed.id ? "on" : ""} onClick={() => void c.switchSoundscape(scene.id, bed.id)}>{bed.name}<small>{scene.name}</small></button>
            ))
            : others.length > 0 && <button class="more" onClick={() => setMoreBeds(true)}>Other places…</button>}
        </div>
      </div>
      <p class="foot">Parts are switched on the left. A new background replaces the parts; the next scene brings its own background.</p>
      <div class="srch">
        <input type="search" placeholder="Add a part, e.g. rain" value={eq} onInput={(e) => setEq((e.target as HTMLInputElement).value)} autocomplete="off" />
        <div class="hits">
          {hits.map((a) => <button key={a.id} onClick={() => { setEq(""); void c.addElement(a); }}>＋ {a.title} <span style={{ color: "var(--b-dim)" }}>· in library</span></button>)}
          {ql && !hits.length && <div class="none">No matching ambience file stored locally.</div>}
        </div>
      </div>
    </>
  );
}

function PartRow({ c, e }: { c: LiveController; e: AmbienceElement }) {
  const on = c.elementOn(e);
  const now = Date.now();
  const next = c.engineRef?.spotNextAt(e.id) ?? 0;
  const pinged = now - (c.t.pinged[e.id] ?? 0) < 700;
  const kd = e.type === "continuous" ? "continuous"
    : `${everyText(e.interval_s ?? [8, 20])}${on && next > now ? ` · next ${Math.ceil((next - now) / 1000)} s` : ""}`;
  return (
    <div class={`el ${on ? "" : "off"} ${pinged ? "ping" : ""}`}>
      <button class={`sw ${on ? "on" : ""}`} onClick={() => void c.toggleElement(e.id)} aria-label={`${on ? "Switch off" : "Switch on"} ${e.label}`} />
      <span class="nm">{e.label}</span>
      <span class="kd">{kd}</span>
      <input type="range" min="0" max="100" value={Math.round(c.elementLevel(e) * 100)} aria-label={`${e.label} level`}
        onInput={(ev) => c.setElementLevel(e.id, +(ev.target as HTMLInputElement).value / 100)} />
    </div>
  );
}

function PadButton({ label, icon, k, hit, onClick }: { label: string; icon?: string; k: number; hit: boolean; onClick: () => void }) {
  const Ico = padIcon(label, icon);
  return (
    <button class={`pad ${hit ? "hit" : ""}`} onClick={onClick} title={`${label} (key ${k})`}>
      <span class="pi"><Ico size={22} strokeWidth={1.75} aria-hidden /></span><span class="pl">{label}</span><kbd>{k}</kbd>
    </button>
  );
}
