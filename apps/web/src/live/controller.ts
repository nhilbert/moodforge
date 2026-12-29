// Live controller: turns single taps into engine calls, following the transition table in
// docs/domain-model.md. Holds LiveState (persisted locally so a reload resumes) and the
// feedback/play history used for selection.

import {
  T, emptyHistory, layerGain, levels, moodFit, newId, nextInSequence, openingMood, pickNext,
  type AmbienceElement, type Asset, type FxPad, type GameState, type History, type Scene, type SessionEvent,
  type Soundscape, type Verdict, type Weights,
} from "@moodforge/domain";
import { AudioEngine } from "../audio/engine";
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
  elOn: Record<string, boolean>;
  elLevel: Record<string, number>;
  extra: AmbienceElement[];
  rated: Record<string, 1 | -1>;
}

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
  toast: { text: string; at: number } | null;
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

export const FADE_DEFAULTS = { track: 8, state: T.stateCrossfade };
export const FADE_RANGE = { track: [1, 20], state: [0.5, 10] } as const;

const DEFAULT: LiveState = {
  sceneId: null, state: "normal", mood: "Mystery",
  weights: [0.36, 0.44, 0.2], mode: "tri", xf: 0.45, fxFixed: 0.8, main: 0.7,
  soundscapeId: null, scapeSceneId: null, elOn: {}, elLevel: {}, extra: [], rated: {},
};

/** The scene, state and background something was asked for in (results that arrive later go there). */
export interface Target { sceneId: string; state: GameState; scapeSceneId: string; soundscapeId: string }

export class LiveController {
  s: LiveState;
  t: Transient = {
    started: false, startedAt: null, nowPlaying: null, position: 0, duration: 0, returnAt: null, hold: false,
    silenced: 0, transition: null, toast: null, pinged: {}, flash: null,
  };
  scenes: Scene[] = [];
  readonly sessionId = newId();
  private engine: AudioEngine | null = null;
  private listeners = new Set<() => void>();
  private history: History = emptyHistory();
  private errorStreak = 0;
  private playStart = 0;
  /** Fight opener waiting to play as the first track of the fight. */
  private pendingOpener: string | null = null;
  private playingOpener = false;

  constructor(readonly lib: Library) {
    let saved: Partial<LiveState> = {};
    try { saved = JSON.parse(localStorage.getItem(LS_KEY) || "{}"); } catch { /* fresh start */ }
    this.s = { ...DEFAULT, ...saved };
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
    if (m.waiting && Date.now() - m.at > 120_000) { this.unplayable.delete(id); return true; }
    return false;
  }

  // ---------------------------------------------------------------- plumbing

  subscribe(f: () => void) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  private changed(persist = true) {
    if (persist) { try { localStorage.setItem(LS_KEY, JSON.stringify(this.s)); } catch { /* storage full or blocked */ } }
    for (const f of this.listeners) f();
  }
  toast(text: string) { this.t.toast = { text, at: Date.now() }; this.changed(false); }
  private log(event: SessionEvent) {
    void db.events.add({ id: newId(), session_id: this.sessionId, at: Date.now(), event }).catch(() => undefined);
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
    this.changed();
  }

  /** Current soundscape definition including live-added parts. */
  soundscape(): Soundscape | null {
    const sc = this.scene(this.s.scapeSceneId) ?? this.current;
    const base = sc?.soundscapes.find((x) => x.id === this.s.soundscapeId) ?? sc?.soundscapes[0];
    if (!base) return null;
    return { ...base, elements: [...base.elements, ...this.s.extra] };
  }

