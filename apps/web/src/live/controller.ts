// Live controller: turns single taps into engine calls, following the transition table in
// docs/domain-model.md. Holds LiveState (persisted locally so a reload resumes) and the
// feedback/play history used for selection.

import {
  T, emptyHistory, layerGain, levels, moodFit, newId, nextInSequence, openingMood, pickNext,
  type AmbienceElement, type Asset, type FxPad, type GameState, type History, type Scene, type SessionEvent,
  type Soundscape, type Verdict, type Weights,
} from "@moodforge/domain";
import { AudioEngine, type AssetSource, type Part } from "../audio/engine";
import * as db from "../store/db";
import { setupStore } from "../store/setupStore";
import type { Library } from "../store/library";

export interface LiveState {
  sceneId: string | null;
  state: GameState;
  mood: string;
  weights: Weights;
  mode: "tri" | "xf";
  xf: number; // music(0) .. ambience(1), slider mode
  fxFixed: number; // sounds level in slider mode (before the three faders)
  /** Slider mode: music, ambience and sounds levels, one vertical fader each (0..1). */
  faders?: Weights;
  /** Crossfade lengths in seconds (settings page): from one track to the next, and on a state change. */
  fades?: { track: number; state: number };
  main: number;
  soundscapeId: string | null;
  /** Scene whose soundscape is playing; differs from sceneId after a manual switch to another place's bed. */
  scapeSceneId: string | null;
  /** Switches and levels of ambience parts changed in this session (see `PartChange`). */
  parts: Record<string, PartChange>;
  /** When the session last had sound (epoch ms): tells a reload from a new session. */
  activeAt?: number;
  extra: AmbienceElement[];
  rated: Record<string, 1 | -1>;
}

/**
 * What the GM changed live on an ambience part, with the scene's value it was changed from. It belongs
 * to the session: a reload keeps it, a new session (SESSION_GAP_MS) starts with the scene's values.
 * Once the scene's own value is edited (Scenes tab, another device), that one counts.
 */
export interface PartChange { on?: boolean; level?: number; onFrom: boolean; levelFrom: number }

/** A session without sound for this long is over: the next Start or Resume begins a new one. */
export const SESSION_GAP_MS = 12 * 3600_000;

export interface Transient {
  started: boolean;
  /** When Start session was pressed (ms): the session clock in the top bar counts from here, on every tab. */
  startedAt: number | null;
  nowPlaying: string | null;
  position: number;
  duration: number;
  returnAt: number | null; // success auto-return, epoch ms
  hold: boolean;
  silenced: 0 | 1 | 2;
  transition: { text: string; until: number } | null;
  toast: { text: string; until: number } | null;
  /** The last thing that went wrong: stays longer, does not make way for ordinary messages, and can be closed. */
  error: { text: string; until: number } | null;
  pinged: Record<string, number>; // element id -> epoch ms of last spot
  flash: { key: number; at: number } | null;
  /** Progress of a new music take being generated from the live screen. */
  takeStatus?: string | null;
  /** A mood picked in play that none of the music for this scene and state is tagged with. */
  moodGap?: { sceneId: string; state: GameState; mood: string } | null;
  /** The device paused the sound (phone lock, call, media key); a tap brings it back. */
  interrupted?: boolean;
}

/** Sounds 1 to 8 have keys; further sounds in a scene's list are played by click. */
export const PAD_KEYS = 8;

const LS_KEY = "moodforge.live.v1";

/** What the screen says when something is chosen while everything is stopped. */
export const STOPPED_HINT = "Stopped: Resume to hear";

/** How long a message shows: longer texts take longer to read, and an error must be seen by a GM who looks at the table. */
export const toastMs = (text: string, error = false): number =>
  error ? Math.max(8000, text.length * 90) : Math.min(6000, Math.max(1800, 900 + text.length * 45));

/** After a few tracks in a row that could not play, the next try waits this long. */
const TRY_NEXT_MS = 400;

/** What the controller uses of the engine; tests put a fake in its place. */
export type LiveEngine = Pick<AudioEngine,
  | "on" | "resume" | "recover" | "preload" | "setPads" | "setLayerGains" | "setMaster" | "streamTrack" | "setStreamLevel"
  | "nowPlaying" | "playMusic" | "seekMusic" | "bridge" | "soundscape" | "setSoundscape" | "syncSoundscape" | "setElement" | "setElementLevel"
  | "partMissing" | "spotNextAt" | "playFx" | "fadeAll" | "unfade" | "hardStop" | "rms">;

/** What the controller takes from the browser: replaced in tests. */
export interface LiveDeps {
  engine: (source: AssetSource) => LiveEngine;
  storage: Pick<Storage, "getItem" | "setItem">;
  now: () => number;
}
const browser: LiveDeps = {
  engine: (source) => new AudioEngine(source),
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) },
  now: () => Date.now(),
};

export const FADE_DEFAULTS = { track: 8, state: T.stateCrossfade };
export const FADE_RANGE = { track: [1, 20], state: [0.5, 10] } as const;

const DEFAULT: LiveState = {
  sceneId: null, state: "normal", mood: "Mystery",
  weights: [0.36, 0.44, 0.2], mode: "tri", xf: 0.45, fxFixed: 0.8, main: 0.7,
  soundscapeId: null, scapeSceneId: null, parts: {}, extra: [], rated: {},
};

/** The scene, state and background something was asked for in (results that arrive later go there). */
export interface Target { sceneId: string; state: GameState; scapeSceneId: string; soundscapeId: string }

export class LiveController {
  s: LiveState;
  t: Transient = {
    started: false, startedAt: null, nowPlaying: null, position: 0, duration: 0, returnAt: null, hold: false,
    silenced: 0, transition: null, toast: null, error: null, pinged: {}, flash: null,
  };
  scenes: Scene[] = [];
  readonly sessionId = newId();
  private engine: LiveEngine | null = null;
  private listeners = new Set<() => void>();
  private history: History = emptyHistory();
  private errorStreak = 0;
  private playStart = 0;
  /** Fight opener waiting to play as the first track of the fight. */
  private pendingOpener: string | null = null;
  private playingOpener = false;
  /** The track plays from the success music: its end takes the scene back to Normal. */
  private playingStinger = false;
  /** When Success began (ms), for the return without a stinger. */
  private successAt = 0;
  private readonly deps: LiveDeps;
  private readonly now: () => number;

