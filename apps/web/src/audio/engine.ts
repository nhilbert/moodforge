// Audio engine (architecture.md, "Audio engine"): plain Web Audio, no Tone.js.
//
//   music voices ─┐
//                 ├─ musicBus ─┐
//   soundscapes ─ ambBoost ─ ambienceBus ─┼─ silence ─┬─ master ─ destination
//   fx voices ────── fxBus ─┘                         └─ stream ─ players (online play, live/online.ts)
//
// Music streams through <audio> elements (a 3 min track decoded to a buffer would take
// ~60 MB); ambience and fx are decoded buffers so they start instantly and loop cleanly.

import {
  T, dbToGain, faderToGain, nextSpotDelay, nextTake, spotGainJitter, spotPan,
  type AmbienceElement, type Layer, type Soundscape,
} from "@moodforge/domain";
import { fade, glide } from "./fade";

export interface AssetSource {
  /** Blob of a locally stored asset. */
  blob(assetId: string): Promise<Blob | undefined>;
  /** Loudness normalisation gain for the asset (1 = unchanged). */
  trim(assetId: string): number;
  /** Where the sound of a music file ends, in seconds, when it ends before the file does. */
  end?(assetId: string): number | undefined;
}

type Listener = (e: EngineEvent) => void;
export type EngineEvent =
  | { type: "track-ending"; assetId: string }
  | { type: "track-ended"; assetId: string }
  | { type: "track-error"; assetId: string }
  | { type: "spot"; elementId: string }
  /** The browser or device paused the sound (phone lock, call, media key, audio device change). */
  | { type: "interrupted" }
  | { type: "tick" };

/** Resolves with the value, or undefined once `ms` passed (the work goes on in the background). */
function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);
}

/**
 * How long a change waits for a file this browser does not have yet (a second device, files still
 * coming). Until then what plays goes on; after it the change gives up on that file.
 */
const FETCH_WAIT_MS = 8000;
/** A sound key plays at once or not at all: one that comes seconds late is worse than none. */
const FX_WAIT_MS = 300;
/** A sound whose file is in this browser is only read and decoded on its first use: that it may take. */
const FX_DECODE_WAIT_MS = 1500;
/** How long a background waits for its parts to start before it fades in without the late ones. */
const PART_WAIT_MS = 400;

// ---------------------------------------------------------------- music

class MusicVoice {
  readonly el: HTMLAudioElement;
  readonly gain: GainNode;
  private src: MediaElementAudioSourceNode;
  private url: string;
  endingSent = false;
  stopped = false;
  private disposed = false;
  /** Audible end in seconds (trailing silence after it), if measured. */
  endAt?: number;
  /** Seconds before the end at which "track-ending" is sent. */
  leadOut: number = T.trackLeadOut;
  /** Called once when the voice is gone (the engine keeps every voice until then, fading ones too). */
  gone?: () => void;

  constructor(private ctx: AudioContext, out: AudioNode, readonly assetId: string, blob: Blob, private trim = 1) {
    this.url = URL.createObjectURL(blob);
    this.el = new Audio();
    this.el.preload = "auto";
    this.el.src = this.url;
    this.src = ctx.createMediaElementSource(this.el);
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.src.connect(this.gain).connect(out);
  }

  get position() { return this.el.currentTime || 0; }
  get duration() { return Number.isFinite(this.el.duration) ? this.el.duration : 0; }

  async start(fadeIn: number, delay = 0) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay * 1000));
    if (this.stopped) return;
    fade(this.ctx, this.gain.gain, this.trim, fadeIn);
    await this.el.play();
  }

  stop(fadeOut: number) {
    if (this.stopped) return;
    this.stopped = true;
    fade(this.ctx, this.gain.gain, 0, fadeOut);
    setTimeout(() => this.dispose(), fadeOut * 1000 + 100);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopped = true;
    this.gone?.();
    this.el.pause();
    this.src.disconnect();
    this.gain.disconnect();
    this.el.removeAttribute("src");
    this.el.load();
    URL.revokeObjectURL(this.url);
  }
}

// ---------------------------------------------------------------- ambience

class ElementPlayer {
  readonly out: GainNode;
  private sources = new Set<AudioBufferSourceNode>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastTake: string | undefined;
  /** Epoch ms of the next spot sound (occasional elements), for the UI countdown. */
  nextAt = 0;
  on = false;
  level: number;