  elementOn(el: AmbienceElement) { return this.s.elOn[el.id] ?? el.default_on; }
  elementLevel(el: AmbienceElement) { return this.s.elLevel[el.id] ?? el.level; }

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
      this.engine = new AudioEngine({ blob: (id) => this.lib.blob(id), trim: (id) => this.lib.trim(id), end: (id) => this.lib.end(id) });
      this.engine.on((e) => {
        if (e.type === "track-ending") void this.onTrackEnding(e.assetId);
        else if (e.type === "track-ended") void this.onTrackEnding(e.assetId, true);
        else if (e.type === "track-error") void this.onTrackError(e.assetId);
        else if (e.type === "spot") { this.t.pinged[e.elementId] = Date.now(); this.changed(false); }
        else if (e.type === "interrupted" && this.t.started && !this.t.interrupted) {
          this.t.interrupted = true;
          this.toast("The device paused the sound. Tap to continue.");
          this.changed(false);
        }
        else if (e.type === "tick") this.onTick();
      });
    }
    await this.engine.resume();
    this.t.interrupted = false;
    // Media keys and the lock screen control: pause = Silence (fade), play = resume.
    try {
      navigator.mediaSession?.setActionHandler("pause", () => { if (this.t.silenced === 0) this.silence(); });
      navigator.mediaSession?.setActionHandler("play", () => { void this.resumeFromSilence(); });
    } catch { /* not supported */ }
    this.applyLevels();
    this.engine.setMaster(this.s.main);
    this.t.started = true;
    this.t.startedAt ??= Date.now();
    this.t.silenced = 0;
    this.engine.unfade(0.3);
    await this.startSceneAudio(T.sceneMusicFadeIn, T.sceneAmbienceCrossfade / 2);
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
    void this.engine?.preload(sc.pads.map((p) => p.asset_id).filter((x): x is string => !!x));
  }

  private async applySoundscape(secs: number) {
    const sc = this.soundscape();
    if (!this.engine) return;
    if (sc) { this.s.soundscapeId = sc.id; this.s.scapeSceneId ??= this.s.sceneId; }
    const on: Record<string, boolean> = {};
    const lv: Record<string, number> = {};
    for (const el of sc?.elements ?? []) { on[el.id] = this.elementOn(el); lv[el.id] = this.elementLevel(el); }
    await this.engine.setSoundscape(sc, secs, on, lv);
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
    await this.playNext({ fadeOut: this.fade("track"), fadeIn: this.fade("track") });
  }

  private choose(): Asset | undefined {
    if (this.forcedNext) {
      const f = this.lib.get(this.forcedNext);
      this.forcedNext = null;
      if (f?.status === "active") { this.playingOpener = false; return f; }
    }
    const op = this.pendingOpener;
    this.pendingOpener = null;
    this.playingOpener = false;
    if (op && this.s.state === "fight" && this.lib.get(op)?.status === "active") {
      this.playingOpener = true;
      return this.lib.get(op);
    }
    const c = this.candidates();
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
      : pickNext(ids.map((id) => ({ id, moods: this.lib.get(id)?.moods })), this.s.mood, h, Date.now(), cur)?.id;
    return this.lib.get(id);
  }

  /** Counts track changes: a change still waiting for its file is superseded by a later one. */
  private playSeq = 0;

  private async playNext(o: { fadeOut: number; fadeIn: number; delay?: number }, label?: string) {
    if (!this.engine) return;
    const seq = ++this.playSeq;
    const next = this.choose();
    const opts = { ...o, leadOut: this.playingOpener ? T.openerHandover : this.fade("track") };
    const commit = (withTransition: boolean) => {
      this.logPlayed();
      const prev = this.lib.get(this.t.nowPlaying)?.title;
      this.t.nowPlaying = next?.id ?? null;
      this.t.position = 0;
      this.t.duration = (next?.duration_ms ?? 0) / 1000;
      this.playStart = Date.now();
      if (next) this.history.played.push({ id: next.id, at: Date.now() });
      if (withTransition && prev && next) this.transition(label ?? `Music crossfading over the ambience from "${prev}"`, (o.delay ?? 0) + o.fadeIn);
      this.changed();
    };
    if (next?.remote) {
      // Not in this browser yet: the music that plays goes on and stays named until the file is here.
      this.transition(`Fetching “${next.title}”; the music plays on`, 9);
      this.changed(false);
      await this.engine.playMusic(next.id, opts);
      if (seq === this.playSeq && this.engine.nowPlaying?.assetId === next.id) commit(false);
      return;
    }
    commit(true);
    // The next track starts as long before this one's sound ends as the crossfade lasts, so they overlap fully.
    await this.engine.playMusic(next?.id ?? null, opts);
  }

  private logPlayed() {
    const id = this.t.nowPlaying;
    if (!id || !this.s.sceneId) return;
    const played_ms = Date.now() - this.playStart;
    const st = this.history.stats.get(id) ?? { ups: 0, downs: 0, skips: 0, plays: 0 };
    st.plays++;
    this.history.stats.set(id, st);
    this.log({ type: "play", asset_id: id, scene_id: this.s.sceneId, layer: "music", played_ms });
  }

  private transition(text: string, secs: number) {
    this.t.transition = { text, until: Date.now() + secs * 1000 };
  }

  private async onTrackEnding(assetId: string, ended = false) {
    if (assetId !== this.t.nowPlaying || this.t.silenced === 2) return;
    this.errorStreak = 0;
    // The fight opener ends on a hit: the fight music crossfades in over its last seconds, counted
    // from where its sound ends (not the file, which may run on in silence). Without a measured
    // end the "ending" event comes the same time before the end of the file.
    if (this.playingOpener) return this.playNext({ fadeOut: T.openerHandover, fadeIn: T.openerHandover });
    // A success stinger plays to its end, then music returns to normal.
    if (this.s.state === "success") {
      if (!ended) return;
      if (!this.t.hold) return this.leaveSuccess();
    }
    await this.playNext(ended ? { fadeOut: 0.2, fadeIn: 2 } : { fadeOut: this.fade("track"), fadeIn: this.fade("track") });
  }

  private async onTrackError(assetId: string) {
    const a = this.lib.get(assetId);
    this.unplayable.set(assetId, { at: Date.now(), waiting: !!a?.remote });
    if (++this.errorStreak > 3) {
      this.errorStreak = 0;
      if (this.t.nowPlaying === assetId) this.t.nowPlaying = null;
      const coming = [...this.unplayable.values()].some((m) => m.waiting);
      this.toast(coming ? "No music here is in this browser yet: it starts when the first file has arrived" : "No music here can play right now");
      this.changed(false);
      return;
    }
    this.toast(`Cannot play "${a?.title ?? assetId}" now; playing another`);
    await this.playNext({ fadeOut: 0.2, fadeIn: 2 });
  }

  /** Brings sound back after the device paused it (from a tap or key). */
  async recover() {
    if (!this.engine) return;
    const ok = await this.engine.recover();
    this.t.interrupted = !ok;
    if (ok) this.toast("Sound is back");
    this.changed(false);
  }

  private onTick() {
    const np = this.engine?.nowPlaying;
    if (np && np.assetId === this.t.nowPlaying) {
      this.t.position = np.position;
      if (np.duration) this.t.duration = np.duration;
    }
    if (this.t.returnAt && !this.t.hold && Date.now() >= this.t.returnAt) void this.leaveSuccess();
    if (this.t.transition && Date.now() > this.t.transition.until) this.t.transition = null;
    this.changed(false);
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
    this.log({ type: "scene", scene_id: id });
    // The new scene's ambience always takes over, also after a manual switch (Norman, 2026-12-01).
    this.s.soundscapeId = sc.soundscapes[0]?.id ?? null;
    this.s.scapeSceneId = id;
    this.s.extra = [];
    this.toast(`Scene: ${sc.name}`);
    if (!this.engine || !this.t.started) { this.changed(); return; }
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
    this.t.returnAt = st === "success" ? Date.now() + T.successReturn * 1000 : null;
    this.log({ type: "state", state: st });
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
    this.toast(fits ? `${m} music next` : `No ${m} music here: the other music plays`);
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
    const el = this.soundscape()?.elements.find((e) => e.id === id);
    if (!el) return;
    const on = !this.elementOn(el);
    this.s.elOn[id] = on;
    this.toast(`${el.label} ${on ? "fading in" : "fading out"}`);
    this.changed();
    await this.engine?.setElement({ ...el, level: this.elementLevel(el) }, on);
  }

  setElementLevel(id: string, v: number) {
    this.s.elLevel[id] = v;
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
    this.toast(`Ambience crossfading to "${scape.name}"`);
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
    this.s.elOn[part.id] = true;
    this.toast(`${part.label} added, fading in`);
    this.changed();
    await this.engine?.setElement(part, true);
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
    void this.engine?.preload([assetId]);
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
    if (key) { this.t.flash = { key, at: Date.now() }; this.changed(false); }
    // A file that is here only has to be read and decoded the first time, which takes a moment, not
    // a download: it gets that moment. One still on its way from the server does not hold the key.
    const here = !!this.lib.get(assetId) && !this.lib.get(assetId)!.remote;
    const r = await this.engine?.playFx(assetId, here);
    if (r === "loading") this.toast(here ? "This sound is still being prepared; press again in a moment" : "This sound is still downloading; press again in a moment");
    else if (r === "missing") this.toast("Sound not available here (not downloaded yet, and no connection?)");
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
    if (this.t.silenced === 0) { this.engine.fadeAll(T.silenceFade); this.t.silenced = 1; this.toast("Silence: fading out. Press again to stop."); }
    else if (this.t.silenced === 1) { this.stopNow(); return; }
    this.changed(false);
  }

  /** Hard stop now, from any stage (second Silence press, "Stop now", leaving everything). */
  stopNow() {
    if (!this.engine || this.t.silenced === 2) return;
    this.engine.hardStop();
    this.t.silenced = 2;
    this.t.nowPlaying = null;
    this.toast("Stopped");
    this.changed(false);
  }

  async resumeFromSilence() {
    if (!this.engine) return;
    if (this.t.interrupted) await this.recover();
    const was = this.t.silenced;
    this.t.silenced = 0;
    this.engine.unfade(was === 2 ? 0.3 : T.silenceFade);
    if (was === 2) await this.startSceneAudio(T.sceneMusicFadeIn, T.sceneAmbienceCrossfade / 2);
    this.changed(false);
  }

  /** Re-read scene data after edits in setup; keeps playing what plays. */
  async reloadAmbience() { if (this.t.started) await this.applySoundscape(1); }
}
