import { describe, expect, it } from "vitest";
import { audibleEnd, integratedLoudness, normalisationGain, TARGET_LUFS, MAX_BOOST_DB } from "../src";

const sine = (f: number, amp: number, secs: number, rate = 48000) => {
  const x = new Float32Array(Math.round(secs * rate));
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * f * i) / rate);
  return x;
};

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
