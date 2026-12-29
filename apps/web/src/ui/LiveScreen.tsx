import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Check, Pencil } from "lucide-preact";
import {
  DEFAULT_MOODS, PRESETS, gainToDisplay, TRIANGLE, moodsInRow, toPoint, toWeights,
  type GameState, type Weights,
} from "@moodforge/domain";
import { PAD_KEYS, STOPPED_HINT, type LiveController } from "../live/controller";
import { padIcon } from "./icons";
import { AmbienceCard } from "./AmbienceCard";
import { useBack } from "./back";
import { Meter } from "./Meter";
import { Finder } from "./Finder";
import { PlaceBar } from "./PlaceBar";
import { NewTakeButton } from "./NewTake";
import { MoodGap } from "./MoodGap";
import { Playlist } from "./Playlist";
import { SoundsHere } from "./SoundsHere";
import { inScene, putPad, removed } from "./undo";
import { SilenceControl } from "./Silence";
import { overlayOpen, typingIn } from "./keys";
import type { NavSlot } from "./types";
import { VOCALS_LABEL } from "./labels";
import { OnlineResume } from "./Online";

const fmt = (s: number) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const fmtH = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
const STATES: GameState[] = ["normal", "fight", "success"];
const PAGES = ["Ambience", "Balance", "Sounds"];

const I = {
  skip: <svg class="ico fill" viewBox="0 0 24 24"><path d="M5 5l9 7-9 7zM16 5h3v14h-3z" /></svg>,
  up: <svg class="ico" viewBox="0 0 24 24"><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></svg>,
  down: <svg class="ico" viewBox="0 0 24 24" style="transform:rotate(180deg)"><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></svg>,
};

