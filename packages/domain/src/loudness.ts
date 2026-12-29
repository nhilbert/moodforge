// Integrated loudness after ITU-R BS.1770-4 (LUFS): K-weighting, 400 ms blocks with 75 %
// overlap, absolute gate at -70 LUFS, relative gate at -10 LU. Filter coefficients for any
// sample rate follow the analog prototypes used by pyloudnorm (Steinmetz & Reiss 2021).

/** One second-order filter that remembers its last samples, so a signal can come in pieces. */
class Biquad {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  constructor(private readonly b: [number, number, number], private readonly a: [number, number]) {}
  next(x: number): number {
    const y = this.b[0] * x + this.b[1] * this.x1 + this.b[2] * this.x2 - this.a[0] * this.y1 - this.a[1] * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** The two K-weighting stages for a sample rate. */
function kFilters(rate: number): [Biquad, Biquad] {
  const stage = (fc: number, Q: number, b: (K: number) => [number, number, number], norm: boolean) => {
    const K = Math.tan((Math.PI * fc) / rate);
    const a0 = 1 + K / Q + K * K;
    const [b0, b1, b2] = b(K);
    const d = norm ? a0 : 1;
    return new Biquad([b0 / d, b1 / d, b2 / d], [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]);
  };
  // Stage 1: high shelf, +4 dB above ~1.7 kHz (head effects).
  const Q1 = 0.7071752369554196;
  const Vh = Math.pow(10, 3.999843853973347 / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  const shelf = stage(1681.974450955533, Q1, (K) => [Vh + (Vb * K) / Q1 + K * K, 2 * (K * K - Vh), Vh - (Vb * K) / Q1 + K * K], true);
  // Stage 2: RLB high-pass at ~38 Hz.
  return [shelf, stage(38.13547087602444, 0.5003270373238773, () => [1, -2, 1], false)];
}

/**
 * Integrated loudness of a signal that comes in pieces (a file being decoded): it keeps only the
 * last 400 ms and one number per 100 ms, however long the piece is. One or two channels (L/R weight 1).
 */
export class LoudnessMeter {
  private readonly block: number;
  private readonly step: number;
  private readonly filters: [Biquad, Biquad][];
  /** The last block of K-weighted samples per channel, as a ring. */
  private readonly ring: Float32Array[];
  private n = 0;
  private readonly z: number[] = [];

  constructor(channels: number, rate: number) {
    this.block = Math.max(1, Math.round(0.4 * rate));
    this.step = Math.max(1, Math.round(this.block / 4));
    this.filters = Array.from({ length: channels }, () => kFilters(rate));
    this.ring = Array.from({ length: channels }, () => new Float32Array(this.block));
  }

  /** The next samples of every channel (all the same length). */
  push(channels: ArrayLike<number>[]) {
    const len = channels[0]?.length ?? 0;
    const { block, step, ring } = this;
    let at = 0;
    while (at < len) {
      // Up to where the next measuring block ends.
      const next = this.n < block ? block : this.n + step - ((this.n - block) % step);
      const count = Math.min(len - at, next - this.n);
      for (let c = 0; c < ring.length; c++) {
        const x = channels[c], [f1, f2] = this.filters[c], r = ring[c];
        let k = this.n % block;
        for (let i = at; i < at + count; i++) {
          r[k] = f2.next(Math.fround(f1.next(x[i])));
          if (++k === block) k = 0;
        }
      }
      this.n += count;
      at += count;
      if (this.n === next) this.z.push(this.energy(block));
    }
  }

  /** Mean square of the last `len` samples, oldest first, summed over the channels. */
  private energy(len: number): number {
    let sum = 0;
    for (const r of this.ring) {
      let e = 0;
      for (let i = this.n - len; i < this.n; i++) { const v = r[i % this.block]; e += v * v; }
      sum += e / len;
    }
    return sum;
  }

  /** LUFS of everything pushed so far; -Infinity for silence. Less than one block is measured as a single block. */
  integrated(): number {
    if (!this.n) return -Infinity;
    const z = this.z.length ? this.z : [this.energy(this.n)];
    const L = (e: number) => -0.691 + 10 * Math.log10(e);
    const abs = z.filter((e) => e > 0 && L(e) > -70);
    if (!abs.length) return -Infinity;
    const mean = (a: number[]) => a.reduce((p, q) => p + q, 0) / a.length;
    const rel = L(mean(abs)) - 10;
    return L(mean(abs.filter((e) => L(e) > rel)));
  }
}

/**
 * Integrated loudness in LUFS of one or two channels (L/R weight 1). Returns -Infinity
 * for silence. Clips shorter than one block are measured as a single block.
 */
export function integratedLoudness(channels: Float32Array[], rate: number): number {
  const m = new LoudnessMeter(channels.length, rate);
  m.push(channels);
  return m.integrated();
}

/** Loudness target for playback; EBU R128 programme level. Starting value to tune by ear. */
export const TARGET_LUFS = -23;
/** Never boost more than this: quiet room tones would otherwise bring up their noise floor. */
export const MAX_BOOST_DB = 12;

/** Linear playback gain that brings an asset to the target. 1 when unmeasured. */
export function normalisationGain(lufs: number | undefined | null, target = TARGET_LUFS): number {
  if (lufs === undefined || lufs === null || !Number.isFinite(lufs)) return 1;
  const db = Math.min(MAX_BOOST_DB, target - lufs);
  return Math.pow(10, db / 20);
}

/**
 * Where the sound in a file ends, in seconds: the end of the last 50 ms window that is still
 * audible, i.e. no more than `belowPeakDb` under the file's loudest window and above `floorDb`.
 * Generated music often ends in seconds of near-silence; playback hands over at this point
 * instead of at the end of the file. Returns the file length when nothing trails off.
 */
export function audibleEnd(channels: Float32Array[], rate: number, belowPeakDb = 40, floorDb = -60): number {
  const n = channels[0]?.length ?? 0;
  if (!n) return 0;
  const win = Math.max(1, Math.round(rate * 0.05));
  const windows = Math.ceil(n / win);
  const rms = new Float64Array(windows);
  let peak = 0;
  for (let w = 0; w < windows; w++) {
    const a = w * win, b = Math.min(n, a + win);
    let sum = 0;
    for (const ch of channels) for (let i = a; i < b; i++) sum += ch[i] * ch[i];
    rms[w] = Math.sqrt(sum / ((b - a) * channels.length));
    if (rms[w] > peak) peak = rms[w];
  }
  const threshold = Math.max(peak * Math.pow(10, -belowPeakDb / 20), Math.pow(10, floorDb / 20));
  for (let w = windows - 1; w >= 0; w--) if (rms[w] > threshold) return Math.min(n, (w + 1) * win) / rate;
  return n / rate;
}