  constructor(private eng: AudioEngine, dest: AudioNode, readonly el: AmbienceElement) {
    this.out = eng.ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.level = el.level;
  }

  private target() { return faderToGain(this.level); }

  /** `secs` may be given as a function: it is asked when the part starts to sound, which can be after its file has arrived. */
  async setOn(on: boolean, fadeSecs: number | (() => number) = T.elementFade) {
    if (on === this.on) return;
    this.on = on;
    const secs = () => (typeof fadeSecs === "function" ? fadeSecs() : fadeSecs);
    if (on) {
      await this.run();
      fade(this.eng.ctx, this.out.gain, this.target(), secs());
    } else {
      const s = secs();
      fade(this.eng.ctx, this.out.gain, 0, s);
      const gen = ++this.generation;
      setTimeout(() => { if (!this.on && gen === this.generation) this.halt(); }, s * 1000 + 100);
    }
  }
  private generation = 0;

  setLevel(v: number) {
    this.level = v;
    if (this.on) glide(this.eng.ctx, this.out.gain, this.target());
  }

  private async run() {
    this.halt();
    const gen = ++this.generation;
    if (this.el.type === "continuous") await this.playTake(gen, true);
    else this.scheduleSpot(gen, true);
  }

  private async playTake(gen: number, first: boolean) {
    const id = nextTake(this.el.assets, this.lastTake);
    if (!id || gen !== this.generation || !this.on) return;
    this.lastTake = id;
    const buf = await this.eng.buffer(id);
    if (!buf || gen !== this.generation || !this.on) return;
    const ctx = this.eng.ctx;
    const xf = Math.min(T.bedCrossfade, buf.duration / 4);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    src.connect(g).connect(this.out);
    this.sources.add(src);
    src.onended = () => { this.sources.delete(src); g.disconnect(); };
    // First take starts at a random point so two elements never begin in lockstep.
    const offset = first ? Math.random() * Math.max(0, buf.duration - 2 * xf) : 0;
    const remaining = buf.duration - offset;
    if (this.el.assets.length === 1 && buf.duration < 4 * T.bedCrossfade) {
      // Very short single take: native looping is the only sensible option.
      src.loop = true;
      g.gain.value = this.eng.trim(id);
      src.start(0, offset);
      return;
    }
    const trim = this.eng.trim(id);
    g.gain.value = first ? trim : 0;
    src.start(0, offset);
    if (!first) fade(ctx, g.gain, trim, xf);
    // Hand over to the next take `xf` seconds before this one ends.
    const handover = Math.max(0.5, remaining - xf);
    this.timer = setTimeout(() => {
      if (gen !== this.generation) return;
      fade(ctx, g.gain, 0, xf);
      void this.playTake(gen, false);
    }, handover * 1000);
  }

  private scheduleSpot(gen: number, first: boolean) {
    const iv = this.el.interval_s ?? [8, 20];
    // First spot comes sooner so a freshly switched-on element is audible quickly.
    const delay = first ? nextSpotDelay([Math.min(2, iv[0]), iv[0]]) : nextSpotDelay(iv);
    this.nextAt = Date.now() + delay * 1000;
    this.timer = setTimeout(async () => {
      if (gen !== this.generation || !this.on) return;
      await this.fireSpot();
      this.scheduleSpot(gen, false);
    }, delay * 1000);
  }

  private async fireSpot() {
    const id = nextTake(this.el.assets, this.lastTake);
    if (!id) return;
    this.lastTake = id;
    const buf = await this.eng.buffer(id);
    if (!buf) return;
    const ctx = this.eng.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = spotGainJitter() * this.eng.trim(id);
    const pan = ctx.createStereoPanner();
    pan.pan.value = spotPan(this.el.pan_range ?? 0.7);
    src.connect(g).connect(pan).connect(this.out);
    this.sources.add(src);
    src.onended = () => { this.sources.delete(src); pan.disconnect(); };
    src.start();
    this.eng.emit({ type: "spot", elementId: this.el.id });
  }

  halt() {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
    this.sources.clear();
  }

  dispose() {
    this.on = false;
    this.halt();
    this.out.disconnect();
  }
}

export class SoundscapePlayer {
  readonly out: GainNode;
  readonly elements = new Map<string, ElementPlayer>();

  constructor(private eng: AudioEngine, dest: AudioNode, readonly scape: Soundscape) {
    this.out = eng.ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
  }

