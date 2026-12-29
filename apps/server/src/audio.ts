// Duration and integrated loudness of an audio file. ffmpeg decodes to 32-bit float PCM;
// the measurement is the same BS.1770 code the browser uses (packages/domain/src/loudness.ts),
// so server and browser values agree. Files are stored unchanged: playback applies the gain.
//
// The decoded sound is measured as it comes out of ffmpeg and never held: an hour of music is over
// a gigabyte of PCM.

import { spawn } from "node:child_process";
import { LoudnessMeter } from "@moodforge/domain";

export interface Analysis {
  duration_ms: number;
  loudness_lufs?: number;
}

const RATE = 48000;
const FRAME = 8; // two channels of 32-bit float
/** An hour of music takes seconds; a file that keeps ffmpeg busy this long is broken or made to. */
const TIMEOUT_MS = 5 * 60_000;

let ffmpegOk: Promise<boolean> | null = null;
export function hasFfmpeg(bin = process.env.FFMPEG_PATH || "ffmpeg"): Promise<boolean> {
  ffmpegOk ??= new Promise((res) => {
    const p = spawn(bin, ["-version"], { stdio: "ignore" });
    p.on("error", () => res(false));
    p.on("close", (c) => res(c === 0));
  });
  return ffmpegOk;
}

export interface AnalyseOptions { bin?: string; timeoutMs?: number }

/** One analysis at a time: several uploads at once must not take the processor from the rest of the server. */
let last: Promise<unknown> = Promise.resolve();

/** Returns undefined when ffmpeg is missing, takes too long, or the file cannot be decoded. Never throws. */
export function analyse(body: Buffer, o: AnalyseOptions = {}): Promise<Analysis | undefined> {
  const run = last.then(() => measure(body, o)).catch(() => undefined);
  last = run;
  return run;
}

async function measure(body: Buffer, { bin = process.env.FFMPEG_PATH || "ffmpeg", timeoutMs = TIMEOUT_MS }: AnalyseOptions): Promise<Analysis | undefined> {
  if (!(await hasFfmpeg())) return undefined;
  return new Promise((res) => {
    const p = spawn(bin, ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "2", "-ar", String(RATE), "pipe:1"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const meter = new LoudnessMeter(2, RATE);
    let frames = 0;
    let rest: Buffer | undefined; // a frame cut in two by the pipe
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (c: Buffer) => {
      if (rest) c = Buffer.concat([rest, c]);
      const n = Math.floor(c.length / FRAME);
      rest = c.length % FRAME ? Buffer.from(c.subarray(n * FRAME)) : undefined;
      const l = new Float32Array(n), r = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        l[i] = c.readFloatLE(i * FRAME);
        r[i] = c.readFloatLE(i * FRAME + 4);
      }
      meter.push([l, r]);
      frames += n;
    });
    const done = (v: Analysis | undefined) => { clearTimeout(timer); res(v); };
    p.on("error", () => done(undefined));
    p.on("close", (code) => {
      if (code !== 0 || !frames) return done(undefined);
      const v = meter.integrated();
      done({
        duration_ms: Math.round((frames / RATE) * 1000),
        loudness_lufs: Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined,
      });
    });
    p.stdin.on("error", () => undefined);
    p.stdin.end(body);
  });
}