export function LiveScreen({ c, nav, adventureId, online, onSetup }: { c: LiveController; nav: NavSlot; adventureId?: string; /** The library server answers. */ online?: boolean; onSetup: () => void }) {
  const [, force] = useState(0);
  const [moodOpen, setMoodOpen] = useState(false);
  const [fxEdit, setFxEdit] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  useEffect(() => setFxEdit(false), [c.s.sceneId]);
  // Phone and tablet: which of the three pages shows (0 ambience, 1 balance, 2 sounds); starts on balance.
  const [page, setPage] = useState(1);
  const pagesRef = useRef<HTMLDivElement>(null);
  const showPage = (i: number) => {
    const el = pagesRef.current;
    if (el && el.scrollWidth > el.clientWidth + 4) el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
    else if (i === 0) document.getElementById("amb-add")?.closest(".amb")?.scrollIntoView({ block: "nearest" });
    setPage(i);
  };
  const width = useRef(0);
  const onPagesScroll = () => {
    const el = pagesRef.current;
    // A scroll that only comes from a new width is no swipe (see below).
    if (el && el.clientWidth && el.clientWidth === width.current) setPage(Math.round(el.scrollLeft / el.clientWidth));
  };
  useEffect(() => {
    const el = pagesRef.current;
    if (el && el.scrollWidth > el.clientWidth + 4) el.scrollLeft = el.clientWidth; // start on balance
  }, [c.current?.id]);
  // Turned or resized: the page that showed stays in view.
  const pageRef = useRef(page);
  pageRef.current = page;
  useEffect(() => {
    const el = pagesRef.current;
    if (!el) return;
    width.current = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== width.current && el.scrollWidth > el.clientWidth + 4) el.scrollLeft = pageRef.current * el.clientWidth;
      width.current = el.clientWidth;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [!!c.current]);
  useEffect(() => c.subscribe(() => force((n) => n + 1)), [c]);

  // Keyboard: 1-8 pads, N/F/S state, K skip, A add an ambience part, Space next scene, Esc silence.
  // A held key acts once; keys go to an open sheet, menu or dialog, not to the table; before Start
  // only Space (start) counts; Space is always "next scene", whichever button has the focus.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (typingIn(t)) {
        if (e.key === "Escape" && t.matches("input[type=search],input[type=text]")) t.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // The focused balance triangle takes the arrow keys only; the table's keys still work after a click on it.
      if (t.id === "tri" && e.key.startsWith("Arrow")) return;
      if (overlayOpen()) return;
      const k = e.key.toLowerCase();
      if (e.repeat) { if (k === " ") e.preventDefault(); return; }
      if (!c.t.started) {
        if (k === " ") { e.preventDefault(); void c.start(); }
        return;
      }
      if (c.t.interrupted && k !== "escape") {
        // Any key but Esc (which silences, as always) brings the sound back first and does nothing else.
        if (k === " ") e.preventDefault();
        void c.recover();
        return;
      }
      if (k >= "1" && k <= "8") void c.pad(+k);
      else if (k === "n" || k === "f" || k === "s") void c.setState(({ n: "normal", f: "fight", s: "success" } as const)[k]);
      else if (k === "k") void c.skip();
      else if (k === "a") { e.preventDefault(); showPage(0); document.getElementById("amb-add")?.focus(); }
      else if (k === "escape") c.silence();
      else if (k === " " && (t as HTMLInputElement).type !== "range") { e.preventDefault(); void c.nextScene(); }
    };
    // A focused button would also fire on the release of Space: it is Space's job to change the scene.
    const up = (e: KeyboardEvent) => { if (e.key === " " && !typingIn(e.target) && !overlayOpen() && (e.target as HTMLElement).closest?.("button")) e.preventDefault(); };
    document.addEventListener("keydown", h);
    document.addEventListener("keyup", up);
    return () => { document.removeEventListener("keydown", h); document.removeEventListener("keyup", up); };
  }, [c]);

  const sc = c.current;
  const s = c.s, t = c.t;
  const mood = DEFAULT_MOODS[s.mood] ?? "#5168cf";
  const np = c.lib.get(t.nowPlaying);
  const scape = c.soundscape();
  const lv = c.layerGains().map(gainToDisplay) as Weights;
  const now = Date.now();

  if (!sc) {
    return (
      <div class="vB" style={{ "--mood": mood }}>
        {/* Music can still sound from the scenes that were open before. */}
        {nav(<SilenceControl c={c} onlyWhenStarted />)}
        <div class="gate"><div class="box" data-tour="play">
          <h3>No scenes yet</h3>
          <p>Plan an adventure on the Adventure tab, build scenes by hand on the Scenes tab, or try the test-tone demo from Settings.</p>
          <button class="big" onClick={onSetup}>Open Adventure</button>
        </div></div>
      </div>
    );
  }

  // 👎 shows as set while the track is set aside in this scene; pressing it again brings the track back.
  const rated = np ? (c.isAside(np.id) ? -1 : s.rated[np.id] ?? 0) : 0;
  const returnIn = t.returnAt ? Math.max(0, Math.ceil((t.returnAt - now) / 1000)) : 0;

  return (
    <div class="vB" style={{ "--mood": mood }}>
      {nav(
        <SilenceControl c={c} />,
        <><span class="sub-scene">{sc.name} · </span>{fmtH(t.startedAt ? now - t.startedAt : 0)}</>,
      )}

      <div class="body">
        <div class="pin">
          <section class="hero" data-tour="play">
            <h2>{sc.name}</h2>
            <MoodSeg c={c} open={moodOpen} setOpen={setMoodOpen} />
            <MoodGap c={c} adventureId={adventureId} />
            <div class="layer" style={{ "--lc": "var(--c-music)" }}>
              <span class="tag">Music</span>
              <button class="t tbtn" data-testid="now-playing" onClick={() => setListOpen(true)} aria-haspopup="dialog" title="Open the playlist">{t.silenced === 2 ? STOPPED_HINT : np ? np.title : t.started ? "No music in this slot" : "Not started"}</button>
              <div class="ctr">
                <button class="ib" onClick={() => void c.skip()} title="Skip (K): fades out, ambience bridges the gap" aria-label="Skip">{I.skip}</button>
                <NewTakeButton c={c} adventureId={adventureId} />
                <button class={`ib ${rated > 0 ? "rated" : ""}`} onClick={() => void c.rate(1)} aria-label="More like this" aria-pressed={rated > 0} title="More like this">{I.up}</button>
                <button class={`ib ${rated < 0 ? "rated neg" : ""}`} onClick={() => void c.rate(-1)} aria-label="Less like this" aria-pressed={rated < 0} title={rated < 0 ? "Set aside in this scene: press to bring it back" : "Not in this scene again (also skips)"}>{I.down}</button>
              </div>
              <div class="m">
                {np && <span class={`badge ${np.vocals && np.vocals !== "none" ? "voice" : ""}`}>{VOCALS_LABEL[np.vocals ?? "none"]}</span>}
                {np && <span>{fmt(t.position)} / {fmt(t.duration)}</span>}
                {t.takeStatus && <span class="take"><span class="spin" aria-hidden="true" /> New take: {t.takeStatus}</span>}
                {s.state !== "normal" && !sc.slots.find((x) => x.state === s.state)?.pins.length && <span>no {s.state} music, playing normal</span>}
              </div>
              <SeekBar position={t.position} duration={t.duration} title={np?.title} onSeek={(f) => c.seek(f)} />
            </div>
          </section>
          <div class="seg" role="group" aria-label="State of play">
            {STATES.map((st) => (
              <button key={st} aria-pressed={s.state === st} class={`${st} ${s.state === st ? "on" : ""}`} onClick={() => void c.setState(st)}>{st[0].toUpperCase() + st.slice(1)}</button>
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
        </div>

        {/* Phone and tablet: three pages to swipe; desktop: the pages are the side columns and the balance */}
        <div class="pagetabs" role="group" aria-label="Show">
          {PAGES.map((name, i) => (
            <button key={name} aria-pressed={page === i} class={page === i ? "on" : ""} onClick={() => showPage(i)}>
              {name}{i === 0 && scape ? <small> {scape.elements.filter((e) => c.elementOn(e)).length}/{scape.elements.length}</small> : null}
            </button>
          ))}
        </div>
        <div class="pages" ref={pagesRef} onScroll={onPagesScroll}>
          <section class="lpage p-amb"><AmbienceCard c={c} adventureId={adventureId} searchId="amb-add" /></section>
          <section class="lpage p-bal"><Mixer c={c} levels={lv} /></section>
          <section class="lpage p-fx">
            <div class="card fill side">
              <div class="side-h">Sounds
                {sc.pads.some((p) => p.asset_id) || fxEdit ? (
                  <button class={`ib hico ${fxEdit ? "on" : ""}`} onClick={() => setFxEdit(!fxEdit)}
                    aria-label={fxEdit ? "Done editing the sound list" : "Edit the sound list"} aria-pressed={fxEdit}
                    title={fxEdit ? "Done" : "Edit list: reorder, replace, remove"}>
                    {fxEdit ? <Check size={18} aria-hidden /> : <Pencil size={17} aria-hidden />}
                  </button>
                ) : null}
              </div>
              <div class="sbody"><Sounds c={c} adventureId={adventureId} editing={fxEdit} /></div>
            </div>
          </section>
        </div>
      </div>

      {listOpen && <Playlist c={c} adventureId={adventureId} online={online} close={() => setListOpen(false)} />}
      <PlaceBar c={c} />

      {t.started && t.interrupted && (
        <div class="gate" onClick={() => void c.recover()}><div class="box">
          <h3>Sound paused by the device</h3>
          <p>The phone was locked, a call came in, or another app took the audio. The session is still here.</p>
          <button class="big" data-testid="recover" onClick={(e) => { e.stopPropagation(); void c.recover(); }}>Continue</button>
        </div></div>
      )}
      {!t.started && (
        <div class="gate"><div class="box" data-tour="play">
          <h3>{sc.name}</h3>
          <p>The browser plays sound only after a click. Starting fades in the scene's music and ambience.</p>
          <SoundsHere lib={c.lib} scenes={c.scenes} />
          <button class="big" data-testid="start" onClick={() => void c.start()}>{c.interruptedJustNow ? "Continue session" : "Start session"}</button>
          <OnlineResume />
          {c.sessionChanges && (
            <p class="keys">Ambience parts you switched earlier in this session stay as you left them. <button class="lnk" onClick={() => c.forgetSession()}>New session: as the scenes have it</button></p>
          )}
          <p class="keys">Keys: <kbd>1</kbd>–<kbd>8</kbd> sounds · <kbd>N</kbd> <kbd>F</kbd> <kbd>S</kbd> state · <kbd>K</kbd> skip · <kbd>A</kbd> add ambience · <kbd>Space</kbd> next scene · <kbd>Esc</kbd> silence</p>
        </div></div>
      )}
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
        <span class="mode" role="group" aria-label="Show the balance as">
          <button aria-pressed={s.mode === "tri"} class={s.mode === "tri" ? "on" : ""} onClick={() => c.setMode("tri")}>Triangle</button>
          <button aria-pressed={s.mode === "xf"} class={s.mode === "xf" ? "on" : ""} onClick={() => c.setMode("xf")}>Slider</button>
        </span>
      </div>
      {s.mode === "tri" ? (
        <svg class="tri" id="tri" ref={ref} viewBox="0 0 320 300" role="slider" aria-label="Balance of music, ambience and sounds" tabindex={0} aria-valuemin={0} aria-valuemax={100} aria-valuenow={levels[0]}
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
        <div class="faders">
          {(["music", "ambience", "fx"] as const).map((layer, i) => {
            const v = Math.round(c.faders()[i] * 100);
            const name = ["Music", "Ambience", "Sounds"][i];
            return (
              <div key={layer} class="chan" style={{ "--lc": ["var(--c-music)", "var(--c-atmo)", "var(--c-fx)"][i] }}>
                <span class="cn">{name}</span>
                <div class="fader">
                  <Meter read={() => c.engineRef?.rms(layer) ?? -Infinity} />
                  <input type="range" class="vf" min="0" max="100" value={v} aria-label={`${name} level`}
                    onInput={(e) => c.setFader(i as 0 | 1 | 2, +(e.target as HTMLInputElement).value / 100)} />
                </div>
                <span class="v">{v}</span>
              </div>
            );
          })}
        </div>
      )}
      {s.mode === "tri" && (
        <div class="read">
          {names.map(([n, col], i) => (
            <div key={n} style={{ "--lc": col }}>{n}<b>{levels[i]}</b><div class="lvl"><i style={{ width: `${levels[i]}%` }} /></div></div>
          ))}
        </div>
      )}
      <label class="main"><b>Main</b>
        <input type="range" min="0" max="100" value={Math.round(s.main * 100)} aria-label="Main volume" onInput={(e) => c.setMain(+(e.target as HTMLInputElement).value / 100)} />
        <span class="v">{Math.round(s.main * 100)}</span></label>
    </div>
  );
}

function Sounds({ c, adventureId, editing }: { c: LiveController; adventureId?: string; editing: boolean }) {
  const sc = c.current!;
  const flash = c.t.flash && Date.now() - c.t.flash.at < 600 ? c.t.flash.key : 0;
  const [replacing, setReplacing] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  useEffect(() => { setReplacing(null); }, [sc.id, editing]);
  // Keys 1 to 8 always show (empty or not); sounds after them follow without a key.
  const pads = [...sc.pads].sort((a, b) => a.key - b.key);
  const n = Math.max(PAD_KEYS, pads.length);
  const at = (pos: number) => pads.find((p) => p.key === pos);
  const target = replacing ? at(replacing) : undefined;
  const drop = (to: number) => { if (drag && drag !== to) void c.movePad(drag, to); setDrag(null); };
  return (
    <>
      {(editing || pads.length > PAD_KEYS) && (
        <div class="padbar"><span class="muted">{editing ? "Drag to reorder, or use the arrows." : `Keys 1–${PAD_KEYS}, the rest by click`}</span></div>
      )}
      <div class={`pads ${editing ? "editing" : ""}`}>
        {Array.from({ length: n }, (_, i) => {
          const pos = i + 1;
          const p = at(pos);
          const k = pos <= PAD_KEYS ? pos : 0;
          const dropProps = editing ? {
            onDragOver: (e: DragEvent) => { if (drag) e.preventDefault(); },
            onDrop: (e: DragEvent) => { e.preventDefault(); drop(pos); },
          } : {};
          if (!p?.asset_id) {
            return (
              <button key={pos} class={`pad empty ${drag ? "drop" : ""}`} disabled={!editing} {...dropProps}
                onClick={() => editing && setReplacing(replacing === pos ? null : pos)}>
                <span class="pi" /><span class="padl">{editing ? (replacing === pos ? "choose below" : "+ add here") : "empty"}</span>{k ? <kbd>{k}</kbd> : null}
              </button>
            );
          }
          if (!editing) return <PadButton key={pos} label={p.label} icon={p.icon} k={k} hit={flash === pos} onClick={() => void c.pad(pos)} />;
          const Ico = padIcon(p.label, p.icon);
          return (
            <div key={pos} class={`pad edit ${replacing === pos ? "rep" : ""} ${drag === pos ? "dragging" : ""}`} draggable
              onDragStart={(e) => { setDrag(pos); e.dataTransfer?.setData("text/plain", String(pos)); }} onDragEnd={() => setDrag(null)} {...dropProps}>
              <span class="pi" aria-hidden="true"><Ico size={20} strokeWidth={1.75} /></span>
              <span class="padl" title={p.label}>{p.label}</span>
              <span class="pctl">
                <button class="ib sm" disabled={pos === 1} onClick={() => void c.movePad(pos, pos - 1)} aria-label={`Move ${p.label} up`} title="Move up">↑</button>
                <button class="ib sm" disabled={pos === n} onClick={() => void c.movePad(pos, pos + 1)} aria-label={`Move ${p.label} down`} title="Move down">↓</button>
                <button class={`ib sm ${replacing === pos ? "on" : ""}`} onClick={() => setReplacing(replacing === pos ? null : pos)} aria-label={`Replace ${p.label}`} aria-pressed={replacing === pos} title="Replace">⇄</button>
                <button class="ib sm del" onClick={() => { setReplacing(null); const pad = { ...p, key: pos }, scene = c.s.sceneId; void c.removePad(pos); if (scene) removed(`Removed “${p.label}”`, () => inScene(scene, (s) => putPad(s, pad))); }} aria-label={`Remove ${p.label}`} title="Remove">✕</button>
              </span>
              {k ? <kbd>{k}</kbd> : null}
            </div>
          );
        })}
      </div>
      {replacing && (
        <div class="padrep">
          <span>{target?.asset_id ? <>Replacing <b>{target.label}</b>{replacing <= PAD_KEYS ? ` (key ${replacing})` : ""}: pick a sound below.</> : <>Adding at place {replacing}: pick a sound below.</>}</span>
          <button class="lnk" onClick={() => setReplacing(null)}>Cancel</button>
        </div>
      )}
      <Finder c={c} kind="fx" adventureId={adventureId} inputId="fx-find" placeholder={replacing ? "Find the new sound" : "Find a sound"}
        replace={replacing ?? undefined} onPlaced={() => setReplacing(null)} />
    </>
  );
}

/** The music's progress; a click, tap or drag on it jumps to that point (arrow keys: 10 s). */
function SeekBar({ position, duration, title, onSeek }: { position: number; duration: number; title?: string; onSeek: (fraction: number) => void }) {
  const at = (e: PointerEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return r.width ? (e.clientX - r.left) / r.width : 0; };
  const can = duration > 0;
  return (
    <div class={`progbox ${can ? "" : "off"}`} role="slider" tabIndex={can ? 0 : -1} aria-label={`Position in ${title ?? "the music"}`}
      aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(position)} aria-valuetext={`${fmt(position)} of ${fmt(duration)}`}
      title={can ? "Click to jump" : undefined}
      onPointerDown={(e) => { if (!can) return; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); onSeek(at(e)); }}
      onPointerMove={(e) => { if (can && e.buttons & 1) onSeek(at(e)); }}
      onKeyDown={(e) => {
        if (!can || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault(); e.stopPropagation();
        onSeek((position + (e.key === "ArrowRight" ? 10 : -10)) / duration);
      }}>
      <div class="prog"><i style={{ width: `${can ? (100 * position) / duration : 0}%` }} /></div>
    </div>
  );
}

function PadButton({ label, icon, k, hit, onClick }: { label: string; icon?: string; k: number; hit: boolean; onClick: () => void }) {
  const Ico = padIcon(label, icon);
  return (
    <button class={`pad ${hit ? "hit" : ""}`} onClick={onClick} title={k ? `${label} (key ${k})` : label}>
      <span class="pi"><Ico size={22} strokeWidth={1.75} aria-hidden /></span><span class="padl">{label}</span>{k ? <kbd>{k}</kbd> : null}
    </button>
  );
}

/**
 * The mood, as a segment like Normal / Fight / Success: the moods this scene's music (for the state
 * that plays) is tagged with. Always one row: when they do not all fit beside "More", the chosen
 * mood and those with the most tracks show (domain moodsInRow) and the others are behind "More",
 * together with the moods that have no music here.
 */
function MoodSeg({ c, open, setOpen }: { c: LiveController; open: boolean; setOpen: (o: boolean) => void }) {
  const pl = c.playlist();
  const count = new Map<string, number>();
  for (const id of pl.ids) if (!pl.skipped.has(id)) for (const m of c.lib.get(id)?.moods ?? []) count.set(m, (count.get(m) ?? 0) + 1);
  const all = Object.keys(DEFAULT_MOODS);
  const here = all.filter((m) => count.has(m) || m === c.s.mood);
  const none = all.filter((m) => !here.includes(m));
  const pick = (m: string) => { setOpen(false); void c.setMood(m); };

  // The menu closes with Esc (which then does not silence), a click outside it, and a change of scene.
  const menu = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); more.current?.focus(); } };
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !more.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down, true);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", down, true); };
  }, [open]);
  useEffect(() => setOpen(false), [c.s.sceneId]);
  useBack(open, () => setOpen(false));

  // Widths come from a hidden copy of the row with every mood in it, measured again when the row's
  // width changes (window, rotation) and once the fonts are in.
  const row = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ room: number; more: number; chip: Record<string, number> } | null>(null);
  const key = here.join("|");
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => {
      const chip: Record<string, number> = {};
      el.querySelectorAll<HTMLElement>(".ms-measure [data-m]").forEach((b) => { chip[b.dataset.m!] = b.getBoundingClientRect().width; });
      const next = { room: el.clientWidth, more: el.querySelector<HTMLElement>(".ms-measure .moodmore")?.getBoundingClientRect().width ?? 0, chip };
      setSize((old) => (old && JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [key]);
  // Around the chips: the segment's padding and border (3 + 1 on each side), 2 between chips, 8 before "More".
  const shown = size
    ? moodsInRow(here.map((m) => ({ mood: m, count: count.get(m) ?? 0, width: size.chip[m] ?? 0 })), c.s.mood, size.room - 8, 2, size.more + 8, none.length > 0)
    : here;
  const behind = here.filter((m) => !shown.includes(m));
  const chip = (m: string, measure = false) => (
    <button key={m} {...(measure ? { "data-m": m, tabIndex: -1 } : { "aria-pressed": m === c.s.mood, onClick: () => pick(m) })}
      class={`${m === c.s.mood ? "on" : ""} ${count.has(m) ? "" : "none"}`} style={{ "--mc": DEFAULT_MOODS[m] }}
      title={count.has(m) ? `${count.get(m)} track${count.get(m) === 1 ? "" : "s"} here` : "No music for this mood here"}>
      <span class="mdot" />{m}
    </button>
  );
  return (
    <>
      <div class="moodrow" ref={row}>
        <div class="moodseg" role="group" aria-label="Mood">{shown.map((m) => chip(m))}</div>
        {(behind.length > 0 || none.length > 0) && <button class="moodmore" ref={more} aria-expanded={open} onClick={() => setOpen(!open)} title="Other moods" aria-label="More moods">More ▾</button>}
        <div class="ms-measure" aria-hidden="true">
          <div class="moodseg">{here.map((m) => chip(m, true))}</div>
          <button class="moodmore" tabIndex={-1}>More ▾</button>
        </div>
      </div>
      {open && (
        <div class="moodmenu" data-overlay ref={menu}>
          {behind.map((m) => (
            <button key={m} onClick={() => pick(m)} title={`${count.get(m)} track${count.get(m) === 1 ? "" : "s"} here`}><span class="mdot" style={{ background: DEFAULT_MOODS[m] }} />{m}<small> {count.get(m)}</small></button>
          ))}
          {none.length > 0 && <span class="mm-say">No music here yet:</span>}
          {none.map((m) => (
            <button key={m} class="none" onClick={() => pick(m)}><span class="mdot" style={{ "--mc": DEFAULT_MOODS[m] }} />{m}</button>
          ))}
        </div>
      )}
    </>
  );
}