  constructor(readonly lib: Library, deps: Partial<LiveDeps> = {}) {
    this.deps = { ...browser, ...deps };
    this.now = this.deps.now;
    let saved: Partial<LiveState> & { elOn?: unknown; elLevel?: unknown } = {};
    try { saved = JSON.parse(this.deps.storage.getItem(LS_KEY) || "{}"); } catch { /* fresh start */ }
    // Until 2026-12 live switches were kept here for good, without the session they belonged to.
    delete saved.elOn;
    delete saved.elLevel;
    this.s = { ...DEFAULT, ...saved, parts: { ...saved.parts } };
    this.endOldSession();
    // A track that could not play because its file was not here becomes playable when the file has arrived.
    lib.onChange(() => {
      let arrived = false;
      for (const [id, m] of this.unplayable) if (m.waiting && lib.get(id) && !lib.get(id)!.remote) { this.unplayable.delete(id); arrived = true; }
      // The table sits without music because no file came in time (a second device on a slow
      // line): the first one that arrives starts it, without the GM having to press Skip.
      if (arrived && this.engine && this.t.started && this.t.silenced === 0 && !this.t.nowPlaying) void this.playNext({ fadeOut: 0.2, fadeIn: 2 });
    });
  }

  /**
   * Tracks that failed to play, with when. This is not a thumbs-down. One whose file was not in
   * this browser yet (`waiting`) comes back when the file arrives, or after two minutes for
   * another try. One that failed although its file should be here (missing from storage, broken)
   * stays out for the session: drawn again every round, it would cut the playing track each time.
   */
  private unplayable = new Map<string, { at: number; waiting: boolean }>();
  private playable(id: string) {
    const m = this.unplayable.get(id);
    if (!m) return true;
    if (m.waiting && this.now() - m.at > 120_000) { this.unplayable.delete(id); return true; }
    return false;
  }

  // ---------------------------------------------------------------- plumbing

  subscribe(f: () => void) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  private changed(persist = true) {
    if (persist) {
      if (this.sounding) this.s.activeAt = this.now();
      try { this.deps.storage.setItem(LS_KEY, JSON.stringify(this.s)); } catch { /* storage full or blocked */ }
    }
    for (const f of this.listeners) f();
  }
  /** A message on the live screen; an error stays longer and shows on the other tabs too. */
  toast(text: string, kind: "info" | "error" = "info") {
    const ms = toastMs(text, kind === "error");
    this.t[kind === "error" ? "error" : "toast"] = { text, until: this.now() + ms };
    this.changed(false);
    // Without a running session nothing else redraws the screen when the time is up.
    setTimeout(() => this.changed(false), ms + 20);
  }
  dismissError() { this.t.error = null; this.changed(false); }
  /** A message about a change; while everything is stopped it says that the change waits for Resume. */
  private say(text: string) { this.toast(this.stopped ? `${text}. ${STOPPED_HINT}` : text); }

  /** After a hard stop nothing may sound until Resume: changes only set what plays then. */
  private get stopped() { return this.t.silenced === 2; }
  /** A session runs and was not stopped. */
  get sounding() { return this.t.started && !this.stopped; }

  /** A session that ended long ago leaves no switches behind for the next one. */
  private endOldSession() {
    if (this.now() - (this.s.activeAt ?? 0) <= SESSION_GAP_MS) return;
    this.s.parts = {};
    this.s.activeAt = this.now();
  }
  private log(event: SessionEvent) {
    void db.events.add({ id: newId(), session_id: this.sessionId, at: this.now(), event }).catch(() => undefined);
  }

  get engineRef() { return this.engine; }
  scene(id = this.s.sceneId) { return this.scenes.find((s) => s.id === id) ?? null; }
  get current() { return this.scene(); }

  /** Saves of its own that are still on their way: until they are through, the scenes here are ahead of the stored ones. */
  private saving = 0;
  private stored: Scene[] | null = null;
  /** The stored scenes changed (a screen, a sync, another tab, or this controller): plays on with them. */
  takeScenes(scenes: Scene[]) {
    this.stored = scenes;
    if (!this.saving) this.takeStored();
  }
  private takeStored() {
    const s = this.stored;
    this.stored = null;
    // A copy: changes made here show at once and are stored by `saveScene`, never through a shared object.
    if (s) this.setScenes(structuredClone(s));
  }

  setScenes(scenes: Scene[]) {
    this.scenes = scenes;
    if (!this.scene()) {
      this.s.sceneId = scenes[0]?.id ?? null;
      this.s.mood = scenes[0] ? this.openMood(scenes[0]) : this.s.mood;
      this.s.soundscapeId = null;
    }
    // The background that played belonged to a scene that is gone (other scenes were loaded):
    // the current scene's takes its place. Kept, it named a scene nothing could be saved to.
    if (this.s.scapeSceneId && !this.scene(this.s.scapeSceneId)) { this.s.scapeSceneId = this.s.sceneId; this.s.soundscapeId = null; }
    // A part whose own value was edited follows the scene again.
    for (const el of scenes.flatMap((s) => s.soundscapes.flatMap((x) => x.elements))) {
      const p = this.s.parts[el.id];
      if (!p) continue;
      if (p.onFrom !== el.default_on) delete p.on;
      if (p.levelFrom !== el.level) delete p.level;
      Object.assign(p, { onFrom: el.default_on, levelFrom: el.level });
      if (p.on === undefined && p.level === undefined) delete this.s.parts[el.id];
    }
    // The background that plays follows the edit, so the screen and the sound say the same.
    if (this.sounding && this.engine?.soundscape?.scape.id === this.soundscape()?.id) void this.reloadAmbience();
    this.changed();
  }

  /** Current soundscape definition including live-added parts. */
  soundscape(): Soundscape | null {
    const sc = this.scene(this.s.scapeSceneId) ?? this.current;
    const base = sc?.soundscapes.find((x) => x.id === this.s.soundscapeId) ?? sc?.soundscapes[0];
    if (!base) return null;
    return { ...base, elements: [...base.elements, ...this.s.extra] };
  }

  elementOn(el: AmbienceElement) { return this.s.parts[el.id]?.on ?? el.default_on; }
  elementLevel(el: AmbienceElement) { return this.s.parts[el.id]?.level ?? el.level; }

  /** Remembers a live change for this session; back at the scene's value there is nothing to remember. */
  private keepPart(el: AmbienceElement, to: { on?: boolean; level?: number }) {
    const p: PartChange = { ...this.s.parts[el.id], ...to, onFrom: el.default_on, levelFrom: el.level };
    if (p.on === el.default_on) delete p.on;
    if (p.level === el.level) delete p.level;
    if (p.on === undefined && p.level === undefined) delete this.s.parts[el.id];
    else this.s.parts[el.id] = p;
  }

