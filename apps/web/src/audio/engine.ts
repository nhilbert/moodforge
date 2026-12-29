// Audio engine (architecture.md, "Audio engine"): plain Web Audio, no Tone.js.
//
//   music voices ─┐
//                 ├─ musicBus ─┐
//   soundscapes ─ ambBoost ─ ambienceBus ─┼─ silence ─┬─ master ─ limiter ─ destination
//   fx voices ────── fxBus ─┘                         └─ stream ─ limiter ─ players (online play, live/online.ts)
//
// Music streams through <audio> elements (a 3 min track decoded to a buffer would take ~60 MB; the
// elements are used again, mediaPool.ts); ambience and fx are decoded buffers so they start instantly
// and loop cleanly (bufferCache.ts keeps them within a budget).

import {
  T, dbToGain, faderToGain, nextSpotDelay, spotGainJitter, spotPan, takeOrder,
  type AmbienceElement, type Layer, type Soundscape,
} from "@moodforge/domain";
import { BufferCache, decodedBudget } from "./bufferCache";
import { fade, glide } from "./fade";
import { cappedGain, createLimiter, MAIN_CEILING, peakOf, STREAM_CEILING } from "./limiter";
import { MediaPool, type Deck } from "./mediaPool";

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
  /** The track cannot play: its file did not come (`missing`) or is no sound this browser can play (`broken`). Sent once per attempt. */
  | { type: "track-error"; assetId: string; reason: "missing" | "broken" }
  | { type: "spot"; elementId: string }
  /** The browser or device paused the sound (phone lock, call, media key, audio device change). */
  | { type: "interrupted" }
  /** Sound runs again after an interruption, also when the browser went on by itself. */
  | { type: "recovered" }
  | { type: "tick" };

/** One part of a background as it should be: whether it is on, and its level (0..1). */
export interface Part { el: AmbienceElement; on: boolean; level: number }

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
/** A continuous part looks for its next take this long before the one that plays ends. */
const TAKE_AHEAD_S = 5;
/** Pauses before a part without a playable file looks again (the last one repeats). */
const PART_RETRY_MS = [3000, 6000, 12_000, 30_000];

// ---------------------------------------------------------------- music

class MusicVoice {
  readonly el: HTMLAudioElement;
  readonly gain: GainNode;
  private deck: Deck;
  private url: string;
  endingSent = false;
  stopped = false;
  /** play() was called: before that (a gap, a delayed fade) a paused element is as it should be. */
  begun = false;
  private disposed = false;
  /** Audible end in seconds (trailing silence after it), if measured. */
  endAt?: number;
  /** Seconds before the end at which "track-ending" is sent. */
  leadOut: number = T.trackLeadOut;
  /** Called once when the voice is gone (the engine keeps every voice until then, fading ones too). */
  gone?: () => void;

  constructor(private ctx: AudioContext, out: AudioNode, private pool: MediaPool, readonly assetId: string, blob: Blob, private trim = 1) {
    this.url = URL.createObjectURL(blob);
    this.deck = pool.take();
    this.el = this.deck.el;
    this.el.src = this.url;
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.deck.src.connect(this.gain).connect(out);
  }

  get position() { return this.el.currentTime || 0; }
  get duration() { return Number.isFinite(this.el.duration) ? this.el.duration : 0; }
  /** Should be sounding, but the browser or device holds it. */
  get held() { return this.begun && !this.stopped && this.el.paused && !this.el.ended; }

  async start(fadeIn: number, delay = 0) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay * 1000));
    if (this.stopped) return;
    fade(this.ctx, this.gain.gain, this.trim, fadeIn);
    this.begun = true;
    await this.el.play();
  }

  stop(fadeOut: number) {
    if (this.stopped) return;
    this.stopped = true;
    // Still in its gap: nothing sounds, so its element is free for the next track at once.
    if (!this.begun) { this.dispose(); return; }
    fade(this.ctx, this.gain.gain, 0, fadeOut);
    setTimeout(() => this.dispose(), fadeOut * 1000 + 100);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopped = true;
    this.gone?.();
    this.deck.src.disconnect();
    this.gain.disconnect();
    this.pool.give(this.deck);
    URL.revokeObjectURL(this.url);
  }
}

// ---------------------------------------------------------------- ambience

interface Take { id: string; buf: AudioBuffer }

