import { loadEnvFile, readConfig } from "./config";
import { createApp } from "./app";
import { hasFfmpeg } from "./audio";

loadEnvFile();
const cfg = readConfig();
const app = await createApp(cfg);

app.server.listen(cfg.port, cfg.host, async () => {
  const where = cfg.storage.kind === "local" ? cfg.storage.dir : `s3://${cfg.storage.bucket} (${cfg.storage.region})`;
  console.log(`moodforge server on http://${cfg.host}:${cfg.port}`);
  console.log(`  data: ${cfg.dataDir}`);
  console.log(`  files: ${where}`);
  console.log(`  generation: ${cfg.elevenlabs.apiKey ? "ElevenLabs key set" : "off (no ELEVENLABS_API_KEY); library only"}`);
  console.log(`  planner: ${cfg.planner.kind === "anthropic" ? `${cfg.planner.model} (effort ${cfg.planner.effort})` : cfg.planner.kind === "recorded" ? `recorded answer ${cfg.planner.recording}` : "off (no ANTHROPIC_API_KEY)"}`);
  console.log(`  budget: ${cfg.budgetCreditsMonth ? `${cfg.budgetCreditsMonth} credits per month` : "no cap"}`);
  if (!(await hasFfmpeg())) console.log("  ffmpeg not found: loudness is then measured in the browser on download");
  if (cfg.webDist) console.log(`  serving web app from ${cfg.webDist}`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    console.log("stopping; takes being made are cut off and not made again (they may have been charged); queued ones wait for the next start");
    void app.close().then(() => process.exit(0));
  });