  /** Parts of the running background play other than the scene says. */
  get partsChanged() { return !!this.soundscape()?.elements.some((e) => this.s.parts[e.id]); }
  /** Any part does, in any scene: kept from the session before a reload. */
  get sessionChanges() { return Object.keys(this.s.parts).length > 0; }
  /** The running background's parts back to the scene's values. */
  resetParts() {
    for (const e of this.soundscape()?.elements ?? []) delete this.s.parts[e.id];
    this.toast("Ambience as the scene has it");
    this.changed();
    void this.reloadAmbience();
  }
  /** Ends the session kept from before the reload: every scene starts with its own values. */
  forgetSession() { this.s.parts = {}; this.changed(); }

  layerLevels(): Weights {
    if (this.s.mode === "tri") return levels(this.s.weights);
    return this.faders();
  }

  /** Slider mode levels; the first time from the earlier crossfader and sounds slider. */
  faders(): Weights {
    const x = this.s.xf;
    return this.s.faders ?? [Math.min(1, 2 * (1 - x)), Math.min(1, 2 * x), this.s.fxFixed];
  }

  // ---------------------------------------------------------------- start

  /** Must run from a user gesture (autoplay policy). */
  async start() {
    if (!this.engine) {
      this.engine = this.deps.engine({ blob: (id) => this.lib.blob(id), trim: (id) => this.lib.trim(id), end: (id) => this.lib.end(id) });
      this.engine.on((e) => {
        if (e.type === "track-ending") void this.onTrackEnding(e.assetId);
        else if (e.type === "track-ended") void this.onTrackEnding(e.assetId, true);
        else if (e.type === "track-error") void this.onTrackError(e.assetId, e.reason);
        else if (e.type === "spot") { this.t.pinged[e.elementId] = this.now(); this.changed(false); }
        // After a hard stop nothing sounds that could be paused; Resume wakes the device's sound too.
        else if (e.type === "interrupted" && this.sounding && !this.t.interrupted) {
          this.t.interrupted = true;
          this.playback("paused");
          this.toast("The device paused the sound. Tap to continue.");
        }
        else if (e.type === "recovered" && this.t.interrupted) {
          this.t.interrupted = false;
          this.playback("playing");
          this.toast("Sound is back");
        }
        else if (e.type === "tick") this.onTick();
      });
    }
    await this.engine.resume();
    this.t.interrupted = false;
    this.endOldSession();
    // Media keys and the lock screen control: pause = Silence (fade), play = resume.
    try {
      navigator.mediaSession?.setActionHandler("pause", () => { if (this.t.silenced === 0) this.silence(); else this.playback("paused"); });
      navigator.mediaSession?.setActionHandler("play", () => { void this.resumeFromSilence(); });
    } catch { /* not supported */ }
    this.applyLevels();
    this.engine.setMaster(this.s.main);
    this.t.started = true;
    this.t.startedAt ??= this.now();
    this.t.silenced = 0;
    this.successAt = this.now();
    this.playback("playing");
    this.engine.unfade(0.3);
    await this.startSceneAudio(T.sceneMusicFadeIn, T.sceneAmbienceCrossfade / 2);
  }

  /** Tells the device whether sound plays: the media key sends "play" only to a page that is paused. */
  private playback(state: "playing" | "paused") {
    try { if (navigator.mediaSession) navigator.mediaSession.playbackState = state; } catch { /* not supported */ }
  }

  private async startSceneAudio(musicIn: number, ambIn: number) {
    const sc = this.current;
    if (!sc || !this.engine) return;
    this.preloadPads(sc);
    await Promise.all([
      this.playNext({ fadeOut: 0.5, fadeIn: musicIn }),
      this.applySoundscape(ambIn),
    ]);
  }

  private preloadPads(sc: Scene) {
    this.engine?.setPads(sc.pads.map((p) => p.asset_id).filter((x): x is string => !!x));
  }

  /** `sync`: only what differs from what plays changes, else the background crossfades in. */
  private async applySoundscape(secs: number, sync = false) {
    const sc = this.soundscape();
    if (!this.engine || this.stopped) return;
    if (sc) { this.s.soundscapeId = sc.id; this.s.scapeSceneId ??= this.s.sceneId; }
    // Asked when the files are here: a part switched while they were loading starts as it was switched.
    const parts = (): Part[] => {
      const now = this.soundscape();
      return ((now && now.id === sc?.id ? now : sc)?.elements ?? []).map((el) => ({ el, on: this.elementOn(el), level: this.elementLevel(el) }));
    };
    await this.engine[sync ? "syncSoundscape" : "setSoundscape"](sc, secs, parts);
  }

  // ---------------------------------------------------------------- music selection

  /**
   * Tracks set aside with a thumbs-down in this scene's music for a state. Kept with the scene
   * (MusicSlot.aside), so they stay out after a reload and on the other devices, until brought back.
   * Until 2026-12 they were only remembered while the page stayed open.
   */
  private asideOf(state: GameState = this.s.state): Set<string> {
    return new Set(this.current?.slots.find((x) => x.state === state)?.aside ?? []);
  }

  /** The mood a scene opens on: its own, unless none of its normal music carries it (domain openingMood). */
  private openMood(sc: Scene): string {
    const slot = sc.slots.find((x) => x.state === "normal");
    const out = new Set(slot?.aside ?? []);
    return openingMood(sc.default_mood, (slot?.pins ?? []).filter((id) => !out.has(id)).map((id) => this.lib.get(id)?.moods));
  }

  /** Slot resolution, reduced to what exists in this step: scene slot, else the scene's normal slot. */
  private candidates(): { state: GameState; ids: string[]; mode: "sequence" | "shuffle" } {
    const sc = this.current;
    const slot = sc?.slots.find((x) => x.state === this.s.state);
    // Tracks that cannot play right now are left out: a slot left with none falls back to the normal music.
    const ok = (ids: string[]) => ids.filter((id) => this.lib.get(id)?.status === "active" && this.playable(id));
    if (slot && ok(slot.pins).length) return { state: this.s.state, ids: ok(slot.pins), mode: slot.mode };
    const normal = sc?.slots.find((x) => x.state === "normal");
    return { state: "normal", ids: ok(normal?.pins ?? []), mode: normal?.mode ?? "shuffle" };
  }