  async start(on: Record<string, boolean>, levels: Record<string, number>, secs: number) {
    for (const el of this.scape.elements) this.add(el, on[el.id] ?? el.default_on, levels[el.id]);
    // Parts whose files are loaded start within a moment and come up with the background's own
    // fade. One whose file is still on its way must not keep the others silent until it is here:
    // the background fades in without it, and it joins with the fade of a part switched on by hand.
    let late = false;
    const starting = [...this.elements.values()].filter((p) => p.on === false && (on[p.el.id] ?? p.el.default_on))
      .map((p) => p.setOn(true, () => (late ? T.elementFade : 0.05)));
    await within(Promise.all(starting), PART_WAIT_MS);
    late = true;
    fade(this.eng.ctx, this.out.gain, 1, secs);
  }

  add(el: AmbienceElement, _on = true, level?: number) {
    if (this.elements.has(el.id)) return this.elements.get(el.id)!;
    const p = new ElementPlayer(this.eng, this.out, el);
    if (level !== undefined) p.level = level;
    this.elements.set(el.id, p);
    return p;
  }

  stop(secs: number) {
    fade(this.eng.ctx, this.out.gain, 0, secs);
    setTimeout(() => this.dispose(), secs * 1000 + 150);
  }

  dispose() {
    for (const p of this.elements.values()) p.dispose();
    this.elements.clear();
    this.out.disconnect();
  }
}

// ---------------------------------------------------------------- engine

export class AudioEngine {
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly silence: GainNode;
  readonly bus: Record<Layer, GainNode>;
  readonly meter: Record<Layer, AnalyserNode>;
  /** Extra ambience gain used as the "bridge" during skips. */
  readonly ambBoost: GainNode;

  private music: MusicVoice[] = [];
  /** Every music voice until it is disposed, including those still fading out (a hard stop ends them too). */
  private voices = new Set<MusicVoice>();
  /** Counts music transitions: one that waited for its file and is no longer the latest is dropped. */
  private musicSeq = 0;
  /** The same for background changes. */
  private scapeSeq = 0;
  private scape: SoundscapePlayer | null = null;
  private fxVoices = new Set<AudioBufferSourceNode>();
  private buffers = new Map<string, Promise<AudioBuffer | undefined>>();
  private listeners = new Set<Listener>();
  private tickTimer: ReturnType<typeof setInterval>;

  constructor(private source: AssetSource) {
    const ctx = new AudioContext({ latencyHint: "playback" });
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.silence = ctx.createGain();
    this.ambBoost = ctx.createGain();
    this.silence.connect(this.master).connect(ctx.destination);
    const mk = (): GainNode => ctx.createGain();
    this.bus = { music: mk(), ambience: mk(), fx: mk() };
    this.meter = { music: ctx.createAnalyser(), ambience: ctx.createAnalyser(), fx: ctx.createAnalyser() };
    for (const l of ["music", "ambience", "fx"] as Layer[]) {
      this.bus[l].connect(this.silence);
      this.bus[l].connect(this.meter[l]);
      this.meter[l].fftSize = 2048;
    }
    this.ambBoost.connect(this.bus.ambience);
    this.tickTimer = setInterval(() => this.tick(), 250);
    // Phone lock, a call, another app taking the audio: the context stops running.
    ctx.onstatechange = () => { if (this.started && ctx.state !== "running" && ctx.state !== "closed") this.emit({ type: "interrupted" }); };
  }

  /** Set once the context ran: from then on a stop of it is an interruption. */
  private started = false;

  on(f: Listener) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(e: EngineEvent) { for (const f of this.listeners) f(e); }

  async resume() { if (this.ctx.state !== "running") await this.ctx.resume(); this.started = true; }

  /**
   * Brings sound back after an interruption (call from a user gesture): the context runs again and
   * music the browser paused plays on. Returns whether sound runs.
   */
  async recover(): Promise<boolean> {
    try { await this.ctx.resume(); } catch { /* needs a gesture */ }
    for (const v of this.music) if (!v.stopped && v.el.paused && !v.el.ended) await v.el.play().catch(() => undefined);
    return this.ctx.state === "running";
  }

  // ---- buffers

