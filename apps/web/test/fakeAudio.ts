// A small stand-in for the browser's audio, enough for the engine: a clock that stands still while the
// context is suspended, sources that remember when they played, and <audio> elements whose play() can be
// refused. Nothing is computed: whether something sounds is read from what was started and connected.
import { vi } from "vitest";
import { AudioEngine } from "../src/audio/engine";

class Param {
  value = 1;
  cancelScheduledValues() {}
  setValueAtTime(v: number) { this.value = v; }
  linearRampToValueAtTime(v: number) { this.value = v; }
  setValueCurveAtTime(c: Float32Array) { this.value = c[c.length - 1]; } // where the fade ends
}
class Node {
  gain = new Param(); pan = new Param();
  threshold = new Param(); ratio = new Param(); knee = new Param(); attack = new Param(); release = new Param();
  curve: unknown; fftSize = 0;
  connect<T>(n: T): T { return n; }
  disconnect() {}
}
export class Source extends Node {
  buffer: AudioBuffer | null = null;
  loop = false;
  onended: (() => void) | null = null;
  playing = false;
  startedAt = -1;
  constructor(private ctx: FakeContext) { super(); }
  start(_when = 0, offset = 0) {
    this.playing = true;
    this.startedAt = this.ctx.currentTime;
    this.ctx.sources.push(this);
    if (this.loop) return;
    const end = this.startedAt + this.buffer!.duration - offset;
    const look = () => {
      if (!this.playing) return;
      if (this.ctx.currentTime >= end - 1e-6) { this.stop(); return; }
      setTimeout(look, Math.max(20, (end - this.ctx.currentTime) * 1000));
    };
    look();
  }
  stop() { if (this.playing) { this.playing = false; this.onended?.(); } }
}
export class FakeContext {
  state = "running";
  onstatechange: (() => void) | null = null;
  destination = new Node();
  sources: Source[] = [];
  private ran = 0;
  private since = Date.now();
  get currentTime() { return (this.ran + (this.state === "running" ? Date.now() - this.since : 0)) / 1000; }
  private go(state: string) {
    this.ran = this.currentTime * 1000;
    this.since = Date.now();
    this.state = state;
    this.onstatechange?.();
  }
  async suspend() { this.go("suspended"); }
  async resume() { if (this.state !== "running") this.go("running"); }
  async close() {}
  createGain() { return new Node(); }
  createAnalyser() { return new Node(); }
  createStereoPanner() { return new Node(); }
  createDynamicsCompressor() { return new Node(); }
  createWaveShaper() { return new Node(); }
  createMediaElementSource() { return new Node(); }
  createBufferSource() { return new Source(this); }
  async decodeAudioData(b: ArrayBuffer) {
    const seconds = JSON.parse(new TextDecoder().decode(b)).seconds as number;
    return sound(seconds);
  }
  /** Sources that sound now. */
  get sounding() { return this.sources.filter((s) => s.playing); }
}

const RATE = 100;
export const sound = (seconds: number, peak = 0.5) => ({
  duration: seconds, length: seconds * RATE, numberOfChannels: 2, sampleRate: RATE, getChannelData: () => new Float32Array([peak]),
}) as unknown as AudioBuffer;
/** The "file" of a sound of this length. */
export const file = (seconds: number) => new Blob([JSON.stringify({ seconds })]);

export class FakeAudio {
  static made: FakeAudio[] = [];
  /** Name of the error the next play() calls fail with, for real tracks only. */
  static refuse: string | null = null;
  /** play() stays open until the element is stopped, as while a real file is being opened. */
  static opening = false;
  private abort: (() => void) | null = null;
  src = ""; preload = ""; currentTime = 0; duration = 100; paused = true; ended = false; error: unknown = null;
  onpause: (() => void) | null = null; onplaying: (() => void) | null = null; onended: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor() { FakeAudio.made.push(this); }
  async play() {
    if (FakeAudio.refuse) throw new DOMException("refused", FakeAudio.refuse);
    this.paused = false;
    if (FakeAudio.opening) await new Promise<void>((_, no) => { this.abort = () => no(new DOMException("stopped", "AbortError")); });
    this.onplaying?.();
  }
  pause() { if (!this.paused) { this.paused = true; this.onpause?.(); } }
  removeAttribute() { this.src = ""; }
  load() { this.abort?.(); this.abort = null; this.paused = true; this.currentTime = 0; this.error = null; }
}

/** An engine on fake audio; `files` are seconds by asset id and can be changed while it runs. */
export function fakeEngine(files: Record<string, number>, o: { budget?: number; wait?: () => Promise<unknown> } = {}) {
  FakeAudio.made = [];
  FakeAudio.refuse = null;
  FakeAudio.opening = false;
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined });
  const ctx = new FakeContext();
  const engine = new AudioEngine({
    blob: async (id) => { await o.wait?.(); return id in files ? file(files[id]) : undefined; },
    trim: () => 1,
  }, ctx as unknown as AudioContext, o.budget);
  return { ctx, engine };
}