  /** A track to play next regardless of the slot's order (a new take that just arrived, or one picked from the playlist). */
  private forcedNext: string | null = null;

  /** What can play now: this scene's music for the current state (or the normal music it falls back to), and what was set aside with 👎. */
  playlist(): { state: GameState; ids: string[]; mode: "sequence" | "shuffle"; skipped: Set<string> } {
    const c = this.candidates();
    return { ...c, skipped: this.asideOf(c.state) };
  }

  /** Jumps within the playing track: 0 is its start, 1 its end. */
  seek(fraction: number) {
    if (!this.engine || !this.t.started || !this.t.nowPlaying || !this.t.duration) return;
    const to = Math.max(0, Math.min(1, fraction)) * this.t.duration;
    this.engine.seekMusic(to);
    this.t.position = to;
    this.changed(false);
  }

  /** Plays one track of the current playlist now; starts the session if it has not started. */
  async playTrack(assetId: string) {
    if (!this.candidates().ids.includes(assetId) || assetId === this.t.nowPlaying) return;
    this.forcedNext = assetId;
    if (!this.t.started) { await this.start(); return; }
    if (this.stopped) { this.say(this.lib.get(assetId)?.title ?? "This track"); return; }
    await this.playNext({ fadeOut: this.fade("track"), fadeIn: this.fade("track") });
  }

  private choose(): { next?: Asset; opener?: boolean; stinger?: boolean } {
    const c = this.candidates();
    const stinger = this.s.state === "success" && c.state === "success";
    if (this.forcedNext) {
      const f = this.lib.get(this.forcedNext);
      this.forcedNext = null;
      if (f?.status === "active") return { next: f, stinger };
    }
    const op = this.pendingOpener;
    this.pendingOpener = null;
    if (op && this.s.state === "fight" && this.lib.get(op)?.status === "active" && this.playable(op)) return { next: this.lib.get(op), opener: true };
    const h: History = { ...this.history, excluded: this.asideOf(c.state) };
    const cur = this.t.nowPlaying ?? undefined;
    // Strict: only the tracks tagged with the mood, while there are any (Norman, 2026-12-04).
    // Before, the mood was one term in the score: a fitting track heard in the last half hour, or one
    // that had waited less, lost to untagged and other tracks.
    const fit = moodFit(c.ids, (id) => this.lib.get(id)?.moods, this.s.mood, h.excluded);
    // Files in this browser first: one still downloading would make the table wait. Only among the
    // fitting ones: a fitting track still on its way beats one that does not fit.
    const here = fit.filter((id) => !this.lib.get(id)?.remote);
    const ids = here.length ? here : fit;
    const id = c.mode === "sequence"
      ? nextInSequence(c.ids, h, cur, new Set(ids))
      : pickNext(ids.map((id) => ({ id, moods: this.lib.get(id)?.moods })), this.s.mood, h, this.now(), cur)?.id;
    return { next: this.lib.get(id), stinger };
  }

  /** Counts track changes: a try after a failed track is dropped when another change came first. */
  private playSeq = 0;

  private async playNext(o: { fadeOut: number; fadeIn: number; delay?: number }, label?: string) {
    this.changed(); // what was chosen shows at once
    if (!this.engine || this.stopped) return;
    this.playSeq++;
    const { next, opener = false, stinger = false } = this.choose();
    // Only when the file is here and the change happens: until then the music that plays goes on
    // and stays named, and a track that never came does not count as played.
    const commit = () => {
      this.logPlayed();
      const prev = this.lib.get(this.t.nowPlaying)?.title;
      this.t.nowPlaying = next?.id ?? null;
      this.playingOpener = opener;
      this.playingStinger = stinger;
      this.t.position = 0;
      this.t.duration = (next?.duration_ms ?? 0) / 1000;
      this.playStart = this.now();
      if (next) this.history.played.push({ id: next.id, at: this.now() });
      if (prev && next) this.transition(label ?? `Music crossfading over the ambience from "${prev}"`, (o.delay ?? 0) + o.fadeIn);
      this.countDown();
      this.changed();
    };
    if (!next) { commit(); await this.engine.playMusic(null, o); return; }
    if (next.remote) {
      this.transition(`Fetching “${next.title}”; the music plays on`, 9);
      this.changed(false);
    }
    // The next track starts as long before this one's sound ends as the crossfade lasts, so they overlap fully.
    await this.engine.playMusic(next.id, { ...o, leadOut: opener ? T.openerHandover : this.fade("track"), onTaken: commit });
  }

  private logPlayed() {
    const id = this.t.nowPlaying;
    if (!id || !this.s.sceneId) return;
    const played_ms = this.now() - this.playStart;
    const st = this.history.stats.get(id) ?? { ups: 0, downs: 0, skips: 0, plays: 0 };
    st.plays++;
    this.history.stats.set(id, st);
    this.log({ type: "play", asset_id: id, scene_id: this.s.sceneId, layer: "music", played_ms });
  }

  private transition(text: string, secs: number) {
    this.t.transition = { text, until: this.now() + secs * 1000 };
  }

  private async onTrackEnding(assetId: string, ended = false) {
    if (assetId !== this.t.nowPlaying || this.t.silenced === 2) return;
    this.errorStreak = 0;
    // The fight opener ends on a hit: the fight music crossfades in over its last seconds, counted
    // from where its sound ends (not the file, which may run on in silence). Without a measured
    // end the "ending" event comes the same time before the end of the file.
    if (this.playingOpener) return this.playNext({ fadeOut: T.openerHandover, fadeIn: T.openerHandover });
    // Success returns to Normal when the sound of its stinger has ended (onTick), or here at the end of the file.
    if (this.s.state === "success" && !this.t.hold) { if (ended) await this.leaveSuccess(); return; }
    await this.playNext(ended ? { fadeOut: 0.2, fadeIn: 2 } : { fadeOut: this.fade("track"), fadeIn: this.fade("track") });
  }

