// Duration and integrated loudness of an audio file. ffmpeg decodes to 32-bit float PCM;
// the measurement is the same BS.1770 code the browser uses (packages/domain/src/loudness.ts),
// so server and browser values agree. Files are stored unchanged: playback applies the gain.

import { spawn } from "node:child_process";
import { integratedLoudness } from "@moodforge/domain";

export interface Analysis {
  duration_ms: number;
  loudness_lufs?: number;
}

const RATE = 48000;

let ffmpegOk: Promise<boolean> | null = null;
export function hasFfmpeg(bin = process.env.FFMPEG_PATH || "ffmpeg"): Promise<boolean> {
  ffmpegOk ??= new Promise((res) => {
    const p = spawn(bin, ["-version"], { stdio: "ignore" });
    p.on("error", () => res(false));
    p.on("close", (c) => res(c === 0));
  });
  return ffmpegOk;
}

/** Returns undefined when ffmpeg is missing or the file cannot be decoded. */
export async function analyse(body: Buffer, bin = process.env.FFMPEG_PATH || "ffmpeg"): Promise<Analysis | undefined> {
  if (!(await hasFfmpeg(bin))) return undefined;
  const pcm = await new Promise<Buffer | undefined>((res) => {
    const p = spawn(bin, ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "2", "-ar", String(RATE), "pipe:1"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    p.stdout.on("data", (c: Buffer) => chunks.push(c));
    p.on("error", () => res(undefined));
    p.on("close", (code) => res(code === 0 ? Buffer.concat(chunks) : undefined));
    p.stdin.on("error", () => undefined);
    p.stdin.end(body);
  });
  if (!pcm || pcm.length < 8) return undefined;
  const frames = Math.floor(pcm.length / 8);
  const f = new Float32Array(pcm.buffer, pcm.byteOffset, frames * 2);
  const l = new Float32Array(frames), r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    l[i] = f[2 * i];
    r[i] = f[2 * i + 1];
  }
  const v = integratedLoudness([l, r], RATE);
  return {
    duration_ms: Math.round((frames / RATE) * 1000),
    loudness_lufs: Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined,
  };
}