class ElementPlayer {
  readonly out: GainNode;
  private sources = new Set<AudioBufferSourceNode>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastTake: string | undefined;
  /** The take of a continuous part that plays now. */
  private current: (Take & { src: AudioBufferSourceNode; gain: GainNode }) | null = null;
  /** The next take, once it is loaded. */
  private next: Take | null = null;
  /** Epoch ms of the next spot sound (occasional elements), for the UI countdown. */
  nextAt = 0;
  on = false;
  /** On, but none of its files can be played: it looks again from time to time. */
  missing = false;
  level: number;
  private takes: string;

  constructor(private eng: AudioEngine, dest: AudioNode, public el: AmbienceElement, level = el.level) {
    this.out = eng.ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.level = level;
    this.takes = el.assets.join();
  }

  private target() { return faderToGain(this.level); }

  /** `secs` may be given as a function: it is asked when the part starts to sound, which can be after its file has arrived. */
  async setOn(on: boolean, fadeSecs: number | (() => number) = T.elementFade) {
    if (on === this.on) return;
    this.on = on;
    const secs = () => (typeof fadeSecs === "function" ? fadeSecs() : fadeSecs);
    if (on) {
      this.halt();
      const gen = this.generation;
      if (this.el.type === "continuous") await this.begin(gen);
      else this.scheduleSpot(gen, true);
      // Switched off again while its file was loading: that counts.
      if (gen !== this.generation) return;
      fade(this.eng.ctx, this.out.gain, this.target(), secs());
    } else {
      const s = secs();
      fade(this.eng.ctx, this.out.gain, 0, s);
      this.missing = false;
      const gen = ++this.generation;
      setTimeout(() => { if (!this.on && gen === this.generation) this.halt(); }, s * 1000 + 100);
    }
  }
  private generation = 0;

  setLevel(v: number) {
    this.level = v;
    if (this.on) glide(this.eng.ctx, this.out.gain, this.target());
  }

  /** The part was edited while it plays: a new file or interval counts from the next take or sound on. */
  change(el: AmbienceElement) {
    this.el = el;
    const takes = el.assets.join();
    if (takes === this.takes) return;
    this.takes = takes;
    if (!this.on || el.type !== "continuous") return;
    // Without a file until now, or on one short take that loops for good: neither has a next take coming.
    if (this.missing) this.again(this.generation, 0, 0);
    else if (this.current?.src.loop) { this.next = null; void this.prepare(this.generation).then((gen) => { if (gen === this.generation && this.current) this.handOver(gen, T.bedCrossfade / 2); }); }
  }

  /** Runs `fn` when the audio clock reaches `at`. That clock stands still while the device holds the sound; a timer would not. */
  private when(gen: number, at: number, fn: () => void) {
    if (this.timer) clearTimeout(this.timer);
    const look = () => {
      if (gen !== this.generation) return;
      const ctx = this.eng.ctx, left = at - ctx.currentTime;
      if (left <= 0.03) { fn(); return; }
      this.timer = setTimeout(look, Math.max(ctx.state === "running" ? 20 : 500, left * 1000));
    };
    look();
  }

  /** A take that can play: not the last one if there is another, one that is in memory first. */
  private async load(): Promise<Take | null> {
    for (const id of takeOrder(this.el.assets, this.lastTake, (x) => this.eng.inMemory(x))) {
      const buf = await within(this.eng.buffer(id), FETCH_WAIT_MS);
      if (buf) return { id, buf };
    }
    return null;
  }

  private async begin(gen: number) {
    const t = await this.load();
    if (gen !== this.generation) return;
    this.missing = !t;
    if (t) this.play(gen, t, "first");
    else this.again(gen, 0);
  }

