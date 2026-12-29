// Measuring uploaded files: long ones, broken ones, several at once.
import { describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integratedLoudness } from "@moodforge/domain";
import { createApp } from "../src/app";
import { analyse, hasFfmpeg } from "../src/audio";
import { readConfig } from "../src/config";
import { FakeGenerator, wav } from "./helpers";

const withFfmpeg = await hasFfmpeg();

describe.skipIf(!withFfmpeg)("measuring files", () => {
  it("measures what ffmpeg sends without holding it: ten minutes stay far below their decoded size", async () => {
    const body = wav(600, 440);
    global.gc?.();
    const before = process.memoryUsage().rss;
    let peak = before, lag = 0, last = performance.now();
    const t = setInterval(() => { const n = performance.now(); lag = Math.max(lag, n - last - 20); last = n; peak = Math.max(peak, process.memoryUsage().rss); }, 20);
    const m = await analyse(body);
    clearInterval(t);
    expect(m?.duration_ms).toBeGreaterThan(599_000);
    // 0.25 full-scale sine in both channels, at 440 Hz.
    const s = Float32Array.from({ length: 48000 * 3 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 440 * i) / 48000));
    expect(m!.loudness_lufs!).toBeCloseTo(integratedLoudness([s, s], 48000), 0);
    expect((peak - before) / 1e6).toBeLessThan(150); // decoded it is 230 MB, and was held several times over
    expect(lag).toBeLessThan(1000);
  }, 60_000);

  it("gives up on a decoder that does not finish, and goes on with the next file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moodforge-ff-"));
    const pid = join(dir, "pid"), bin = join(dir, "hangs");
    writeFileSync(bin, `#!/bin/sh\necho $$ > ${pid}\nexec sleep 60\n`);
    chmodSync(bin, 0o755);
    const t0 = Date.now();
    const [stuck, next] = await Promise.all([analyse(wav(0.3, 300), { bin, timeoutMs: 300 }), analyse(wav(0.5, 300))]);
    expect(stuck).toBeUndefined();
    expect(next?.duration_ms).toBe(500);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrow(); // the process is gone
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("taking files in", () => {
  it("has a file in the index before it is measured, and one that arrives twice at once only once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moodforge-in-"));
    const app = await createApp(readConfig({ DATA_DIR: dir }), { generator: new FakeGenerator(), log: () => undefined });
    try {
      let whenIndexed: number | undefined;
      const put = app.db.putAsset.bind(app.db);
      let writes = 0;
      app.db.putAsset = (a) => { if (!writes++) whenIndexed = a.duration_ms; put(a); };
      const body = wav(1, 500);
      const meta = { kind: "fx", title: "a", source: "imported" } as const;
      const [a, b] = await Promise.all([app.lib.ingest(body, "wav", meta), app.lib.ingest(body, "wav", meta)]);
      expect(whenIndexed).toBeUndefined(); // written first without what measuring finds
      expect(app.db.assets()).toHaveLength(1);
      expect([a.duplicate, b.duplicate]).toEqual([false, true]);
      if (withFfmpeg) expect(app.db.assets()[0]).toMatchObject({ duration_ms: 1000, loudness_lufs: expect.any(Number) });
      // Not an audio file: in the library all the same, without values.
      const odd = await app.lib.ingest(Buffer.from("not audio at all"), "mp3", meta);
      expect(app.db.asset(odd.asset.id)).toMatchObject({ bytes: 16 });
      expect(app.db.asset(odd.asset.id)!.loudness_lufs).toBeUndefined();
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
