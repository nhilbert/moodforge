// Integrated loudness after ITU-R BS.1770-4 (LUFS): K-weighting, 400 ms blocks with 75 %
// overlap, absolute gate at -70 LUFS, relative gate at -10 LU. Filter coefficients for any
// sample rate follow the analog prototypes used by pyloudnorm (Steinmetz & Reiss 2021).

function biquad(x: Float32Array, b: [number, number, number], a: [number, number]): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

export function kWeight(x: Float32Array, rate: number): Float32Array {
  // Stage 1: high shelf, +4 dB above ~1.7 kHz (head effects).
  {
    const G = 3.999843853973347, Q = 0.7071752369554196, fc = 1681.974450955533;
    const K = Math.tan((Math.PI * fc) / rate);
    const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    x = biquad(x,
      [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
      [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]);
  }
  // Stage 2: RLB high-pass at ~38 Hz.
  {
    const Q = 0.5003270373238773, fc = 38.13547087602444;
    const K = Math.tan((Math.PI * fc) / rate);
    const a0 = 1 + K / Q + K * K;
    x = biquad(x, [1, -2, 1], [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]);
  }
  return x;
}

/**
 * Integrated loudness in LUFS of one or two channels (L/R weight 1). Returns -Infinity
 * for silence. Clips shorter than one block are measured as a single block.
 */
export function integratedLoudness(channels: Float32Array[], rate: number): number {
  const w = channels.map((c) => kWeight(c, rate));
  const n = w[0]?.length ?? 0;
  if (!n) return -Infinity;
  const block = Math.min(n, Math.round(0.4 * rate));
  const step = Math.max(1, Math.round(block / 4));
  const z: number[] = [];
  for (let s = 0; s + block <= n; s += step) {
    let sum = 0;
    for (const c of w) {
      let e = 0;
      for (let i = s; i < s + block; i++) e += c[i] * c[i];
      sum += e / block;
    }
    z.push(sum);
  }
  const L = (e: number) => -0.691 + 10 * Math.log10(e);
  const abs = z.filter((e) => e > 0 && L(e) > -70);
  if (!abs.length) return -Infinity;
  const mean = (a: number[]) => a.reduce((p, q) => p + q, 0) / a.length;
  const rel = L(mean(abs)) - 10;
  const gated = abs.filter((e) => L(e) > rel);
  return L(mean(gated));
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
