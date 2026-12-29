// The way out: a bus per layer, the bridge, Silence, Main, the limiters before the speakers and before the
// players' stream, and the meters.

import { dbToGain, faderToGain, type Layer } from "@moodforge/domain";
import { fade, glide } from "./fade";
import { createLimiter, MAIN_CEILING, STREAM_CEILING } from "./limiter";

export class Output {
  readonly master: GainNode;
  readonly silence: GainNode;
  readonly bus: Record<Layer, GainNode>;
  readonly meter: Record<Layer, AnalyserNode>;
  /** Extra ambience gain used as the "bridge" during skips. */
  readonly ambBoost: GainNode;
  /** What leaves for the speakers, after the limiter. */
  readonly mainOut: AudioNode;

  constructor(private ctx: AudioContext) {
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
  }

  /** Linear bus gains for music, ambience and fx. */
  setLayerGains(gains: [number, number, number]) {
    (["music", "ambience", "fx"] as Layer[]).forEach((l, i) => glide(this.ctx, this.bus[l].gain, gains[i]));
  }

  setMaster(v: number) { glide(this.ctx, this.master.gain, faderToGain(v)); }

  /** The way to the players, once somebody listens online. */
  stream: { gain: GainNode; dest: MediaStreamAudioDestinationNode; out: AudioNode } | null = null;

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

  /** Lift ambience by `db` for `secs` (skip bridge), with short ramps. */
  bridge(db: number, secs: number) {
    fade(this.ctx, this.ambBoost.gain, dbToGain(db), 0.8);
    setTimeout(() => fade(this.ctx, this.ambBoost.gain, 1, 1.5), secs * 1000);
  }

  /** Stage 1: fade everything out but keep it running underneath. */
  fadeAll(secs: number) { fade(this.ctx, this.silence.gain, 0, secs); }

  /** Undo stage 1. */
  unfade(secs: number) { fade(this.ctx, this.silence.gain, 1, secs); }

  /** Nothing leaves from this moment on, until `unfade`. */
  cut() {
    this.silence.gain.cancelScheduledValues(this.ctx.currentTime);
    this.silence.gain.setValueAtTime(0, this.ctx.currentTime);
  }

  /** RMS level of a bus in dBFS, for meters and tests. */
  rms(l: Layer): number { return rmsDb(this.meter[l]); }
}

function rmsDb(a: AnalyserNode): number {
  const d = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(d);
  let s = 0;
  for (const x of d) s += x * x;
  const r = Math.sqrt(s / d.length);
  return r > 0 ? 20 * Math.log10(r) : -Infinity;
}