  private async onTrackError(assetId: string, reason: "missing" | "broken") {
    const a = this.lib.get(assetId);
    this.unplayable.set(assetId, { at: this.now(), waiting: !!a?.remote });
    // It had taken the last track's place before it turned out broken: it was not played.
    if (this.t.nowPlaying === assetId) {
      this.t.nowPlaying = null;
      if (this.history.played.at(-1)?.id === assetId) this.history.played.pop();
    }
    if (!this.engine || this.stopped) return;
    // What still plays goes on until another track can take over; the search ends only when none is left.
    const playing = this.engine.nowPlaying?.assetId ?? null;
    const c = this.candidates(), aside = this.asideOf(c.state);
    if (!c.ids.some((id) => id !== playing && !aside.has(id))) {
      this.errorStreak = 0;
      this.t.nowPlaying = playing;
      const coming = [...this.unplayable.values()].some((m) => m.waiting);
      this.toast(playing ? "No other track here can play right now: this one goes on"
        : coming ? "No music here is in this browser yet: it starts when the first file has arrived"
        : "No music here can play right now", "error");
      return;
    }
    const title = a?.title ?? assetId;
    if (a?.remote) this.toast(`“${title}” has not arrived yet; playing another`);
    else this.toast(`Cannot play “${title}” (${reason === "broken" ? "the file is damaged" : "the file is missing in this browser"}); playing another`, "error");
    const seq = this.playSeq;
    if (++this.errorStreak > 3) await new Promise((r) => setTimeout(r, TRY_NEXT_MS));
    if (seq === this.playSeq) await this.playNext({ fadeOut: 0.2, fadeIn: 2 });
  }

  /** Brings sound back after the device paused it (from a tap or key). */
  async recover() {
    if (!this.engine) return;
    const ok = await this.engine.recover();
    if (ok && this.t.interrupted) { this.playback("playing"); this.toast("Sound is back"); }
    this.t.interrupted = !ok;
    this.changed(false);
  }

  private onTick() {
    const np = this.engine?.nowPlaying;
    if (np && np.assetId === this.t.nowPlaying) {
      this.t.position = np.position;
      if (np.duration) this.t.duration = np.duration;
    }
    this.countDown();
    if (this.t.returnAt && this.now() >= this.t.returnAt) void this.leaveSuccess();
    if (this.t.transition && this.now() > this.t.transition.until) this.t.transition = null;
    // Kept once a minute while it sounds, so a reload late in the evening still belongs to this session.
    this.changed(this.sounding && this.now() - (this.s.activeAt ?? 0) > 60_000);
  }

  /**
   * Success lasts as long as the sound of its stinger (T.successReturn seconds without one). Counted
   * from the playing position, so a jump or a pause by the device moves the return along.
   */
  private countDown() {
    if (this.s.state !== "success" || this.t.hold || this.stopped) { this.t.returnAt = null; return; }
    const id = this.playingStinger ? this.t.nowPlaying : null;
    const file = this.t.duration, sound = this.lib.end(id ?? "");
    const end = sound && (!file || sound < file) ? sound : file;
    this.t.returnAt = id && end ? this.now() + (end - this.t.position) * 1000 : this.successAt + T.successReturn * 1000;
  }

  // ---------------------------------------------------------------- actions

  async setScene(id: string) {
    if (id === this.s.sceneId) return;
    const sc = this.scene(id);
    if (!sc) return;
    this.s.sceneId = id;
    this.s.state = "normal";
    this.s.mood = this.openMood(sc);
    this.t.moodGap = null;
    this.t.returnAt = null;
    this.t.hold = false;
    this.pendingOpener = null;
    this.forcedNext = null;
    this.log({ type: "scene", scene_id: id });
    // The new scene's ambience always takes over, also after a manual switch (Norman, 2026-12-01).
    this.s.soundscapeId = sc.soundscapes[0]?.id ?? null;
    this.s.scapeSceneId = id;
    this.s.extra = [];
    this.say(`Scene: ${sc.name}`);
    if (!this.engine || !this.sounding) { this.changed(); return; }
    this.preloadPads(sc);
    await Promise.all([
      this.playNext({ fadeOut: T.sceneMusicFadeOut, delay: T.sceneMusicFadeOut, fadeIn: T.sceneMusicFadeIn }, "Scene change: music fades out, ambience carries over"),
      this.applySoundscape(T.sceneAmbienceCrossfade),
    ]);
  }

  async nextScene() {
    const i = this.scenes.findIndex((s) => s.id === this.s.sceneId);
    const n = this.scenes[i + 1];
    if (n) await this.setScene(n.id);
  }

  async setState(st: GameState) {
    if (st === this.s.state && st !== "success") return;
    const from = this.s.state;
    this.s.state = st;
    this.t.hold = false;
    this.pendingOpener = null;
    this.playingStinger = false;
    this.successAt = this.now();
    this.countDown();
    this.log({ type: "state", state: st });
    if (this.stopped) this.say(st[0].toUpperCase() + st.slice(1));
    if (from === "success" && st === "normal") { await this.playNext({ fadeOut: this.fade("state"), fadeIn: this.fade("state") }); return; }
    const opener = st === "fight" ? this.current?.slots.find((x) => x.state === "fight")?.opener : null;
    if (opener && this.lib.get(opener)?.status === "active") {
      this.pendingOpener = opener;
      await this.playNext({ fadeOut: this.fade("state"), fadeIn: 0.3 }, "Fight: opener, then fight music");
      return;
    }
    await this.playNext({ fadeOut: this.fade("state"), fadeIn: this.fade("state") }, `${st[0].toUpperCase() + st.slice(1)}: music crossfading`);
  }

  private async leaveSuccess() {
    if (this.s.state !== "success") return;
    this.t.returnAt = null;
    this.s.state = "normal";
    this.log({ type: "state", state: "normal" });
    this.toast("Back to Normal");
    await this.playNext({ fadeOut: this.fade("state"), fadeIn: this.fade("state") });
  }

  holdSuccess() { this.t.hold = true; this.t.returnAt = null; this.changed(false); }

  async setMood(m: string) {
    if (m === this.s.mood) return;
    this.s.mood = m;
    this.log({ type: "mood", mood: m });
    const c = this.candidates();
    const skipped = this.asideOf(c.state);
    const fits = c.ids.some((id) => !skipped.has(id) && this.lib.get(id)?.moods?.includes(m));
    this.t.moodGap = fits || !this.s.sceneId ? null : { sceneId: this.s.sceneId, state: c.state, mood: m };
    // A track that already fits the new mood plays on.
    const np = this.t.nowPlaying;
    if (fits && np && c.ids.includes(np) && this.lib.get(np)?.moods?.includes(m)) {
      this.toast(`${m}: this track fits, it plays on`);
      this.changed();
      return;
    }
    this.say(fits ? `${m} music next` : `No ${m} music here: the other music plays`);
    await this.playNext({ fadeOut: T.moodCrossfade, fadeIn: T.moodCrossfade });
  }

