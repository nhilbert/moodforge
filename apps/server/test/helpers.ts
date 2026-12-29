// Shared test helpers: a sine-tone WAV and a fake generator (no network, no credits).
import { GenerationError, type AudioGenerator, type GenerateResult, type MusicParams, type SfxParams } from "../src/elevenlabs";

/** 16-bit stereo WAV with a sine tone; frequency makes each file unique. */
export function wav(seconds: number, freq: number, amp = 0.25): Buffer {
  const rate = 22050, n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 4);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 4, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * amp * 32767);
    b.writeInt16LE(v, 44 + i * 4); b.writeInt16LE(v, 46 + i * 4);
  }
  return b;
}

export class FakeGenerator implements AudioGenerator {
  readonly provider = "fake";
  readonly musicModel = "fake_music";
  readonly sfxModel = "fake_sfx";
  calls: { kind: "music" | "sfx"; params: MusicParams | SfxParams }[] = [];
  active = { music: 0, sfx: 0 };
  peak = { music: 0, sfx: 0 };
  failures: GenerationError[] = [];
  /** Every call waits for this first: lets a test place several orders before the first is answered. */
  hold: Promise<void> = Promise.resolve();
  private n = 0;
  constructor(private readonly delayMs = 30) {}

  private async make(kind: "music" | "sfx", params: MusicParams | SfxParams, signal?: AbortSignal): Promise<GenerateResult> {
    this.calls.push({ kind, params });
    this.active[kind]++;
    this.peak[kind] = Math.max(this.peak[kind], this.active[kind]);
    try {
      await new Promise((r, rej) => {
        const t = setTimeout(r, this.delayMs);
        signal?.addEventListener("abort", () => (clearTimeout(t), rej(new GenerationError("aborted", true))));
      });
      await this.hold;
      const f = this.failures.shift();
      if (f) throw f;
      const seconds = kind === "music" ? (params as MusicParams).length_ms / 1000 / 20 : (params as SfxParams).duration_s ?? 1;
      return { audio: wav(Math.min(seconds, 3), 200 + 10 * this.n++), format: "wav", credits: kind === "sfx" ? 28 : undefined };
    } finally {
      this.active[kind]--;
    }
  }
  music(p: MusicParams, s?: AbortSignal) { return this.make("music", p, s); }
  sfx(p: SfxParams, s?: AbortSignal) { return this.make("sfx", p, s); }
}