  buffer(id: string): Promise<AudioBuffer | undefined> {
    let p = this.buffers.get(id);
    if (!p) {
      p = (async () => {
        const b = await this.source.blob(id);
        if (!b) return undefined;
        try {
          return await this.ctx.decodeAudioData(await b.arrayBuffer());
        } catch {
          return undefined;
        }
      })();
      this.buffers.set(id, p);
      // A sound that could not be loaded (file not here yet, offline) is tried again next time.
      void p.then((buf) => { if (!buf && this.buffers.get(id) === p) this.buffers.delete(id); });
    }
    return p;
  }

  trim(id: string) { return this.source.trim(id); }

  preload(ids: string[]) { return Promise.all(ids.map((id) => this.buffer(id))); }

  // ---- levels

  /** Linear bus gains for music, ambience and fx. */
  setLayerGains(gains: [number, number, number]) {
    (["music", "ambience", "fx"] as Layer[]).forEach((l, i) => glide(this.ctx, this.bus[l].gain, gains[i]));
  }

  setMaster(v: number) { glide(this.ctx, this.master.gain, faderToGain(v)); }

  private stream: { gain: GainNode; dest: MediaStreamAudioDestinationNode } | null = null;

  /**
   * The mix for players listening online. It leaves after Silence and before Main: Main is the GM's own
   * volume (headphones), Silence mutes the players too, and the stream has a level of its own.
   */
  streamTrack(level: number): MediaStreamTrack {
    if (!this.stream) {
      const gain = this.ctx.createGain();
      gain.gain.value = faderToGain(level);
      const dest = this.ctx.createMediaStreamDestination(); // two channels: the stream is stereo
      this.silence.connect(gain).connect(dest);
      this.stream = { gain, dest };
    }
    const track = this.stream.dest.stream.getAudioTracks()[0];
    track.contentHint = "music"; // no speech tuning in the browser's encoder
    return track;
  }

  setStreamLevel(v: number) { if (this.stream) glide(this.ctx, this.stream.gain.gain, faderToGain(v)); }

  // ---- music

  get nowPlaying(): { assetId: string; position: number; duration: number } | null {
    const v = this.music.filter((m) => !m.stopped).at(-1);
    return v ? { assetId: v.assetId, position: v.position, duration: v.duration } : null;
  }

  /**
   * Play a track. Running voices fade out over `fadeOut`; the new one starts `delay`
   * seconds from now and fades in over `fadeIn`. A crossfade is delay = 0; a gap after
   * the fade-out is delay = fadeOut + gap.
   */
  async playMusic(assetId: string | null, o: { fadeOut: number; fadeIn: number; delay?: number; leadOut?: number }) {
    const n = ++this.musicSeq;
    const stopOld = () => { for (const v of this.music) v.stop(o.fadeOut); this.music = this.music.filter((v) => !v.stopped); };
    if (!assetId) { stopOld(); return; }
    // The file first: what plays goes on until the next track is here (a file still downloading
    // must not leave the table in silence). A file that does not come in time is given up.
    const blob = await within(this.source.blob(assetId), FETCH_WAIT_MS);
    // Another transition (or a hard stop) came while this file was loading: it decides what plays.
    if (n !== this.musicSeq) return;
    if (!blob) { this.emit({ type: "track-error", assetId }); return; }
    stopOld();
    const v = new MusicVoice(this.ctx, this.bus.music, assetId, blob, this.source.trim(assetId));
    this.voices.add(v);
    v.gone = () => this.voices.delete(v);
    // Paused by the browser or device, not by the engine (media key, lock screen, audio device change).
    v.el.onpause = () => { if (!v.stopped && !v.el.ended) this.emit({ type: "interrupted" }); };
    v.endAt = this.source.end?.(assetId);
    if (o.leadOut !== undefined) v.leadOut = o.leadOut;
    v.el.onended = () => { if (!v.stopped) this.emit({ type: "track-ended", assetId }); };
    v.el.onerror = () => { if (!v.stopped) this.emit({ type: "track-error", assetId }); };
    this.music.push(v);
    try {
      await v.start(o.fadeIn, o.delay ?? 0);
    } catch {
      this.emit({ type: "track-error", assetId });
    }
  }

  stopMusic(secs: number) { for (const v of this.music) v.stop(secs); this.music = []; }

  /** Jumps within the playing track, to `seconds` from its start. Near the end the usual handover to the next track follows. */
  seekMusic(seconds: number) {
    const v = this.music.filter((m) => !m.stopped).at(-1);
    if (!v || !v.duration) return;
    v.el.currentTime = Math.max(0, Math.min(seconds, v.duration - 0.5));
  }