  /** Nothing of this part can be played: look again later (the file may still be on its way). */
  private again(gen: number, n: number, ms = PART_RETRY_MS[Math.min(n, PART_RETRY_MS.length - 1)]) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      if (gen !== this.generation) return;
      const t = await this.load();
      if (gen !== this.generation) return;
      this.missing = !t;
      if (t) this.play(gen, t, "late");
      else this.again(gen, n + 1);
    }, ms);
  }

  private play(gen: number, t: Take, how: "first" | "late" | "handover") {
    const ctx = this.eng.ctx, { id, buf } = t;
    this.lastTake = id;
    const xf = Math.min(T.bedCrossfade, buf.duration / 4);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    src.connect(g).connect(this.out);
    this.sources.add(src);
    src.onended = () => { this.sources.delete(src); g.disconnect(); };
    this.current = { ...t, src, gain: g };
    this.next = null;
    // First take starts at a random point so two elements never begin in lockstep.
    const offset = how === "handover" ? 0 : Math.random() * Math.max(0, buf.duration - 2 * xf);
    const trim = this.eng.gainFor(id, buf);
    g.gain.value = how === "first" ? trim : 0;
    if (how !== "first") fade(ctx, g.gain, trim, how === "late" ? T.elementFade : xf);
    // Very short single take: native looping is the only sensible option.
    src.loop = this.el.assets.length === 1 && buf.duration < 4 * T.bedCrossfade;
    src.start(0, offset);
    if (src.loop) return;
    // Hand over to the next take `xf` seconds before this one ends. The next one is loaded before
    // that: while none is there, this one must not fade out.
    const at = ctx.currentTime + Math.max(0.5, buf.duration - offset - xf);
    this.when(gen, at - TAKE_AHEAD_S, () => {
      void this.prepare(gen);
      this.when(gen, at, () => this.handOver(gen, xf));
    });
  }

  private async prepare(gen: number) {
    const t = await this.load();
    if (gen === this.generation) this.next = t;
    return gen;
  }

  private handOver(gen: number, xf: number) {
    const cur = this.current;
    // No other take could be loaded in time: the same one once more, never silence. Only a part whose
    // files were all taken away ends here.
    const next = this.next ?? (this.el.assets.length ? cur : null);
    if (cur) {
      fade(this.eng.ctx, cur.gain.gain, 0, xf);
      if (cur.src.loop) cur.src.stop(this.eng.ctx.currentTime + xf + 0.1);
    }
    if (next) { this.play(gen, { id: next.id, buf: next.buf }, "handover"); return; }
    this.current = null;
    this.missing = true;
    this.again(gen, 0);
  }

  private scheduleSpot(gen: number, first: boolean) {
    const iv = this.el.interval_s ?? [8, 20];
    // First spot comes sooner so a freshly switched-on element is audible quickly.
    const delay = first ? nextSpotDelay([Math.min(2, iv[0]), iv[0]]) : nextSpotDelay(iv);
    this.nextAt = Date.now() + delay * 1000;
    this.timer = setTimeout(async () => {
      if (gen !== this.generation) return;
      await this.fireSpot(gen);
      if (gen === this.generation) this.scheduleSpot(gen, false);
    }, delay * 1000);
  }

  private async fireSpot(gen: number) {
    const ctx = this.eng.ctx;
    // While the device holds the sound nothing is started: it would all come at once afterwards.
    if (ctx.state !== "running") return;
    const t = await this.load();
    if (gen !== this.generation) return;
    this.missing = !t;
    if (!t || ctx.state !== "running") return;
    this.lastTake = t.id;
    const src = ctx.createBufferSource();
    src.buffer = t.buf;
    const g = ctx.createGain();
    g.gain.value = spotGainJitter() * this.eng.gainFor(t.id, t.buf);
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
    this.current = null;
    this.next = null;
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
  /** Parts taken out of the background while it plays, until they have faded out. */
  private leaving = new Set<ElementPlayer>();
  /** Called once when the background is gone (the engine keeps it until then, also while it fades out). */
  gone?: () => void;

  constructor(private eng: AudioEngine, dest: AudioNode, readonly scape: Soundscape) {
    this.out = eng.ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
  }

  async start(parts: Part[], secs: number) {
    // Parts whose files are loaded start within a moment and come up with the background's own
    // fade. One whose file is still on its way must not keep the others silent until it is here:
    // the background fades in without it, and it joins with the fade of a part switched on by hand.
    let late = false;
    const starting = parts.map(({ el, on, level }) => {
      const p = this.add(el, level);
      return on ? p.setOn(true, () => (late ? T.elementFade : 0.05)) : undefined;
    });
    await within(Promise.all(starting), PART_WAIT_MS);
    late = true;
    if (!this.stopped) fade(this.eng.ctx, this.out.gain, 1, secs);
  }

  add(el: AmbienceElement, level?: number) {
    const have = this.elements.get(el.id);
    if (have) return have;
    const p = new ElementPlayer(this.eng, this.out, el, level);
    this.elements.set(el.id, p);
    return p;
  }

  /** Brings the running background to what it should be: only what differs changes, the rest plays on. */
  update(parts: Part[]) {
    const want = new Map(parts.map((p) => [p.el.id, p]));
    for (const [id, p] of this.elements) {
      if (want.get(id)?.el.type === p.el.type) continue;
      this.elements.delete(id);
      this.leaving.add(p);
      void p.setOn(false);
      setTimeout(() => { p.dispose(); this.leaving.delete(p); }, T.elementFade * 1000 + 150);
    }
    for (const { el, on, level } of parts) {
      const p = this.add(el, level);
      p.change(el);
      if (level !== p.level) p.setLevel(level);
      if (on !== p.on) void p.setOn(on);
    }
  }

  /** Files this background may play. */
  uses(id: string) { return [...this.elements.values(), ...this.leaving].some((p) => p.el.assets.includes(id)); }

  private stopped = false;
  stop(secs: number) {
    this.stopped = true;
    fade(this.eng.ctx, this.out.gain, 0, secs);
    setTimeout(() => this.dispose(), secs * 1000 + 150);
  }

  dispose() {
    this.stopped = true;
    for (const p of [...this.elements.values(), ...this.leaving]) p.dispose();
    this.elements.clear();
    this.leaving.clear();
    this.out.disconnect();
    this.gone?.();
    this.gone = undefined;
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
  /** Every background until it is disposed, including those still fading out (a hard stop ends them too). */
  private scapes = new Set<SoundscapePlayer>();
  /** The background that waits for its files; what plays until then is still the old one. */
  private coming: Soundscape | null = null;
  private fxVoices = new Set<AudioBufferSourceNode>();
  /** Counts hard stops: a sound that was still being read when one came does not play. */
  private stops = 0;
  /** Files on the current scene's pads: they stay in memory. */
  private pads = new Set<string>();
  private peaks = new WeakMap<AudioBuffer, number>();
  private pool: MediaPool;
  /** What leaves for the speakers, after the limiter. */
  readonly mainOut: AudioNode;
  private listeners = new Set<Listener>();
  private tickTimer: ReturnType<typeof setInterval>;

  /** Decoded sounds, within a memory budget. */
  readonly buffers: BufferCache<AudioBuffer>;

  constructor(private source: AssetSource, ctx = new AudioContext({ latencyHint: "playback" }), budget = decodedBudget()) {
    this.ctx = ctx;
    this.pool = new MediaPool(ctx);
    this.buffers = new BufferCache((id) => this.decode(id), budget, (id) =>
      this.pads.has(id) || !!this.coming?.elements.some((e) => e.assets.includes(id)) || [...this.scapes].some((p) => p.uses(id)));
    this.master = ctx.createGain();
    this.silence = ctx.createGain();
    this.ambBoost = ctx.createGain();
    const limiter = createLimiter(ctx, MAIN_CEILING);
    this.silence.connect(this.master).connect(limiter.input);
    limiter.output.connect(ctx.destination);
    this.mainOut = limiter.output;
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
    // Phone lock, a call, another app taking the audio: the context stops running. The browser may
    // also start it again by itself (the call ended).
    ctx.onstatechange = () => {
      if (!this.started || ctx.state === "closed") return;
      if (ctx.state !== "running") this.interrupted();
      else if (this.held) void this.playHeld().then(() => this.checkRecovered());
    };
  }

  /** Set once the context ran: from then on a stop of it is an interruption. */
  private started = false;
  /** The browser or device holds the sound. */
  private held = false;

  private interrupted() { this.held = true; this.emit({ type: "interrupted" }); }
  private get flowing() { return this.ctx.state === "running" && !this.music.some((v) => v.held); }
  private checkRecovered() {
    if (!this.held || !this.flowing) return;
    this.held = false;
    this.emit({ type: "recovered" });
  }
  private async playHeld() {
    for (const v of this.music) if (v.held) await v.el.play().catch((e) => this.refused(v, e));
  }

  on(f: Listener) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(e: EngineEvent) { for (const f of this.listeners) f(e); }

  /** Starts sound. From a tap or key press: the first part runs before anything is awaited, as Safari asks for. */
  async resume() {
    if (!this.started) this.pool.unlock();
    if (this.ctx.state !== "running") await this.ctx.resume();
    this.started = true;
  }

  /**
   * Brings sound back after an interruption (call from a user gesture): the context runs again and
   * music the browser paused plays on. Returns whether sound runs.
   */
  async recover(): Promise<boolean> {
    // Without a gesture the browser may leave this open for good.
    if (this.ctx.state !== "running") await within(this.ctx.resume().catch(() => undefined), 2000);
    await this.playHeld();
    this.checkRecovered();
    return this.flowing;
  }

  // ---- buffers

  private async decode(id: string): Promise<AudioBuffer | undefined> {
    const b = await this.source.blob(id);
    if (!b) return undefined;
    const buf = await this.ctx.decodeAudioData(await b.arrayBuffer());
    this.peaks.set(buf, peakOf(buf));
    return buf;
  }

  buffer(id: string): Promise<AudioBuffer | undefined> { return this.buffers.get(id); }
  inMemory(id: string) { return !!this.buffers.ready(id); }

  /** Playback gain of a decoded sound: to the loudness target, but its loudest sample not above full scale. */
  gainFor(id: string, buf: AudioBuffer) { return cappedGain(this.source.trim(id), this.peaks.get(buf) ?? 0); }

  preload(ids: string[]) { return Promise.all(ids.map((id) => this.buffer(id))); }

  /** The current scene's pads: loaded now and kept in memory, so a key plays at once. */
  setPads(ids: string[]) { this.pads = new Set(ids); void this.preload(ids); }

  // ---- levels

  /** Linear bus gains for music, ambience and fx. */
  setLayerGains(gains: [number, number, number]) {
    (["music", "ambience", "fx"] as Layer[]).forEach((l, i) => glide(this.ctx, this.bus[l].gain, gains[i]));
  }

  setMaster(v: number) { glide(this.ctx, this.master.gain, faderToGain(v)); }

  private stream: { gain: GainNode; dest: MediaStreamAudioDestinationNode; out: AudioNode } | null = null;

  /**
   * The mix for players listening online. It leaves after Silence and before Main: Main is the GM's own
   * volume (headphones), Silence mutes the players too, and the stream has a level of its own.
   */
  streamTrack(level: number): MediaStreamTrack {
    if (!this.stream) {
      const gain = this.ctx.createGain();
      gain.gain.value = faderToGain(level);
      const dest = this.ctx.createMediaStreamDestination(); // two channels: the stream is stereo
      const limiter = createLimiter(this.ctx, STREAM_CEILING);
      this.silence.connect(gain).connect(limiter.input);
      limiter.output.connect(dest);
      this.stream = { gain, dest, out: limiter.output };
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
   * the fade-out is delay = fadeOut + gap. `onTaken` is called when the file is here and the change
   * happens; until then what played before goes on.
   */
  async playMusic(assetId: string | null, o: { fadeOut: number; fadeIn: number; delay?: number; leadOut?: number; onTaken?: () => void }) {
    const n = ++this.musicSeq;
    const stopOld = () => { for (const v of this.music) v.stop(o.fadeOut); this.music = this.music.filter((v) => !v.stopped); };
    if (!assetId) { stopOld(); return; }
    // The file first: what plays goes on until the next track is here (a file still downloading
    // must not leave the table in silence). A file that does not come in time is given up.
    const blob = await within(this.source.blob(assetId).catch(() => undefined), FETCH_WAIT_MS);
    // Another transition (or a hard stop) came while this file was loading: it decides what plays.
    if (n !== this.musicSeq) return;
    if (!blob) { this.emit({ type: "track-error", assetId, reason: "missing" }); return; }
    stopOld();
    const v = new MusicVoice(this.ctx, this.bus.music, this.pool, assetId, blob, this.source.trim(assetId));
    this.voices.add(v);
    v.gone = () => this.voices.delete(v);
    // The element served other tracks before: a late event of theirs must not count for this one.
    // Paused by the browser or device, not by the engine (media key, lock screen, audio device change).
    v.el.onpause = () => { if (v.held) this.interrupted(); };
    v.el.onplaying = () => this.checkRecovered();
    v.endAt = this.source.end?.(assetId);
    if (o.leadOut !== undefined) v.leadOut = o.leadOut;
    v.el.onended = () => { if (!v.stopped && v.el.ended) this.emit({ type: "track-ended", assetId }); };
    v.el.onerror = () => { if (v.el.error) this.broken(v); };
    this.music.push(v);
    o.onTaken?.();
    try {
      await v.start(o.fadeIn, o.delay ?? 0);
    } catch (e) {
      this.refused(v, e);
    }
  }

  /** play() was refused. Only a file that cannot be played counts against the track. */
  private refused(v: MusicVoice, e: unknown) {
    if (v.stopped) return; // stopped while it was starting
    const name = (e as DOMException)?.name;
    // No tap yet, or paused before it began: the track is fine and plays on with "Continue".
    if (!v.el.error && (name === "NotAllowedError" || name === "AbortError")) { if (v.held) this.interrupted(); return; }
    this.broken(v);
  }

  private broken(v: MusicVoice) {
    if (v.stopped) return;
    v.dispose();
    this.music = this.music.filter((x) => x !== v);
    this.emit({ type: "track-error", assetId: v.assetId, reason: "broken" });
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

  /**
   * Crossfades to a background. `parts` says what is on and how loud; it is asked again when the
   * files are here, so what the GM switched meanwhile counts.
   */
  async setSoundscape(s: Soundscape | null, secs: number, parts: () => Part[] = () => (s?.elements ?? []).map((el) => ({ el, on: el.default_on, level: el.level }))) {
    const n = ++this.scapeSeq;
    this.coming = s;
    if (s) {
      // A file for each part that is on first (up to a limit): the old background goes on meanwhile.
      await within(Promise.all(parts().filter((p) => p.on).map((p) => this.anyOf(p.el.assets))), FETCH_WAIT_MS);
      if (n !== this.scapeSeq) return; // a newer change (or a hard stop) decides
    }
    this.coming = null;
    this.scape?.stop(secs);
    this.scape = null;
    if (!s) return;
    const p = new SoundscapePlayer(this, this.ambBoost, s);
    this.scape = p;
    this.scapes.add(p);
    // Its sounds may go once it has faded out.
    p.gone = () => { this.scapes.delete(p); this.buffers.trim(); };
    const now = parts();
    await p.start(now, secs);
    // The other takes and the parts that are off, so they start at once when their turn comes.
    if (this.scape === p) void this.preload(now.flatMap((x) => x.el.assets));
  }

  /** Brings the background to what the scene says now: nothing restarts when it is the one that plays. */
  async syncSoundscape(s: Soundscape | null, secs: number, parts: () => Part[]) {
    if (s && this.coming?.id === s.id) return; // on its way: it asks for its parts when it starts
    if (s && !this.coming && this.scape?.scape.id === s.id) { this.scape.update(parts()); return; }
    if (!s && !this.coming && !this.scape) return;
    await this.setSoundscape(s, secs, parts);
  }

  /** Resolves when one of the files is in memory, or none can be. */
  private anyOf(ids: string[]): Promise<void> {
    return new Promise((done) => {
      let left = ids.length;
      if (!left) done();
      for (const id of ids) void this.buffer(id).then((b) => { if (b || --left === 0) done(); });
    });
  }

  /** Switches a part of background `scapeId`. While that one is still on its way nothing is done here: it asks for its parts when it starts. */
  async setElement(scapeId: string, el: AmbienceElement, on: boolean, level = el.level) {
    if (this.scape?.scape.id !== scapeId) return;
    await this.scape.add(el, level).setOn(on);
  }

  /** The part is on, but none of its files can be played. */
  partMissing(id: string): boolean { return this.scape?.elements.get(id)?.missing ?? false; }

  setElementLevel(id: string, v: number) { this.scape?.elements.get(id)?.setLevel(v); }

  spotNextAt(id: string): number { return this.scape?.elements.get(id)?.nextAt ?? 0; }

  // ---- fx

  /**
   * "loading": the sound is not ready yet; it goes on loading, and the key plays once it is.
   * `here`: its file is in this browser, so the wait is for reading and decoding only.
   * "held": the device holds the sound (or it was stopped meanwhile), and a sound is not kept for later.
   */
  async playFx(assetId: string, here = false): Promise<"played" | "loading" | "missing" | "held"> {
    const stops = this.stops;
    const pending = this.buffer(assetId);
    let settled = false;
    void pending.then(() => { settled = true; });
    const buf = await within(pending, here ? FX_DECODE_WAIT_MS : FX_WAIT_MS);
    if (!buf) return settled ? "missing" : "loading";
    if (this.ctx.state !== "running" || stops !== this.stops) return "held";
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.value = this.gainFor(assetId, buf);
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
    this.stops++;
    this.coming = null;
    for (const v of [...this.voices, ...this.music]) v.dispose();
    this.music = [];
    for (const p of [...this.scapes]) p.dispose();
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