  private feedback(verdict: Verdict) {
    const id = this.t.nowPlaying;
    if (!id || !this.s.sceneId) return;
    const st = this.history.stats.get(id) ?? { ups: 0, downs: 0, skips: 0, plays: 0 };
    if (verdict === "up") st.ups++; else if (verdict === "down") st.downs++; else st.skips++;
    this.history.stats.set(id, st);
    this.log({
      type: "feedback", asset_id: id, scene_id: this.s.sceneId, state: this.s.state, mood: this.s.mood,
      verdict, position_ms: Math.round(this.t.position * 1000),
    });
  }

  async skip(silent = false) {
    if (!this.engine || !this.t.started) return;
    if (this.stopped) { if (!silent) this.toast(STOPPED_HINT); return; }
    this.feedback("skip");
    if (this.s.state === "success") { this.s.state = "normal"; this.t.returnAt = null; }
    const gap = T.skipGap[0] + Math.random() * (T.skipGap[1] - T.skipGap[0]);
    this.engine.bridge(T.skipAmbienceBoostDb, T.skipFadeOut + gap + 0.5);
    if (!silent) this.toast("Skipped: ambience carries the gap");
    await this.playNext({ fadeOut: T.skipFadeOut, delay: T.skipFadeOut + gap, fadeIn: T.skipFadeIn }, "Skip: ambience bridges the gap");
  }

  async rate(v: 1 | -1) {
    const id = this.t.nowPlaying;
    if (!id) return;
    // 👎 on a track that is set aside (played again from the playlist) brings it back.
    if (v === -1 && this.isAside(id)) { await this.bringBack(id); return; }
    if (this.s.rated[id] === v) { delete this.s.rated[id]; this.changed(); return; }
    this.s.rated[id] = v;
    if (v === 1) { this.feedback("up"); this.toast("Noted: more like this"); this.changed(); return; }
    this.feedback("down");
    const sc = this.current;
    const st = this.candidates().state;
    if (sc) {
      const put = (x: Scene) => { const slot = x.slots.find((y) => y.state === st); if (slot && !slot.aside?.includes(id)) slot.aside = [...(slot.aside ?? []), id]; };
      put(sc);
      if (await this.saveScene(sc.id, put)) this.toast("Not in this scene again. The playlist brings it back.");
    }
    await this.skip(true);
  }

  /** The track is set aside with a thumbs-down in the music that plays now. */
  isAside(assetId: string): boolean { return this.asideOf(this.candidates().state).has(assetId); }

  /** Takes a thumbs-down back: the track plays in this scene again. */
  async bringBack(assetId: string) {
    const sc = this.current;
    const st = this.candidates().state;
    if (!sc) return;
    const put = (x: Scene) => { const slot = x.slots.find((y) => y.state === st); if (slot?.aside) slot.aside = slot.aside.filter((y) => y !== assetId); };
    put(sc);
    if (this.s.rated[assetId] === -1) delete this.s.rated[assetId];
    if (await this.saveScene(sc.id, put)) this.toast(`${this.lib.get(assetId)?.title ?? "The track"} plays here again`);
  }

  // ---- ambience

  async toggleElement(id: string) {
    const scape = this.soundscape();
    const el = scape?.elements.find((e) => e.id === id);
    if (!scape || !el) return;
    const on = !this.elementOn(el);
    this.keepPart(el, { on });
    this.toast(this.stopped ? `${el.label} ${on ? "on" : "off"}. ${STOPPED_HINT}` : `${el.label} ${on ? "fading in" : "fading out"}`);
    this.changed();
    await this.engine?.setElement(scape.id, el, on, this.elementLevel(el));
  }

  setElementLevel(id: string, v: number) {
    const el = this.soundscape()?.elements.find((e) => e.id === id);
    if (!el) return;
    this.keepPart(el, { level: v });
    this.engine?.setElementLevel(id, v);
    this.changed();
  }

  async switchSoundscape(sceneId: string, scapeId: string) {
    if (scapeId === this.s.soundscapeId) return;
    const sc = this.scene(sceneId);
    const scape = sc?.soundscapes.find((x) => x.id === scapeId);
    if (!scape) return;
    this.s.soundscapeId = scapeId;
    this.s.scapeSceneId = sceneId;
    this.s.extra = [];
    this.log({ type: "soundscape", soundscape_id: scapeId });
    this.say(`Ambience crossfading to "${scape.name}"`);
    this.changed();
    await this.applySoundscape(T.soundscapeCrossfade);
  }

  async addElement(a: Asset) {
    await this.addPart({
      id: newId(), label: a.title, type: a.kind === "ambience_spot" ? "occasional" : "continuous",
      assets: [a.id], default_on: true, level: 0.6,
      interval_s: a.kind === "ambience_spot" ? [6, 20] : undefined, pan_range: 0.7,
    });
  }

  /**
   * Adds a part to the running background (from another background, the plan or a new file) and
   * fades it in. It stays until the background changes; a copy gets its own id, so the same part
   * can sit in two backgrounds.
   */
  async addPart(el: AmbienceElement, at?: Target) {
    const part: AmbienceElement = { ...el, id: newId(), default_on: true };
    // Asked for in a background that no longer plays (the place changed while it was generated or
    // fetched): saved there, heard when that background plays again.
    const now = this.target(); // compared in the form `at` was taken in (no background: "", not null)
    if (at && (at.soundscapeId !== now.soundscapeId || at.scapeSceneId !== now.scapeSceneId)) {
      // The scene whose background it was asked for; if that is not among the scenes, the scene it was asked in.
      const owner = this.scene(at.scapeSceneId) ?? this.scene(at.sceneId);
      const scape = owner?.soundscapes.find((x) => x.id === at.soundscapeId) ?? owner?.soundscapes[0];
      if (!owner || !scape) {
        // Generated and paid for: it must not vanish without a word.
        this.toast(`${part.label} is in your library, but the place it was made for is no longer loaded. Add it from the ambience finder.`);
        this.changed(false);
        return;
      }
      scape.elements = [...scape.elements, part];
      const saved = await this.saveScene(owner.id, (s) => {
        const sp = s.soundscapes.find((x) => x.id === scape.id) ?? s.soundscapes[0];
        if (sp && !sp.elements.some((e) => e.id === part.id)) sp.elements.push(part);
      });
      if (saved) this.toast(`${part.label} added to ${owner.name}; it plays there`);
      this.changed();
      return;
    }
    // It joins the running background in its scene and is saved there, so it stays and reaches the other devices.
    const owner = this.scene(this.s.scapeSceneId) ?? this.current;
    const scape = owner?.soundscapes.find((x) => x.id === this.s.soundscapeId) ?? owner?.soundscapes[0];
    if (owner && scape) {
      scape.elements = [...scape.elements, part];
      void this.saveScene(owner.id, (s) => {
        const sp = s.soundscapes.find((x) => x.id === scape.id) ?? s.soundscapes[0];
        if (sp && !sp.elements.some((e) => e.id === part.id)) sp.elements.push(part);
      });
    } else this.s.extra = [...this.s.extra, part];
    this.toast(this.stopped ? `${part.label} added. ${STOPPED_HINT}` : `${part.label} added, fading in`);
    this.changed();
    // A place without a background had none running: the new part starts one.
    const running = this.soundscape();
    if (this.engine && this.sounding && running && !this.engine.soundscape) await this.applySoundscape(T.elementFade, true);
    else await this.engine?.setElement(running?.id ?? "", part, true);
  }

