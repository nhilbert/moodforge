// Live controller: what the screens call and draw. It holds the live state and the scenes, starts the
// session, changes the scene, and answers for Silence, the hard stop and interruptions: those cut across
// everything that sounds, so they stay together here. The rest has a file of its own:
//
//   music.ts      changes of track, tracks that cannot play, states (selection.ts: what plays next)
//   ambience.ts   the background and its parts
//   pads.ts       the sounds on keys, and their order
//   sceneMusic.ts thumbs, playlist order, new takes: changes to the scene's music
//   sceneSaves.ts storing what was changed in play
//   session.ts    the live state in this browser, so a reload resumes
//
// These know the controller only as `LiveHost` (host.ts). States follow the transition table in
// docs/domain-model.md.

import {
  T, layerGain, levels, newId, type AmbienceElement, type Asset, type GameState, type Scene, type SessionEvent, type Weights,
} from "@moodforge/domain";
import { AudioEngine, type AssetSource } from "../audio/engine";
import * as db from "../store/db";
import type { Library } from "../store/library";
import { LiveAmbience } from "./ambience";
import type { LiveEngine, LiveHost } from "./host";
import { LiveMusic } from "./music";
import { Pads } from "./pads";
import { SceneMusic } from "./sceneMusic";
import { SceneSaves } from "./sceneSaves";
import { TrackSelection } from "./selection";
import { endOldSession, loadSession, saveSession, type LiveStorage } from "./session";
import { FADE_DEFAULTS, FADE_RANGE, STOPPED_HINT, targetOf, toastMs, type LiveState, type Target, type Transient } from "./state";

export type { LiveEngine } from "./host";
export {
  FADE_DEFAULTS, FADE_RANGE, PAD_KEYS, SESSION_GAP_MS, STOPPED_HINT, toastMs,
  type LiveState, type PartChange, type Target, type Transient,
} from "./state";

/** What the controller takes from the browser: replaced in tests. */
export interface LiveDeps {
  engine: (source: AssetSource) => LiveEngine;
  storage: LiveStorage;
  now: () => number;
}
const browser: LiveDeps = {
  engine: (source) => new AudioEngine(source),
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) },
  now: () => Date.now(),
};

export class LiveController {
  /** The parts hold these two objects: they are changed, never replaced. */
  readonly s: LiveState;
  readonly t: Transient = {
    started: false, startedAt: null, nowPlaying: null, position: 0, duration: 0, returnAt: null, hold: false,
    silenced: 0, transition: null, toast: null, error: null, pinged: {}, flash: null,
  };
  scenes: Scene[] = [];
  readonly sessionId = newId();
  private engine: LiveEngine | null = null;
  private listeners = new Set<() => void>();
  private readonly deps: LiveDeps;
  private readonly now: () => number;
  private readonly saves: SceneSaves;
  private readonly selection: TrackSelection;
  private readonly music: LiveMusic;
  private readonly sceneMusic: SceneMusic;
  private readonly ambience: LiveAmbience;
  private readonly pads: Pads;

  constructor(readonly lib: Library, deps: Partial<LiveDeps> = {}) {
    this.deps = { ...browser, ...deps };
    this.now = this.deps.now;
    this.s = loadSession(this.deps.storage);
    endOldSession(this.s, this.now());
    const host = this.host();
    this.saves = new SceneSaves((scenes) => this.setScenes(scenes), (text) => this.toast(text));
    this.selection = new TrackSelection(host);
    this.music = new LiveMusic(host, this.selection);
    this.sceneMusic = new SceneMusic(host, this.saves, this.selection, this.music);
    this.ambience = new LiveAmbience(host, this.saves);
    this.pads = new Pads(host, this.saves);
    lib.onChange(() => this.music.filesChanged());
  }

  /** What the parts may use of this controller. */
  private host(): LiveHost {
    const c = this;
    return {
      s: c.s, t: c.t, lib: c.lib,
      get engine() { return c.engine; },
      get current() { return c.current; },
      get stopped() { return c.stopped; },
      get sounding() { return c.sounding; },
      now: c.now,
      scene: (id) => c.scene(id),
      start: () => c.start(),
      changed: (persist) => c.changed(persist),
      toast: (text, kind) => c.toast(text, kind),
      say: (text) => c.say(text),
      log: (event) => c.log(event),
      fade: (kind) => c.fade(kind),
    };
  }

  // ---------------------------------------------------------------- plumbing

