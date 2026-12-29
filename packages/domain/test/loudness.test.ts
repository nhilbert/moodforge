import { describe, expect, it } from "vitest";
import { audibleEnd, integratedLoudness, LoudnessMeter, normalisationGain, TARGET_LUFS, MAX_BOOST_DB } from "../src";

const sine = (f: number, amp: number, secs: number, rate = 48000) => {
  const x = new Float32Array(Math.round(secs * rate));
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * f * i) / rate);
  return x;
};

/** BS.1770 written straight down with the whole signal in memory: what the measurement in pieces must agree with. */
function reference(channels: Float32Array[], rate: number): number {
  const run = (x: Float32Array, b: number[], a: number[]) => {
    const y = new Float32Array(x.length);
    let y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = b[0] * x[i] + b[1] * (x[i - 1] ?? 0) + b[2] * (x[i - 2] ?? 0) - a[0] * y1 - a[1] * y2;
      y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  };
  const coef = (fc: number, Q: number) => { const K = Math.tan((Math.PI * fc) / rate), a0 = 1 + K / Q + K * K; return { K, a0, a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] }; };
  const Q = 0.7071752369554196, s1 = coef(1681.974450955533, Q), s2 = coef(38.13547087602444, 0.5003270373238773);
  const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416, K = s1.K;
  const w = channels.map((x) => run(run(x, [Vh + (Vb * K) / Q + K * K, 2 * (K * K - Vh), Vh - (Vb * K) / Q + K * K].map((v) => v / s1.a0), s1.a), [1, -2, 1], s2.a));
  const block = Math.min(w[0].length, Math.round(0.4 * rate)), step = Math.round(block / 4), z: number[] = [];
  for (let at = 0; at + block <= w[0].length; at += step) z.push(w.reduce((n, c) => n + c.subarray(at, at + block).reduce((e, v) => e + v * v, 0) / block, 0));
  const L = (e: number) => -0.691 + 10 * Math.log10(e), mean = (v: number[]) => v.reduce((p, q) => p + q, 0) / v.length;
  const abs = z.filter((e) => e > 0 && L(e) > -70), rel = L(mean(abs)) - 10;
  return L(mean(abs.filter((e) => L(e) > rel)));
}

describe("integrated loudness (BS.1770)", () => {
  // Reference: a 997 Hz full-scale sine in one channel reads -3.01 LKFS (BS.1770-4, Annex 1).
  it("997 Hz 0 dBFS sine, one channel: -3.01 LUFS", () => {
    expect(integratedLoudness([sine(997, 1, 5)], 48000)).toBeCloseTo(-3.01, 1);
  });
  it("-20 dBFS sine reads 20 LU lower, at 44.1 kHz too", () => {
    expect(integratedLoudness([sine(997, 0.1, 5, 44100)], 44100)).toBeCloseTo(-23.01, 1);
  });
  it("stereo with identical channels is 3 LU louder than mono", () => {
    const s = sine(997, 0.1, 3);
    expect(integratedLoudness([s, s], 48000)).toBeCloseTo(-20.0, 1);
  });
  it("gates out silence", () => {
    const x = new Float32Array(48000 * 10);
    x.set(sine(997, 0.1, 5), 0); // 5 s tone, 5 s silence
    // Blocks that straddle the edge pass the relative gate and pull the value down slightly.
    expect(integratedLoudness([x], 48000)).toBeCloseTo(-23.01, 0);
  });
  it("silence is -Infinity", () => {
    expect(integratedLoudness([new Float32Array(48000)], 48000)).toBe(-Infinity);
  });
  it("short clips are measured as one block", () => {
    expect(integratedLoudness([sine(997, 0.1, 0.2)], 48000)).toBeCloseTo(-23.01, 0);
  });
  it("measures a signal that comes in pieces like the whole", () => {
    let s = 7;
    const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647) * 2 - 1;
    for (const [rate, secs] of [[48000, 12], [44100, 5.3], [11025, 7.7], [48000, 0.25]]) {
      const n = Math.round(rate * secs);
      const l = new Float32Array(n), r = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const level = i / n < 0.3 ? 0.001 : 0.1 + 0.4 * Math.abs(Math.sin(i / rate)); // a quiet part the gate leaves out
        l[i] = rnd() * level;
        r[i] = level * Math.sin(i * 0.05);
      }
      const whole = integratedLoudness([l, r], rate);
      expect(Number.isFinite(whole)).toBe(true);
      const m = new LoudnessMeter(2, rate);
      for (let i = 0; i < n; ) {
        const len = 1 + Math.floor(Math.abs(rnd()) * 9000);
        m.push([l.subarray(i, i + len), r.subarray(i, i + len)]);
        i += len;
      }
      expect(m.integrated()).toBe(whole);
      expect(whole).toBeCloseTo(reference([l, r], rate), 9);
    }
    expect(new LoudnessMeter(2, 48000).integrated()).toBe(-Infinity);
  });
  it("normalisation gain: cuts loud files, caps the boost, ignores unmeasured", () => {
    expect(normalisationGain(-12)).toBeCloseTo(Math.pow(10, (TARGET_LUFS + 12) / 20));
    expect(normalisationGain(-50)).toBeCloseTo(Math.pow(10, MAX_BOOST_DB / 20));
    expect(normalisationGain(undefined)).toBe(1);
  });
});

describe("audibleEnd", () => {
  const rate = 8000;
  const tone = (secs: number, amp: number) => Float32Array.from({ length: Math.round(secs * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / rate));
  const join = (...parts: Float32Array[]) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

  it("finds the end of the sound before trailing silence", () => {
    const x = join(tone(3, 0.5), new Float32Array(5 * rate));
    expect(audibleEnd([x, x], rate)).toBeCloseTo(3, 1);
  });

  it("treats a faint tail below the threshold as silence, a quieter but audible one as sound", () => {
    const faint = join(tone(2, 0.5), tone(4, 0.5 * 10 ** (-50 / 20)));
    expect(audibleEnd([faint], rate)).toBeCloseTo(2, 1);
    const quiet = join(tone(2, 0.5), tone(4, 0.5 * 10 ** (-20 / 20)));
    expect(audibleEnd([quiet], rate)).toBeCloseTo(6, 1);
  });

  it("returns the file length when nothing trails off, 0 for an empty file", () => {
    expect(audibleEnd([tone(2, 0.3)], rate)).toBeCloseTo(2, 2);
    expect(audibleEnd([new Float32Array(0)], rate)).toBe(0);
  });
});