  /**
   * The scene's sounds are an ordered list: positions 1 to 8 are the keys 1 to 8, the rest are
   * played by click. Every change renumbers the list and saves it with the scene, so it is there
   * next session too.
   */
  private async editPads(change: (pads: FxPad[]) => FxPad[], sc = this.current): Promise<boolean> {
    if (!sc) return false;
    const put = (s: Scene) => {
      const next = change([...s.pads].sort((a, b) => a.key - b.key)).map((p, i) => ({ ...p, key: i + 1 }));
      // Empty places after the eighth hold no key and no sound: drop them.
      while (next.length > PAD_KEYS && !next[next.length - 1].asset_id) next.pop();
      s.pads = next;
    };
    put(sc);
    const ok = await this.saveScene(sc.id, put);
    this.changed();
    return ok;
  }

  /**
   * Adds a sound to the current scene: into `at` (a position, replacing what is there), else onto the
   * first empty key, else at the end of the list. Returns its position, or 0 when it is there already.
   */
  async assignPad(assetId: string, label: string, at?: number, target?: Target): Promise<number> {
    // A sound asked for in another scene (the place changed while it was made) goes to that scene.
    const sc = target ? this.scene(target.sceneId) : this.current;
    if (!sc) return 0;
    const elsewhere = sc.id !== this.s.sceneId;
    const already = sc.pads.find((p) => p.asset_id === assetId);
    if (already && already.key !== at) return 0;
    let pos = 0;
    const saved = await this.editPads((pads) => {
      const pad: FxPad = { key: 0, label, asset_id: assetId };
      const free = pads.findIndex((p, i) => i < PAD_KEYS && !p.asset_id);
      const i = at ? at - 1 : free;
      if (i >= 0 && i < pads.length) pads[i] = pad; else pads.push(pad);
      pos = (i >= 0 && i < pads.length ? i : pads.length - 1) + 1;
      return pads;
    }, sc);
    if (!saved) return pos;
    if (elsewhere) { this.toast(`${label} added to the sounds of ${sc.name}`); return pos; }
    this.preloadPads(sc);
    this.toast(pos <= PAD_KEYS ? `${label} on key ${pos}` : `${label} added (no key: click to play)`);
    return pos;
  }

  /** Takes a sound off the scene. On keys 1 to 8 the place stays empty; further down the list closes up. */
  async removePad(key: number) {
    await this.editPads((pads) => {
      const i = key - 1;
      if (i < PAD_KEYS) pads[i] = { key: 0, label: "", asset_id: null };
      else pads.splice(i, 1);
      return pads;
    });
  }

  /** Moves a sound to another position: into it when it is empty, else the sounds in between shift by one. */
  async movePad(key: number, to: number) {
    if (to < 1 || to === key) return;
    await this.editPads((pads) => {
      const dest = pads[to - 1];
      if (dest && !dest.asset_id && pads[key - 1]) { pads[to - 1] = pads[key - 1]; pads[key - 1] = dest; return pads; }
      const [p] = pads.splice(key - 1, 1);
      if (!p) return pads;
      while (pads.length < to - 1) pads.push({ key: 0, label: "", asset_id: null });
      pads.splice(to - 1, 0, p);
      return pads;
    });
  }

  /**
   * The playlist in a new order (the whole list of the slot that plays now). Order counts only when
   * it plays in order, so a playlist that shuffled now plays in order. Returns the slot's state.
   */
  async reorderPlaylist(pins: string[]): Promise<GameState | null> {
    const sc = this.current;
    const st = this.candidates().state;
    const slot = sc?.slots.find((x) => x.state === st);
    if (!sc || !slot) return null;
    const wasShuffle = slot.mode !== "sequence";
    const put = (s: Scene) => { const x = s.slots.find((y) => y.state === st); if (x) { x.pins = [...pins]; x.mode = "sequence"; } };
    put(sc);
    if ((await this.saveScene(sc.id, put)) && wasShuffle) this.toast("The playlist now plays in this order");
    this.changed();
    return st;
  }

  /**
   * Tags a track with a mood or takes the tag off (dragged across the playlist's divider): the
   * track's own label in the library, so it holds in every scene. What plays now plays on.
   */
  async tagMood(assetId: string, mood: string, on: boolean): Promise<Asset | null> {
    const a = this.lib.get(assetId);
    if (!a) return null;
    const moods = (a.moods ?? []).filter((m) => m !== mood);
    if (on) moods.push(mood);
    const next = { ...a, moods };
    await this.lib.update(next);
    if (on && this.t.moodGap?.mood === mood) this.t.moodGap = null;
    this.toast(on ? `${a.title}: now ${mood} music` : `${a.title}: no longer ${mood} music`);
    return next;
  }

  /** Changes one scene in the stored scenes the same way as in memory. False (and a word to the GM) when it could not be stored. */
  private async saveScene(sceneId: string, change: (s: Scene) => void): Promise<boolean> {
    this.saving++;
    try {
      await setupStore.update((x) => { const s = x.scenes.find((y) => y.id === sceneId); if (!s) return false; change(s); });
      return true;
    } catch (e) {
      this.toast(`Not saved, it holds until the app is reloaded: ${(e as Error).message}`);
      return false;
    } finally {
      this.saving--;
      if (!this.saving) this.takeStored();
    }
  }

