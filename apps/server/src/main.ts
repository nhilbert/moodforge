import { budgetWarnings, loadEnvFile, readConfig, tokenWarnings } from "./config";
import { createApp } from "./app";
import { hasFfmpeg } from "./audio";

loadEnvFile();
const cfg = readConfig();
// Another server on the data folder, an index that cannot be restored: the message says it all, a stack does not help.
const app = await createApp(cfg).catch((e: Error) => { console.error(e.message); process.exit(1); });

app.server.listen(cfg.port, cfg.host, async () => {
  const where = cfg.storage.kind === "local" ? cfg.storage.dir : `s3://${cfg.storage.bucket} (${cfg.storage.region})`;
  console.log(`moodforge server on http://${cfg.host}:${cfg.port}`);
  console.log(`  data: ${cfg.dataDir}`);
  console.log(`  files: ${where}`);
  console.log(`  generation: ${cfg.elevenlabs.apiKey ? "ElevenLabs key set" : "off (no ELEVENLABS_API_KEY); library only"}`);
  console.log(`  planner: ${cfg.planner.kind === "anthropic" ? `${cfg.planner.model} (effort ${cfg.planner.effort})` : cfg.planner.kind === "recorded" ? `recorded answer ${cfg.planner.recording}` : "off (no ANTHROPIC_API_KEY)"}`);
  const cap = app.settings.budgetCreditsMonth;
  console.log(`  budget: ${cap ? `${cap} credits per month` : "no limit on credits"}, ${cfg.plannerBudgetUsdMonth ? `$${cfg.plannerBudgetUsdMonth} per month for the planner` : "no limit on the planner"}`);
  for (const w of [...tokenWarnings(cfg), ...budgetWarnings(cfg, cap)]) console.warn(`  WARNING: ${w}`);
  if (!(await hasFfmpeg())) console.log("  ffmpeg not found: loudness is then measured in the browser on download");
  if (cfg.webDist) console.log(`  serving web app from ${cfg.webDist}`);
});

app.server.on("error", (e: NodeJS.ErrnoException) => {
  console.error(e.code === "EADDRINUSE"
    ? `Port ${cfg.port} is already in use. Is a moodforge server running already? Stop it, or set another PORT.`
    : e.code === "EACCES" ? `This user may not use port ${cfg.port}. Set another PORT.` : `The server cannot listen on ${cfg.host}:${cfg.port}: ${e.message}`);
  void app.close().finally(() => process.exit(1));
});

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.log("stopping; takes being made are cut off and not made again (they may have been charged); queued ones wait for the next start");
    void app.close().catch((e) => console.error(e)).finally(() => process.exit(0));
  });