  subscribe(f: () => void) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  private changed(persist = true) {
    if (persist) {
      if (this.sounding) this.s.activeAt = this.now();
      saveSession(this.deps.storage, this.s);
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

  private log(event: SessionEvent) {
    void db.events.add({ id: newId(), session_id: this.sessionId, at: this.now(), event }).catch(() => undefined);
  }

  get engineRef() { return this.engine; }
  scene(id = this.s.sceneId) { return this.scenes.find((s) => s.id === id) ?? null; }
  get current() { return this.scene(); }

  // ---------------------------------------------------------------- scenes

  /** The stored scenes changed (a screen, a sync, another tab, or this controller): plays on with them. */
  takeScenes(scenes: Scene[]) { this.saves.take(scenes); }

  setScenes(scenes: Scene[]) {
    this.scenes = scenes;
    // The scene in play is gone: another takes over with all it has, as when the GM changes scenes.
    const moved = !this.scene() && !!(this.s.sceneId || scenes.length);
    if (moved) {
      this.s.state = "normal";
      this.t.moodGap = null;
      this.t.returnAt = null;
      this.t.hold = false;
      this.s.extra = [];
      this.selection.clear();
      this.s.sceneId = scenes[0]?.id ?? null;
      this.s.mood = scenes[0] ? this.selection.openMood(scenes[0]) : this.s.mood;
      this.s.soundscapeId = null;
    }
    // The background that played belonged to a scene that is gone (other scenes were loaded):
    // the current scene's takes its place. Kept, it named a scene nothing could be saved to.
    if (this.s.scapeSceneId && !this.scene(this.s.scapeSceneId)) { this.s.scapeSceneId = this.s.sceneId; this.s.soundscapeId = null; }
    this.ambience.followEdits(scenes);
    // The background that plays follows the edit, so the screen and the sound say the same.
    // One that was removed (here or on another device) stops; a new one still loading is left alone.
    const plays = this.engine?.soundscape?.scape.id;
    const gone = !!plays && !scenes.some((s) => s.soundscapes.some((x) => x.id === plays));
    if (this.sounding && (gone || plays === this.soundscape()?.id)) void this.reloadAmbience();
    if (moved && this.sounding) void this.music.playNext({ fadeOut: T.sceneMusicFadeOut, delay: T.sceneMusicFadeOut, fadeIn: T.sceneMusicFadeIn });
    this.changed();
  }

  async setScene(id: string) {
    if (id === this.s.sceneId) return;
    const sc = this.scene(id);
    if (!sc) return;
    this.s.sceneId = id;
    this.s.state = "normal";
    this.s.mood = this.selection.openMood(sc);
    this.t.moodGap = null;
    this.t.returnAt = null;
    this.t.hold = false;
    this.selection.clear();
    this.log({ type: "scene", scene_id: id });
    // The new scene's ambience always takes over, also after a manual switch (Norman, 2026-12-01).
    this.s.soundscapeId = sc.soundscapes[0]?.id ?? null;
    this.s.scapeSceneId = id;
    this.s.extra = [];
    this.say(`Scene: ${sc.name}`);
    if (!this.engine || !this.sounding) { this.changed(); return; }
    this.pads.preload(sc);
    await Promise.all([
      this.music.playNext({ fadeOut: T.sceneMusicFadeOut, delay: T.sceneMusicFadeOut, fadeIn: T.sceneMusicFadeIn }, "Scene change: music fades out, ambience carries over"),
      this.ambience.apply(T.sceneAmbienceCrossfade),
    ]);
  }

  async nextScene() {
    const i = this.scenes.findIndex((s) => s.id === this.s.sceneId);
    const n = this.scenes[i + 1];
    if (n) await this.setScene(n.id);
  }

  // ---------------------------------------------------------------- start

  /** Must run from a user gesture (autoplay policy). */
  async start() {
    if (!this.engine) {
      this.engine = this.deps.engine({ blob: (id) => this.lib.blob(id), trim: (id) => this.lib.trim(id), end: (id) => this.lib.end(id) });
      this.engine.on((e) => {
        if (e.type === "track-ending") void this.music.onTrackEnding(e.assetId);
        else if (e.type === "track-ended") void this.music.onTrackEnding(e.assetId, true);
        else if (e.type === "track-error") void this.music.onTrackError(e.assetId, e.reason);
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
    endOldSession(this.s, this.now());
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
    this.music.began();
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
    this.pads.preload(sc);
    await Promise.all([
      this.music.playNext({ fadeOut: 0.5, fadeIn: musicIn }),
      this.ambience.apply(ambIn),
    ]);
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
    this.music.tick();
    if (this.t.transition && this.now() > this.t.transition.until) this.t.transition = null;
    // Kept once a minute while it sounds, so a reload late in the evening still belongs to this session.
    this.changed(this.sounding && this.now() - (this.s.activeAt ?? 0) > 60_000);
  }

  // ---------------------------------------------------------------- music

  // The browser tests (e2e/live.mjs) read these two.
  get unplayable() { return this.selection.unplayable; }
  candidates() { return this.selection.candidates(); }

  playlist() { return this.selection.playlist(); }
  seek(fraction: number) { this.music.seek(fraction); }
  playTrack(assetId: string) { return this.music.playTrack(assetId); }
  setState(st: GameState) { return this.music.setState(st); }
  holdSuccess() { this.music.holdSuccess(); }
  setMood(m: string) { return this.music.setMood(m); }
  skip(silent = false) { return this.music.skip(silent); }

  rate(v: 1 | -1) { return this.sceneMusic.rate(v); }
  isAside(assetId: string) { return this.sceneMusic.isAside(assetId); }
  bringBack(assetId: string) { return this.sceneMusic.bringBack(assetId); }
  reorderPlaylist(pins: string[]) { return this.sceneMusic.reorder(pins); }
  tagMood(assetId: string, mood: string, on: boolean) { return this.sceneMusic.tagMood(assetId, mood, on); }
  addTake(assetId: string, at?: Target) { return this.sceneMusic.addTake(assetId, at); }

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
  target(): Target { return targetOf(this.s); }
  /** Whether that scene and state still play. */
  isCurrent(at: Target) { return at.sceneId === this.s.sceneId && at.state === this.s.state; }

  setTakeStatus(text: string | null) { this.t.takeStatus = text; this.changed(false); }
  dismissMoodGap() { this.t.moodGap = null; this.changed(false); }

  // ---------------------------------------------------------------- ambience

  soundscape() { return this.ambience.soundscape(); }
  elementOn(el: AmbienceElement) { return this.ambience.elementOn(el); }
  elementLevel(el: AmbienceElement) { return this.ambience.elementLevel(el); }
  get partsChanged() { return this.ambience.partsChanged; }
  get sessionChanges() { return this.ambience.sessionChanges; }
  /** Sound played here minutes ago, and this page has not started yet: it was reloaded in the middle of a session. */
  get interruptedJustNow() { return !this.t.started && this.now() - (this.s.activeAt ?? 0) < 10 * 60_000; }
  resetParts() { this.ambience.resetParts(); }
  forgetSession() { this.ambience.forgetSession(); }
  toggleElement(id: string) { return this.ambience.toggleElement(id); }
  setElementLevel(id: string, v: number) { this.ambience.setElementLevel(id, v); }
  switchSoundscape(sceneId: string, scapeId: string) { return this.ambience.switchTo(sceneId, scapeId); }
  addElement(a: Asset) { return this.ambience.addElement(a); }
  addPart(el: AmbienceElement, at?: Target) { return this.ambience.addPart(el, at); }
  partAssets() { return this.ambience.partAssets(); }
  reloadAmbience() { return this.ambience.reload(); }

  // ---------------------------------------------------------------- sounds

  assignPad(assetId: string, label: string, at?: number, target?: Target) { return this.pads.assign(assetId, label, at, target); }
  removePad(key: number) { return this.pads.remove(key); }
  movePad(key: number, to: number) { return this.pads.move(key, to); }
  fx(assetId: string | null, key?: number) { return this.pads.play(assetId, key); }
  pad(key: number) { return this.pads.press(key); }

  // ---------------------------------------------------------------- levels

  layerLevels(): Weights {
    if (this.s.mode === "tri") return levels(this.s.weights);
    return this.faders();
  }

  /** Slider mode levels; the first time from the earlier crossfader and sounds slider. */
  faders(): Weights {
    const x = this.s.xf;
    return this.s.faders ?? [Math.min(1, 2 * (1 - x)), Math.min(1, 2 * x), this.s.fxFixed];
  }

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

  // ---------------------------------------------------------------- silence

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
    this.music.countDown();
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
    if (this.t.silenced) { // silenced again meanwhile
      // Nothing was started yet, so there is nothing to fade in later: it is still the hard stop.
      if (was === 2) { this.t.silenced = 2; this.changed(false); }
      return;
    }
    this.playback("playing");
    this.engine.unfade(was === 2 ? 0.3 : T.silenceFade);
    if (was === 2) {
      endOldSession(this.s, this.now());
      this.music.began();
      await this.startSceneAudio(T.sceneMusicFadeIn, T.sceneAmbienceCrossfade / 2);
    }
    this.changed(false);
  }
}
