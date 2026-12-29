// One cheap end-to-end check against the real ElevenLabs API: a 1 s sound effect
// (about 11 credits) and, with --music, a 10 s music clip. Uses a throwaway data directory.
// Run: npm run live-check -w @moodforge/server [-- --music]

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { loadEnvFile, readConfig } from "../src/config";

loadEnvFile();
const dir = mkdtempSync(join(tmpdir(), "moodforge-live-"));
const cfg = readConfig({ ...process.env, DATA_DIR: dir, STORAGE: "local", LOCAL_STORAGE_DIR: "" });
if (!cfg.elevenlabs.apiKey) {
  console.error("ELEVENLABS_API_KEY is not set");
  process.exit(1);
}
const app = await createApp(cfg);
app.gen.start(); // normally the server does this once it listens
try {
  const inputs = [{ kind: "fx" as const, description: "single knock on a wooden door", duration_s: 1, takes: 1 }];
  if (process.argv.includes("--music"))
    inputs.push({ kind: "music" as never, description: "quiet tense exploration of an abandoned mine, low strings", duration_s: 10, takes: 1 });
  const groups = inputs.map((i) => app.gen.submit({ ...i, policy: "generate" }));
  await app.gen.whenIdle();
  for (const g of groups)
    for (const r of app.gen.group(g.group_id)) {
      const a = r.assets[0];
      const j = r.jobs[0];
      console.log(`${r.spec.kind}: ${r.status}${r.error ? ` (${r.error})` : ""}`);
      if (a) console.log(`  ${a.format}, ${a.bytes} bytes, ${a.duration_ms} ms, ${a.loudness_lufs} LUFS, ${j.credits} credits (${j.credits_source}), ${a.provenance?.generation_ms} ms`);
    }
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