  /** Lift ambience by `db` for `secs` (skip bridge), with short ramps. */
  bridge(db: number, secs: number) {
    fade(this.ctx, this.ambBoost.gain, dbToGain(db), 0.8);
    setTimeout(() => fade(this.ctx, this.ambBoost.gain, 1, 1.5), secs * 1000);
  }

  private tick() {
    for (const v of this.music) {
      if (v.stopped || v.endingSent || !v.duration) continue;
      // Count from where the sound ends, not the file: generated music often ends in silence.
      const end = v.endAt && v.endAt < v.duration ? v.endAt : v.duration;
      // A track shorter than the lead-out would hand over the moment it starts: play half of it first.
      if (end - v.position <= v.leadOut && v.position >= Math.min(v.leadOut, end / 2)) {
        v.endingSent = true;
        this.emit({ type: "track-ending", assetId: v.assetId });
      }
    }
    this.emit({ type: "tick" });
  }

  // ---- ambience

  get soundscape() { return this.scape; }

  async setSoundscape(
    s: Soundscape | null,
    secs: number,
    on: Record<string, boolean> = {},
    levels: Record<string, number> = {},
  ) {
    const n = ++this.scapeSeq;
    if (s) {
      // The new background's files first (up to a limit): the old one goes on meanwhile.
      await within(this.preload(s.elements.flatMap((e) => e.assets)), FETCH_WAIT_MS);
      if (n !== this.scapeSeq) return; // a newer change (or a hard stop) decides
    }
    const old = this.scape;
    if (old) old.stop(secs);
    this.scape = null;
    if (!s) return;
    const p = new SoundscapePlayer(this, this.ambBoost, s);
    this.scape = p;
    await p.start(on, levels, secs);
  }

  async setElement(el: AmbienceElement, on: boolean) {
    if (!this.scape) return;
    const p = this.scape.elements.get(el.id) ?? this.scape.add(el);
    await this.preload(el.assets);
    await p.setOn(on);
  }

  setElementLevel(id: string, v: number) { this.scape?.elements.get(id)?.setLevel(v); }

  spotNextAt(id: string): number { return this.scape?.elements.get(id)?.nextAt ?? 0; }

  // ---- fx

  /**
   * "loading": the sound is not ready yet; it goes on loading, and the key plays once it is.
   * `here`: its file is in this browser, so the wait is for reading and decoding only.
   */
  async playFx(assetId: string, here = false): Promise<"played" | "loading" | "missing"> {
    const pending = this.buffer(assetId);
    let settled = false;
    void pending.then(() => { settled = true; });
    const buf = await within(pending, here ? FX_DECODE_WAIT_MS : FX_WAIT_MS);
    if (!buf) return settled ? "missing" : "loading";
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.value = this.source.trim(assetId);
    src.connect(g).connect(this.bus.fx);
    this.fxVoices.add(src);
    src.onended = () => { this.fxVoices.delete(src); g.disconnect(); };
    src.start();
    return "played";
  }

  // ---- silence (two-stage panic)

  /** Stage 1: fade everything out but keep it running underneath. */
  fadeAll(secs: number) { fade(this.ctx, this.silence.gain, 0, secs); }

  /** Undo stage 1. */
  unfade(secs: number) { fade(this.ctx, this.silence.gain, 1, secs); }

  /** Stage 2: hard stop. */
  hardStop() {
    this.silence.gain.cancelScheduledValues(this.ctx.currentTime);
    this.silence.gain.setValueAtTime(0, this.ctx.currentTime);
    this.musicSeq++;
    this.scapeSeq++;
    for (const v of [...this.voices, ...this.music]) v.dispose();
    this.music = [];
    this.scape?.dispose();
    this.scape = null;
    for (const s of this.fxVoices) { try { s.stop(); } catch { /* done */ } }
    this.fxVoices.clear();
  }

  /** RMS level of a bus in dBFS, for meters and tests. */
  rms(l: Layer): number { return rmsDb(this.meter[l]); }

  dispose() {
    clearInterval(this.tickTimer);
    this.hardStop();
    void this.ctx.close();
  }
}

function rmsDb(a: AnalyserNode): number {
  const d = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(d);
  let s = 0;
  for (const x of d) s += x * x;
  const r = Math.sqrt(s / d.length);
  return r > 0 ? 20 * Math.log10(r) : -Infinity;
}
