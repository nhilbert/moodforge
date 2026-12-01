import { describe, expect, it } from "vitest";
import { integratedLoudness, normalisationGain, TARGET_LUFS, MAX_BOOST_DB } from "../src";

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