  /** Crossfade length in seconds; tracks fade 8 s by default (was 4), state changes 2 s. */
  fade(kind: "track" | "state"): number {
    return this.s.fades?.[kind] ?? FADE_DEFAULTS[kind];
  }
  setFade(kind: "track" | "state", secs: number) {
    const [lo, hi] = FADE_RANGE[kind];
    this.s.fades = { ...FADE_DEFAULTS, ...this.s.fades, [kind]: Math.min(hi, Math.max(lo, Math.round(secs * 2) / 2)) };
    this.changed();
  }

  /** Where something asked for now belongs: scene, state and running background at this moment. */
  target(): Target {
    return { sceneId: this.s.sceneId ?? "", state: this.s.state, scapeSceneId: this.s.scapeSceneId ?? this.s.sceneId ?? "", soundscapeId: this.s.soundscapeId ?? "" };
  }
  /** Whether that scene and state still play. */
  isCurrent(at: Target) { return at.sceneId === this.s.sceneId && at.state === this.s.state; }

  setTakeStatus(text: string | null) { this.t.takeStatus = text; this.changed(false); }
  dismissMoodGap() { this.t.moodGap = null; this.changed(false); }

  /**
   * A new take for the music that plays now: joins the current state's slot of this scene (saved,
   * so it stays) and crossfades in at once.
   */
  async addTake(assetId: string, at?: Target) {
    // Saved where it was asked for; it crossfades in only if that scene and state still play.
    const sc = at ? this.scene(at.sceneId) : this.current;
    if (!sc) return;
    const state = at?.state ?? this.s.state;
    const put = (s: Scene) => {
      let slot = s.slots.find((x) => x.state === state);
      if (!slot) { slot = { state, pins: [], mode: "shuffle" }; s.slots.push(slot); }
      if (!slot.pins.includes(assetId)) slot.pins = [...slot.pins, assetId];
    };
    put(sc);
    const saved = await this.saveScene(sc.id, put);
    if (sc.id !== this.s.sceneId || state !== this.s.state) {
      if (saved) this.toast(`New take added to ${sc.name} · ${state}; it plays when that comes up`);
      this.changed();
      return;
    }
    if (this.lib.get(assetId)?.moods?.includes(this.t.moodGap?.mood ?? "")) this.t.moodGap = null;
    this.forcedNext = assetId;
    await this.playNext({ fadeOut: this.fade("track"), fadeIn: this.fade("track") }, "New take crossfading in");
  }

  /** Assets the running background already uses (to leave them out of proposals). */
  partAssets(): Set<string> {
    return new Set((this.soundscape()?.elements ?? []).flatMap((e) => e.assets));
  }

  // ---- fx

  async fx(assetId: string | null, key?: number) {
    if (!assetId) return;
    if (!this.t.started) await this.start();
    // Silence holds until Resume, for a single sound too.
    if (this.t.silenced) { this.toast(this.stopped ? STOPPED_HINT : "Silence is on: Resume to hear"); return; }
    if (key) { this.t.flash = { key, at: this.now() }; this.changed(false); }
    // A file that is here only has to be read and decoded the first time, which takes a moment, not
    // a download: it gets that moment. One still on its way from the server does not hold the key.
    const here = !!this.lib.get(assetId) && !this.lib.get(assetId)!.remote;
    const r = await this.engine?.playFx(assetId, here);
    if (r === "loading") this.toast(here ? "This sound is still being prepared; press again in a moment" : "This sound is still downloading; press again in a moment");
    else if (r === "missing") this.toast("Sound not available here (not downloaded yet, and no connection?)", "error");
    else if (r === "held") this.toast("The device holds the sound: press Continue, then the sound again");
  }

  async pad(key: number) {
    const p = this.current?.pads.find((x) => x.key === key);
    if (p) await this.fx(p.asset_id, key);
  }

  // ---- levels

  /** Bus gains: gentle curve from relative levels (domain `layerGain`). */
  layerGains(): Weights { return this.layerLevels().map(layerGain) as Weights; }
  applyLevels() { this.engine?.setLayerGains(this.layerGains()); }
  setWeights(w: Weights) { this.s.weights = w; this.applyLevels(); this.changed(); }
  setMode(m: "tri" | "xf") { this.s.mode = m; this.applyLevels(); this.changed(); }
  setXf(v: number) { this.s.xf = v; this.applyLevels(); this.changed(); }
  setFxFixed(v: number) { this.s.fxFixed = v; this.applyLevels(); this.changed(); }
  setFader(i: 0 | 1 | 2, v: number) {
    const f = [...this.faders()] as Weights;
    f[i] = v;
    this.s.faders = f;
    this.applyLevels();
    this.changed();
  }
  setMain(v: number) { this.s.main = v; this.engine?.setMaster(v); this.changed(); }

  // ---- silence

  /** First press: fade all over 2 s. Second press: hard stop. */
  silence() {
    if (!this.engine) return;
    if (this.t.silenced === 0) { this.engine.fadeAll(T.silenceFade); this.t.silenced = 1; this.playback("paused"); this.toast("Silence: fading out. Press again to stop."); }
    else if (this.t.silenced === 1) { this.stopNow(); return; }
    this.changed(false);
  }

  /** Hard stop now, from any stage (second Silence press, "Stop now", leaving everything). */
  stopNow() {
    if (!this.engine || this.t.silenced === 2) return;
    this.engine.hardStop();
    this.t.silenced = 2;
    this.t.nowPlaying = null;
    this.t.position = this.t.duration = 0;
    this.t.interrupted = false;
    this.t.transition = null;
    // The moment of a success has passed with its music: Resume plays the scene's normal music.
    if (this.s.state === "success" && !this.t.hold) this.s.state = "normal";
    this.countDown();
    this.playback("paused");
    this.toast("Stopped");
    this.changed(false);
  }

  async resumeFromSilence() {
    if (!this.engine) return;
    const was = this.t.silenced;
    this.t.silenced = 0;
    // The device may have paused the sound in the meantime; this tap wakes it.
    this.t.interrupted = !(await this.engine.recover());
    if (this.t.silenced) return; // silenced again meanwhile
    this.playback("playing");
    this.engine.unfade(was === 2 ? 0.3 : T.silenceFade);
    if (was === 2) {
      this.endOldSession();
      this.successAt = this.now();
      await this.startSceneAudio(T.sceneMusicFadeIn, T.sceneAmbienceCrossfade / 2);
    }
    this.changed(false);
  }

  /** After edits in the scenes, and on the way back to the live screen: what plays goes on, only what was changed changes. */
  async reloadAmbience() { if (this.sounding) await this.applySoundscape(1, true); }
}
