// Keeps an output from clipping: a limiter stands before the speakers and before the players' stream
// (architecture.md, "Audio engine"). Three layers at the loudness target leave room, but a short loud
// click that was quiet on average is turned up by the normalisation, and then the sum goes over full scale.

/** Where the limiter starts to hold back (dBFS), how hard, and how fast. Programme below it is not touched. */
export const LIMIT = { threshold: -4, ratio: 20, attack: 0.001, release: 0.15 } as const;
/** Highest sample value that leaves for the speakers. */
export const MAIN_CEILING = 0.97;
/** The stream keeps about 2 dB free: the Opus encoder's waveform overshoots what it is given. */
export const STREAM_CEILING = 0.8;

/** The curve covers this many times full scale; louder peaks end at the ceiling as well. */
const RANGE = 4;
/** Up to this share of the ceiling the curve is a straight line, so what is below passes unchanged. */
const STRAIGHT = 0.85;

/** Transfer curve of the last stage: unchanged below, bending over to `ceiling`, never above it. */
export function ceilingCurve(ceiling: number, points = 4097): Float32Array<ArrayBuffer> {
  const k = ceiling * STRAIGHT, room = ceiling - k;
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = ((2 * i) / (points - 1) - 1) * RANGE;
    const a = Math.abs(x);
    curve[i] = a <= k ? x : Math.sign(x) * (k + room * Math.tanh((a - k) / room));
  }
  return curve;
}

/**
 * A DynamicsCompressorNode turns everything up by a fixed amount that follows from its settings (Web
 * Audio specification, "makeup gain"). This takes it back, so normal level stays what it was.
 */
export function undoMakeup(threshold: number = LIMIT.threshold, ratio: number = LIMIT.ratio): number {
  const fullScaleDb = threshold - threshold / ratio; // what the curve makes of 0 dBFS
  return Math.pow(10, (fullScaleDb * 0.6) / 20);
}

/** Limiter with a fixed ceiling: a compressor for the level, then a curve for what is faster than it. */
export function createLimiter(ctx: BaseAudioContext, ceiling: number): { input: AudioNode; output: AudioNode } {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = LIMIT.threshold;
  comp.ratio.value = LIMIT.ratio;
  comp.knee.value = 0;
  comp.attack.value = LIMIT.attack;
  comp.release.value = LIMIT.release;
  const pre = ctx.createGain();
  pre.gain.value = undoMakeup() / RANGE;
  const shape = ctx.createWaveShaper();
  shape.curve = ceilingCurve(ceiling);
  comp.connect(pre).connect(shape);
  return { input: comp, output: shape };
}

/** Highest sample value of a decoded sound. */
export function peakOf(buf: Pick<AudioBuffer, "numberOfChannels" | "getChannelData">): number {
  let m = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) for (const x of buf.getChannelData(c)) { const a = x < 0 ? -x : x; if (a > m) m = a; }
  return m;
}

/** The normalisation may turn a sound up only until its loudest sample reaches full scale. */
export function cappedGain(gain: number, peak: number): number {
  return peak > 0 ? Math.min(gain, Math.max(1, 1 / peak)) : gain;
}
